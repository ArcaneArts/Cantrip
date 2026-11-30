//! Loopback inference for the native app, including linked remote Cantrip servers.
use axum::{
    body::Body,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use cantrip_inference_api::{
    bind_loopback, rewrite_model_id, router, serve_loopback, Backend, Error, InferenceRequest,
    Model, WorkerEndpoint, CLIENT_PORT, MAX_RESPONSE_BYTES, WORKER_ENDPOINT_FILE,
};
use futures_util::{future::BoxFuture, stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::sync::watch;
use url::{Host, Url};

const INTERNAL_PATH: &str = "/api/internal/inference/client/";
const SESSION_COOKIES: [&str; 2] = ["__Host-cantrip_session", "cantrip_session"];

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connection {
    url: String,
    account_id: Option<String>,
}

impl Connection {
    fn origin(&self) -> Option<Url> {
        let url = Url::parse(&self.url).ok()?;
        if !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        let local = match url.host()? {
            Host::Ipv4(ip) => ip.is_loopback(),
            Host::Ipv6(ip) => ip.is_loopback(),
            Host::Domain(name) => name.eq_ignore_ascii_case("localhost"),
        };
        if url.scheme() != "https" && !(local && url.scheme() == "http") {
            return None;
        }
        if !local && self.account_id.as_ref().map_or(true, String::is_empty) {
            return None;
        }
        Some(url)
    }

    fn tag(&self) -> String {
        Sha256::digest(self.url.as_bytes())[..8]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
}

#[derive(Clone)]
struct Route {
    connection: Connection,
    model: Model,
    remote_id: String,
}

type Cookies = Arc<dyn Fn(Url) -> BoxFuture<'static, Result<String, Error>> + Send + Sync>;

#[derive(Clone)]
pub(crate) struct Gateway {
    http: reqwest::Client,
    cookies: Cookies,
    sources: watch::Sender<Vec<Connection>>,
    stop: watch::Sender<bool>,
    source_revision: Arc<Mutex<u64>>,
    address: Arc<Mutex<Option<String>>>,
    routes: Arc<Mutex<HashMap<String, Route>>>,
}

impl Gateway {
    pub(crate) fn start(app: AppHandle) -> Result<Self, reqwest::Error> {
        let cookies = Arc::new(move |url: Url| {
            let app = app.clone();
            Box::pin(async move { webview_cookies(app, url).await }) as BoxFuture<'static, _>
        });
        let gateway = Self::new(cookies)?;
        let owner = gateway.clone();
        tauri::async_runtime::spawn(async move {
            let stopped = owner.stop.subscribe();
            if let Ok(listener) = bind_loopback(CLIENT_PORT).await {
                if let Ok(address) = listener.local_addr() {
                    *owner.address.lock().unwrap() = Some(format!("http://{address}/v1"));
                    let _ = serve_loopback(listener, router(owner.clone()), stopped).await;
                    *owner.address.lock().unwrap() = None;
                }
            }
        });
        Ok(gateway)
    }

    fn new(cookies: Cookies) -> Result<Self, reqwest::Error> {
        let http = reqwest::Client::builder()
            .tls_backend_native()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(120))
            .build()?;
        Ok(Self {
            http,
            cookies,
            sources: watch::channel(Vec::new()).0,
            stop: watch::channel(false).0,
            source_revision: Arc::default(),
            address: Arc::default(),
            routes: Arc::default(),
        })
    }

    #[cfg(desktop)]
    pub(crate) fn stop(&self) {
        self.stop.send_replace(true);
    }

    async fn request(
        &self,
        connection: &Connection,
        method: reqwest::Method,
        operation: &str,
    ) -> Result<reqwest::RequestBuilder, Error> {
        let origin = connection.origin().ok_or_else(Error::unavailable)?;
        let url = origin
            .join(&format!("{INTERNAL_PATH}{operation}"))
            .map_err(|_| Error::unavailable())?;
        let mut request = self
            .http
            .request(method, url.clone())
            .header("x-cantrip-native-inference", "1");
        if let Some(account) = &connection.account_id {
            let cookie = (self.cookies)(url).await?;
            if cookie.is_empty() {
                return Err(Error::unavailable());
            }
            request = request
                .header(header::COOKIE, cookie)
                .header("x-cantrip-account-id", account);
        }
        Ok(request)
    }

    async fn catalog(&self, connection: Connection) -> Result<Vec<Route>, Error> {
        let request = self
            .request(&connection, reqwest::Method::GET, "models")
            .await?;
        let response = request
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| Error::unavailable())?;
        if !response.status().is_success() {
            return Err(Error::unavailable());
        }
        let result = read_json(response).await?;
        let models: Vec<Model> =
            serde_json::from_value(result["data"].clone()).map_err(|_| Error::upstream())?;
        Ok(models
            .into_iter()
            .map(|model| Route {
                connection: connection.clone(),
                remote_id: model.id.clone(),
                model,
            })
            .collect())
    }

    fn find(&self, sources: &[Connection], id: &str) -> Result<(Connection, String), Error> {
        let routes = self.routes.lock().unwrap();
        if let Some(route) = routes
            .get(id)
            .filter(|route| sources.contains(&route.connection))
        {
            return Ok((route.connection.clone(), route.remote_id.clone()));
        }
        if let Some((model, tag)) = id.rsplit_once('@') {
            if let Some(connection) = sources.iter().find(|source| source.tag() == tag) {
                return Ok((connection.clone(), model.to_owned()));
            }
        }
        if routes
            .values()
            .any(|route| route.remote_id == id && route.model.id != id)
        {
            return Err(Error::missing_model());
        }
        let primary = sources.first().ok_or_else(Error::unavailable)?;
        Ok((primary.clone(), id.to_owned()))
    }
}

async fn webview_cookies(app: AppHandle, url: Url) -> Result<String, Error> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(Error::unavailable)?;
    let cookies = tokio::task::spawn_blocking(move || window.cookies_for_url(url))
        .await
        .map_err(|_| Error::unavailable())?
        .map_err(|_| Error::unavailable())?;
    Ok(cookies
        .iter()
        .filter(|entry| SESSION_COOKIES.contains(&entry.name()))
        .map(|entry| format!("{}={}", entry.name(), entry.value()))
        .collect::<Vec<_>>()
        .join("; "))
}

#[tauri::command]
pub(crate) fn sync_desktop_inference_sources(
    app: AppHandle,
    connections: Vec<Connection>,
    revision: u64,
) {
    let Some(state) = app.try_state::<Gateway>() else {
        return;
    };
    let mut sources = Vec::new();
    for mut connection in connections {
        if let Some(origin) = connection.origin() {
            connection.url = origin.origin().ascii_serialization();
            if !sources
                .iter()
                .any(|existing: &Connection| existing.url == connection.url)
            {
                sources.push(connection);
            }
        }
    }
    let mut current_revision = state.source_revision.lock().unwrap();
    if revision < *current_revision {
        return;
    }
    *current_revision = revision;
    state.sources.send_if_modified(|current| {
        if *current == sources {
            return false;
        }
        *current = sources;
        true
    });
}

#[derive(Serialize)]
pub(crate) struct LocalEndpoints {
    desktop: Option<String>,
    worker: Option<String>,
}

#[tauri::command]
pub(crate) fn desktop_inference_urls(app: AppHandle) -> Option<LocalEndpoints> {
    let gateway = app.try_state::<Gateway>()?;
    let runtime = app.try_state::<crate::ManagedRuntime>()?;
    let desktop = gateway.address.lock().unwrap().clone();
    let worker = local_worker_url(&runtime);
    Some(LocalEndpoints { desktop, worker })
}

fn local_worker_url(runtime: &crate::ManagedRuntime) -> Option<String> {
    let local = runtime.local_worker.as_ref()?;
    let data = std::fs::read(local.data_directory.join(WORKER_ENDPOINT_FILE)).ok()?;
    let endpoint: WorkerEndpoint = serde_json::from_slice(&data).ok()?;
    if endpoint.port == 0 || endpoint.pid == 0 {
        return None;
    }
    let mut children = runtime.children.lock().unwrap();
    match children.iter_mut().find(|child| child.service == "worker") {
        Some(worker) => {
            if worker.child.id() != endpoint.pid || worker.child.try_wait().ok()?.is_some() {
                return None;
            }
        }
        None if cfg!(debug_assertions) && process_is_running(endpoint.pid) => {}
        _ => return None,
    }
    Some(endpoint.base_url())
}

#[cfg(unix)]
fn process_is_running(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // SAFETY: signal zero queries the process table without sending a signal.
    unsafe { libc::kill(pid, 0) == 0 }
}

#[cfg(not(unix))]
fn process_is_running(_pid: u32) -> bool {
    true
}

impl Backend for Gateway {
    async fn models(&self) -> Result<Vec<Model>, Error> {
        let changes = self.sources.subscribe();
        let sources = changes.borrow().clone();
        let mut routes = stream::iter(
            sources
                .into_iter()
                .map(|connection| self.catalog(connection)),
        )
        .buffer_unordered(8)
        .filter_map(|result| async move { result.ok() })
        .collect::<Vec<_>>()
        .await
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
        if changes.has_changed().unwrap_or(true) {
            return Err(Error::unavailable());
        }
        qualify(&mut routes);
        let models = routes.iter().map(|route| route.model.clone()).collect();
        *self.routes.lock().unwrap() = routes
            .into_iter()
            .map(|route| (route.model.id.clone(), route))
            .collect();
        Ok(models)
    }

    async fn infer(&self, mut request: InferenceRequest) -> Result<Response, Error> {
        let mut changes = self.sources.subscribe();
        let (source, remote_id) = self.find(&changes.borrow(), &request.model)?;
        let alias = (remote_id != request.model).then_some(request.model);
        request.body["model"] = json!(remote_id);
        let upstream = async {
            self.request(&source, reqwest::Method::POST, request.operation.path())
                .await?
                .header(header::CONTENT_TYPE, "application/json")
                .body(request.body.to_string())
                .send()
                .await
                .map_err(|_| Error::unavailable())
        };
        let response = tokio::select! {
            biased;
            _ = withdrawn(&mut changes, &source) => return Err(Error::unavailable()),
            response = upstream => response?,
        };
        if !response.status().is_success() {
            let status = response.status();
            if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                return Err(Error::unavailable());
            }
            let status = read_json(response).await?;
            return Err(Error::from_code(
                status["error"]["code"].as_str().unwrap_or("upstream_error"),
            ));
        }
        if !request.stream && alias.is_some() {
            let mut body = tokio::select! {
                biased;
                _ = withdrawn(&mut changes, &source) => return Err(Error::unavailable()),
                body = read_json(response) => body?,
            };
            rewrite_model_id(&mut body, alias.as_deref().unwrap());
            return Ok(axum::Json(body).into_response());
        }
        let content_type = if request.stream {
            "text/event-stream"
        } else {
            "application/json"
        };
        let reader = Relay {
            response,
            source,
            changes,
            alias,
            buffer: Vec::new(),
        };
        let body = Body::from_stream(stream::try_unfold(reader, |mut reader| async move {
            Ok::<_, io::Error>(reader.next().await?.map(|chunk| (chunk, reader)))
        }));
        Ok((
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            body,
        )
            .into_response())
    }
}

fn qualify(routes: &mut [Route]) {
    let mut providers = HashMap::new();
    for route in routes.iter() {
        *providers.entry(route.remote_id.clone()).or_insert(0) += 1;
    }
    for route in routes
        .iter_mut()
        .filter(|route| providers[&route.remote_id] > 1)
    {
        route.model.id = format!("{}@{}", route.remote_id, route.connection.tag());
    }
}

async fn withdrawn(sources: &mut watch::Receiver<Vec<Connection>>, source: &Connection) {
    loop {
        if !sources.borrow_and_update().contains(source) || sources.changed().await.is_err() {
            return;
        }
    }
}

async fn read_json(mut response: reqwest::Response) -> Result<Value, Error> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::upstream())? {
        if body.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err(Error::upstream());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| Error::upstream())
}

struct Relay {
    response: reqwest::Response,
    source: Connection,
    changes: watch::Receiver<Vec<Connection>>,
    alias: Option<String>,
    buffer: Vec<u8>,
}

impl Relay {
    async fn next(&mut self) -> io::Result<Option<axum::body::Bytes>> {
        let interrupted = || io::Error::other("The inference stream was interrupted.");
        loop {
            if let Some(alias) = &self.alias {
                if let Some(end) = self.buffer.windows(2).position(|part| part == b"\n\n") {
                    let frame = self.buffer.drain(..end + 2).collect::<Vec<_>>();
                    let frame = std::str::from_utf8(&frame).map_err(|_| interrupted())?;
                    let mut output = String::new();
                    for line in frame.split_inclusive('\n') {
                        if let Some(mut event) = line
                            .strip_prefix("data: ")
                            .and_then(|value| serde_json::from_str::<Value>(value).ok())
                        {
                            rewrite_model_id(&mut event, alias);
                            output.push_str(&format!("data: {event}\n"));
                        } else {
                            output.push_str(line);
                        }
                    }
                    return Ok(Some(output.into()));
                }
            }
            let chunk = tokio::select! {
                biased;
                _ = withdrawn(&mut self.changes, &self.source) => return Err(interrupted()),
                chunk = self.response.chunk() => chunk.map_err(|_| interrupted())?,
            };
            let Some(chunk) = chunk else {
                return if self.buffer.is_empty() {
                    Ok(None)
                } else {
                    Err(interrupted())
                };
            };
            if self.alias.is_none() {
                return Ok(Some(chunk));
            }
            if self.buffer.len() + chunk.len() > MAX_RESPONSE_BYTES {
                return Err(interrupted());
            }
            self.buffer.extend_from_slice(&chunk);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        http::HeaderMap,
        routing::{get, post},
        Json, Router,
    };
    use std::convert::Infallible;

    #[test]
    fn aliases_keep_the_same_server_across_reordering_and_hide_the_origin() {
        let route = |url: &str| Route {
            connection: Connection {
                url: url.into(),
                account_id: Some("owner".into()),
            },
            model: Model::new("openai", "fixture"),
            remote_id: "openai:fixture".into(),
        };
        let mut routes = [route("https://a.example"), route("https://b.example")];
        qualify(&mut routes);
        let ids = [routes[0].model.id.clone(), routes[1].model.id.clone()];
        assert_ne!(ids[0], ids[1]);
        assert!(!ids[0].contains("a.example"));
        routes.reverse();
        qualify(&mut routes);
        assert_eq!(
            [routes[1].model.id.clone(), routes[0].model.id.clone()],
            ids
        );
    }

    #[tokio::test]
    async fn desktop_listener_routes_qualified_models_and_revokes_a_removed_server() {
        let fixture = |label: &'static str| {
            Router::new().route("/api/internal/inference/client/models", get(move |headers: HeaderMap| async move {
                assert_eq!(headers["x-cantrip-account-id"], label);
                assert_eq!(headers["x-cantrip-native-inference"], "1");
                Json(json!({"data":[Model::new("openai", "fixture")]}))
            })).route("/api/internal/inference/client/responses", post(
                move |headers: HeaderMap, Json(input): Json<Value>| async move {
                    assert_eq!(headers["x-cantrip-account-id"], label);
                    assert_eq!(input["model"], "openai:fixture");
                    let frame = format!("event: response.created\ndata: {}\n\n", json!({
                        "type":"response.created","response": {"model":"openai:fixture", "id":label}
                    }));
                    let chunks = stream::once(async { Ok::<_, Infallible>(axum::body::Bytes::from(frame)) })
                        .chain(stream::pending());
                    ([(header::CONTENT_TYPE, "text/event-stream")], Body::from_stream(chunks)).into_response()
                }
            ))
        };
        let mut sources = Vec::new();
        let mut tasks = Vec::new();
        for label in ["first", "second"] {
            let server = bind_loopback(0).await.unwrap();
            sources.push(Connection {
                url: format!("http://{}", server.local_addr().unwrap()),
                account_id: Some(label.into()),
            });
            tasks.push(tokio::spawn(async move {
                axum::serve(server, fixture(label)).await.unwrap();
            }));
        }
        let cookies = Arc::new(|_: Url| {
            Box::pin(async { Ok("cantrip_session=fixture-session".to_owned()) })
                as BoxFuture<'static, _>
        });
        let gateway = Gateway::new(cookies).unwrap();
        gateway.sources.send_replace(sources.clone());
        let listener = bind_loopback(0).await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let (stop, stopped) = watch::channel(false);
        let task = tokio::spawn(serve_loopback(listener, router(gateway.clone()), stopped));
        let http = gateway.http.clone();
        let listing: Value = http
            .get(format!("{base}/models"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(listing["data"].as_array().unwrap().len(), 2);
        let key = format!("openai:fixture@{}", sources[1].tag());
        assert!(listing["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|model| model["id"] == key));
        let mut result = http
            .post(format!("{base}/responses"))
            .json(&json!({"model":key,"stream":true,"input":"fixture"}))
            .send()
            .await
            .unwrap();
        assert!(result.status().is_success());
        let data = result.chunk().await.unwrap().unwrap();
        let event = std::str::from_utf8(&data).unwrap();
        assert!(event.contains(&key));
        assert!(event.contains("\"id\":\"second\""));
        gateway.sources.send_replace(vec![sources[0].clone()]);
        let final_chunk = tokio::time::timeout(Duration::from_secs(5), result.chunk())
            .await
            .unwrap();
        assert!(!matches!(final_chunk, Ok(Some(_))));
        stop.send_replace(true);
        task.await.unwrap().unwrap();
        for task in tasks {
            task.abort();
        }
    }

    #[tokio::test]
    #[ignore = "requires an isolated Cantrip server with the two inference fixture routes"]
    async fn native_desktop_serves_live_worker_bound_and_portable_routes() {
        let server = std::env::var("CANTRIP_INFERENCE_FIXTURE_SERVER").unwrap();
        let cookies =
            Arc::new(|_: Url| Box::pin(async { Ok(String::new()) }) as BoxFuture<'static, _>);
        let gateway = Gateway::new(cookies).unwrap();
        let http = gateway.http.clone();
        gateway.sources.send_replace(vec![Connection {
            url: server,
            account_id: None,
        }]);
        let listener = bind_loopback(0).await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let (stop, stopped) = watch::channel(false);
        let task = tokio::spawn(serve_loopback(listener, router(gateway), stopped));
        for (model, label) in [
            ("compatible:fixture", "second"),
            ("compatible:portable-fixture", "portable"),
        ] {
            let reply = http.post(format!("{base}/chat/completions"))
                .json(&json!({"model":model,"messages":[{"role":"user","content":"Live desktop fixture"}]}))
                .timeout(Duration::from_secs(10)).send().await.unwrap().error_for_status().unwrap();
            let result: Value = reply.json().await.unwrap();
            assert_eq!(result["model"], model);
            assert_eq!(result["choices"][0]["message"]["content"], label);
        }
        stop.send_replace(true);
        task.await.unwrap().unwrap();
    }
}
