use crate::{Error, HOP_HEADER};
use axum::{
    Router,
    extract::{Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use hyper::server::conn::http1;
use hyper_util::{rt::TokioIo, service::TowerToHyperService};
use std::{io, net::Ipv4Addr};
use tokio::{net::TcpListener, sync::watch, task::JoinSet};

pub const WORKER_PORT: u16 = 55660;
pub const CLIENT_PORT: u16 = 55661;
pub const WORKER_ENDPOINT_FILE: &str = "inference-api-listener.json";

#[derive(serde::Deserialize, serde::Serialize)]
pub struct WorkerEndpoint {
    pub pid: u32,
    pub port: u16,
}

impl WorkerEndpoint {
    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}/v1", self.port)
    }
}

pub async fn bind_loopback(port: u16) -> io::Result<TcpListener> {
    match TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
        Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
            TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await
        }
        result => result,
    }
}

async fn guard(State(port): State<u16>, request: Request, next: Next) -> Response {
    let allowed =
        |host: &str| host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}");
    let headers = request.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    if headers.contains_key(header::ORIGIN)
        || headers.contains_key(HOP_HEADER)
        || headers.get_all(header::HOST).iter().count() != 1
        || !host.is_some_and(allowed)
        || request.uri().authority().is_some()
    {
        return Error::new(
            StatusCode::FORBIDDEN,
            "local_endpoint_only",
            "Use the local Cantrip endpoint from a native API client.",
        )
        .into_response();
    }
    next.run(request).await
}

pub async fn serve_loopback(
    listener: TcpListener,
    router: Router,
    mut stop: watch::Receiver<bool>,
) -> io::Result<()> {
    let port = listener.local_addr()?.port();
    let service =
        TowerToHyperService::new(router.layer(middleware::from_fn_with_state(port, guard)));
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            _ = stop.wait_for(|stopping| *stopping) => return Ok(()),
            _ = connections.join_next(), if !connections.is_empty() => {}
            incoming = listener.accept() => {
                let (socket, _) = incoming?;
                let service = service.clone();
                connections.spawn(async move {
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(socket), service)
                        .await;
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Backend, InferenceRequest, Model, router};
    use axum::{Json, http::header::CONTENT_TYPE};
    use serde_json::{Value, json};
    use std::time::Duration;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpStream,
        time::timeout,
    };

    #[derive(Clone)]
    struct Fixture;

    impl Backend for Fixture {
        async fn models(&self) -> Result<Vec<Model>, Error> {
            Ok(vec![
                Model::new("openai", "sol"),
                Model::new("openai", "sol"),
            ])
        }

        async fn infer(&self, request: InferenceRequest) -> Result<Response, Error> {
            assert_eq!(request.model, "openai:sol");
            Ok(
                Json(json!({"operation":request.operation.path(),"input":request.body}))
                    .into_response(),
            )
        }
    }

    async fn request(port: u16, line: &str, headers: &str, body: Option<Value>) -> String {
        let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .unwrap();
        let body = body.map(|v| v.to_string()).unwrap_or_default();
        let bytes = format!(
            "{line} HTTP/1.1\r\nConnection: close\r\n{headers}{}: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            CONTENT_TYPE,
            body.len()
        );
        socket.write_all(bytes.as_bytes()).await.unwrap();
        let mut response = String::new();
        timeout(Duration::from_secs(5), socket.read_to_string(&mut response))
            .await
            .unwrap()
            .unwrap();
        response
    }

    #[tokio::test]
    async fn listener_uses_an_available_loopback_port_and_checks_browser_headers() {
        let occupied = bind_loopback(0).await.unwrap();
        let listener = bind_loopback(occupied.local_addr().unwrap().port())
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        assert!(address.ip().is_loopback());
        assert_ne!(address, occupied.local_addr().unwrap());
        let port = address.port();
        let (stop, receiver) = watch::channel(false);
        let task = tokio::spawn(serve_loopback(listener, router(Fixture), receiver));
        let host = format!("Host: 127.0.0.1:{port}\r\n");
        let models = request(port, "GET /v1/models", &host, None).await;
        assert!(models.starts_with("HTTP/1.1 200"));
        assert_eq!(models.matches("openai:sol").count(), 1);
        for invalid in [
            format!("{host}Origin: https://app.example\r\n"),
            format!("{host}{HOP_HEADER}: 1\r\n"),
            format!("{host}Host: localhost:{port}\r\n"),
            format!("Host: app.example:{port}\r\n"),
        ] {
            let response = request(port, "GET /v1/models", &invalid, None).await;
            assert!(response.starts_with("HTTP/1.1 403") || response.starts_with("HTTP/1.1 400"));
            assert!(!response.contains("openai:sol"));
        }
        let chat = request(
            port,
            "POST /v1/chat/completions",
            &host,
            Some(json!({
                "model":"openai:sol", "messages":[{"role":"user","content":"hello"}]
            })),
        )
        .await;
        assert!(chat.contains("chat/completions"));
        let responses = request(
            port,
            "POST /v1/responses",
            &host,
            Some(json!({
                "model":"openai:sol","input":[
                    {"type":"function_call","call_id":"call_1","name":"lookup","arguments":"{}"},
                    {"type":"function_call_output","call_id":"call_1","output":"ready"}
                ]
            })),
        )
        .await;
        assert!(responses.contains("function_call_output"));
        assert!(responses.contains("call_1"));
        let refused = request(
            port,
            "POST /v1/responses",
            &host,
            Some(json!({
                "model":"openai:sol","input":"hello","tools":[{"type":"web_search"}]
            })),
        )
        .await;
        assert!(refused.starts_with("HTTP/1.1 400"));
        stop.send_replace(true);
        task.await.unwrap().unwrap();
        assert!(TcpStream::connect(address).await.is_err());
    }
}
