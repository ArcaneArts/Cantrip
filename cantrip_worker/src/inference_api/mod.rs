//! The worker opens only the runtime credential for an owner-authorized route.
pub(crate) mod commands;
mod health;
mod responses_bridge;
mod subscriptions;
mod upstream;

use crate::{
    codex::{managed::Worker, observation::normalize_base_url},
    config::Config,
    encryption::Service,
    inference::admission::{DirectRequest, Source},
    logging::Logs,
    metadata::{Abort, Guard},
    protected_secrets::open_runtime_provider,
    provider_access::Access,
};
use axum::{
    body::Body,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use cantrip_inference_api::{
    Backend, Catalog, Error, InferenceRequest, MAX_RESPONSE_BYTES, Model, Receipt,
    WORKER_ENDPOINT_FILE, WORKER_PORT, WorkerEndpoint, bind_loopback, provider_family, router,
    serve_loopback,
};
use cantrip_wire::{Value as WireValue, value::json as wire_json};
use serde_json::Value;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::JoinHandle,
};
use url::Url;

#[derive(Clone)]
pub(crate) struct Gateway {
    config: Arc<Mutex<Config>>,
    encryption: Arc<Service>,
    worker: Worker,
    client: reqwest::Client,
    provider_access: Access,
    claude_code: Arc<crate::claude_code::Manager>,
}

impl Gateway {
    pub(crate) fn new(
        config: Arc<Mutex<Config>>,
        encryption: Arc<Service>,
        worker: Worker,
        provider_access: Access,
        claude_code: Arc<crate::claude_code::Manager>,
    ) -> anyhow::Result<Self> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(120))
            .build()?;
        Ok(Self {
            config,
            encryption,
            worker,
            client,
            provider_access,
            claude_code,
        })
    }

    pub(crate) async fn start(
        &self,
        logs: &Logs,
        stop: watch::Receiver<bool>,
    ) -> anyhow::Result<JoinHandle<std::io::Result<()>>> {
        let listener = bind_loopback(WORKER_PORT).await?;
        let endpoint = WorkerEndpoint {
            pid: std::process::id(),
            port: listener.local_addr()?.port(),
        };
        let base_url = endpoint.base_url();
        let directory = self.config.lock().unwrap().data_directory.clone();
        let path = directory.join(WORKER_ENDPOINT_FILE);
        if let Ok(mut file) = tempfile::NamedTempFile::new_in(&directory) {
            if serde_json::to_writer(file.as_file_mut(), &endpoint).is_ok() {
                let _ = file.persist(&path);
            }
        }
        logs.event(
            "info",
            "Worker inference API is listening",
            wire_json!({
                "event":"worker.inference-api.listening","baseUrl":base_url
            }),
        );
        let gateway = self.clone();
        Ok(tokio::spawn(async move {
            let result = serve_loopback(listener, router(gateway), stop).await;
            if std::fs::read(&path)
                .ok()
                .and_then(|data| serde_json::from_slice::<WorkerEndpoint>(&data).ok())
                .is_some_and(|record| record.pid == endpoint.pid && record.port == endpoint.port)
            {
                let _ = std::fs::remove_file(path);
            }
            result
        }))
    }

    fn server(
        &self,
        path: &str,
        method: reqwest::Method,
    ) -> Result<reqwest::RequestBuilder, Error> {
        let (mut url, worker, token) = {
            let config = self.config.lock().unwrap();
            let url = Url::parse(&config.server_url)
                .and_then(|base| base.join(&format!("/api/internal/inference/worker/{path}")))
                .map_err(|_| Error::unavailable())?;
            (url, config.worker_id.clone(), config.token.clone())
        };
        url.query_pairs_mut()
            .append_pair("workerId", &worker.lossy());
        Ok(self.client.request(method, url).bearer_auth(token))
    }

    pub(crate) async fn execute(
        &self,
        route: Value,
        request: InferenceRequest,
        receipt: Arc<Mutex<Receipt>>,
    ) -> Result<Response, Error> {
        let (owner, server) = self
            .encryption
            .bound_identity()
            .map_err(|_| Error::unavailable())?;
        let provider = open_runtime_provider(
            &self.encryption,
            &WireValue::from_serialize(&route["provider"]),
        )
        .map_err(|_| Error::unavailable())?;
        if self.encryption.bound_identity().ok().as_ref() != Some(&(owner.clone(), server.clone()))
        {
            return Err(Error::unavailable());
        }
        let manager = self
            .worker
            .inference_manager(
                &owner,
                server.as_js_string().ok_or_else(Error::unavailable)?,
            )
            .map_err(|_| Error::unavailable())?;
        let native = route["modelName"].as_str().ok_or_else(Error::unavailable)?;
        let provider_id = provider["id"]
            .as_js_string()
            .ok_or_else(Error::unavailable)?
            .clone();
        manager
            .configure(wire_json!({
                "providerId":provider_id,
                "maxConcurrentInference":provider["maxConcurrentInference"],
                "inferenceConfigRevision":provider["inferenceConfigRevision"],
                "inferenceCatalogCreatedRevision":provider["inferenceCatalogCreatedRevision"]
            }))
            .map_err(|_| Error::unavailable())?;

        let kind = provider["kind"].as_str().unwrap_or("");
        let call = if matches!(kind, "chatgpt" | "claude-code") {
            subscriptions::Call::new(self, (&owner, &server), &route, request, native, kind)?
        } else {
            let base = provider["baseUrl"]
                .as_str()
                .and_then(|url| normalize_base_url(url).ok())
                .ok_or_else(Error::unavailable)?;
            let family = provider_family(kind, &base).ok_or_else(Error::missing_model)?;
            if Model::new(family, native).id != request.model {
                return Err(Error::missing_model());
            }
            subscriptions::Call::Http(Box::new(upstream::Call::new(
                &self.client,
                &route,
                request,
                base,
                native,
                family,
                provider["apiKey"].as_str(),
            )?))
        };
        let (cancel, signal) = Abort::new();
        let cancel = CancelOnDrop(cancel);
        let source = Source::claimed(
            format!("inference-api:{}", uuid::Uuid::new_v4()).into(),
            Some(signal),
        );
        let mut admission = DirectRequest::new(source.clone(), provider_id);
        admission.input.provider_creation_revision =
            provider["inferenceCatalogCreatedRevision"].as_f64();
        let (started, head) = oneshot::channel();
        let (send, items) = mpsc::channel(8);
        let pending = manager.run_direct(admission, move |signal| {
            Box::pin(async move {
                Guard::request(Some(signal.clone()))
                    .run(call.relay(started, send, receipt, signal))
                    .await
            })
        });
        tokio::spawn(async move {
            let _ = pending.await;
            source.close();
        });

        match head.await.map_err(|_| Error::unavailable())?? {
            upstream::Head::Json(body) => {
                Ok(([(header::CONTENT_TYPE, "application/json")], body).into_response())
            }
            upstream::Head::Stream => {
                let body = Body::from_stream(futures::stream::unfold(
                    (items, cancel),
                    |(mut items, cancel)| async move {
                        let item = items.recv().await?;
                        Some((item, (items, cancel)))
                    },
                ));
                Ok((
                    [
                        (header::CONTENT_TYPE, "text/event-stream"),
                        (header::CACHE_CONTROL, "no-cache"),
                    ],
                    body,
                )
                    .into_response())
            }
        }
    }
}

struct CancelOnDrop(Abort);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0
            .abort(anyhow::anyhow!("The inference caller disconnected."));
    }
}

impl Backend for Gateway {
    async fn catalog(&self) -> Result<Catalog, Error> {
        let binding = self
            .encryption
            .bound_identity()
            .map_err(|_| Error::unavailable())?;
        let send = |path| async move {
            self.server(path, reqwest::Method::GET)?
                .timeout(Duration::from_secs(15))
                .send()
                .await
                .map_err(|_| Error::unavailable())
        };
        let response = send(Catalog::RELAY_PATH).await?;
        let legacy = response.status() == StatusCode::NOT_FOUND;
        let response = if legacy {
            send("models").await?
        } else {
            response
        };
        if !response.status().is_success() {
            return Err(Error::unavailable());
        }
        let result = upstream::read_json(response, MAX_RESPONSE_BYTES).await?;
        if self.encryption.bound_identity().ok().as_ref() != Some(&binding) {
            return Err(Error::unavailable());
        }
        let catalog: Catalog = if legacy {
            Catalog::from_openai_list(result)
        } else {
            serde_json::from_value(result)
        }
        .map_err(|_| Error::upstream())?;
        if !catalog.is_supported() {
            return Err(Error::upstream());
        }
        Ok(catalog)
    }

    async fn infer(&self, request: InferenceRequest) -> Result<Response, Error> {
        let binding = self
            .encryption
            .bound_identity()
            .map_err(|_| Error::unavailable())?;
        let response = self
            .server(request.operation.path(), reqwest::Method::POST)?
            .header(header::CONTENT_TYPE, "application/json")
            .body(request.body.to_string())
            .send()
            .await
            .map_err(|_| Error::unavailable())?;
        if self.encryption.bound_identity().ok().as_ref() != Some(&binding) {
            return Err(Error::unavailable());
        }
        if !response.status().is_success() {
            if response.status() == StatusCode::UNAUTHORIZED {
                return Err(Error::unavailable());
            }
            let input = upstream::read_json(response, 32 * 1024).await?;
            return Err(Error::from_code(
                input["error"]["code"].as_str().unwrap_or("upstream_error"),
            ));
        }
        let content_type = if request.stream {
            "text/event-stream"
        } else {
            "application/json"
        };
        let body = Body::from_stream(futures::stream::try_unfold(
            response,
            |mut response| async move {
                Ok::<_, std::io::Error>(
                    response
                        .chunk()
                        .await
                        .map_err(|_| {
                            std::io::Error::other("The inference stream was interrupted.")
                        })?
                        .map(|bytes| (bytes, response)),
                )
            },
        ));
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
