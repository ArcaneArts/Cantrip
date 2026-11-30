//! The worker opens only the runtime credential for an owner-authorized route.
mod upstream;

use crate::{
    codex::{managed::Worker, observation::normalize_base_url},
    config::Config,
    encryption::Service,
    inference::admission::{DirectRequest, Source},
    logging::Logs,
    metadata::{Abort, Guard},
    protected_secrets::open_runtime_provider,
};
use axum::{
    body::Body,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use cantrip_inference_api::{
    Backend, Error, InferenceRequest, MAX_RESPONSE_BYTES, Model, WORKER_PORT, bind_loopback,
    provider_family, router, serve_loopback,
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
}

impl Gateway {
    pub(crate) async fn start(
        config: Arc<Mutex<Config>>,
        encryption: Arc<Service>,
        worker: Worker,
        logs: &Logs,
        stop: watch::Receiver<bool>,
    ) -> anyhow::Result<JoinHandle<std::io::Result<()>>> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(120))
            .build()?;
        let gateway = Self {
            config,
            encryption,
            worker,
            client,
        };
        let listener = bind_loopback(WORKER_PORT).await?;
        let base_url = format!("http://{}/v1", listener.local_addr()?);
        logs.event(
            "info",
            "Worker inference API is listening",
            wire_json!({
                "event":"worker.inference-api.listening","baseUrl":base_url
            }),
        );
        Ok(tokio::spawn(serve_loopback(
            listener,
            router(gateway),
            stop,
        )))
    }

    async fn get(&self, model: Option<&str>) -> Result<Value, Error> {
        let (mut url, worker, token) = {
            let config = self.config.lock().unwrap();
            let url = Url::parse(&config.server_url)
                .and_then(|base| base.join("/api/internal/inference/worker/models"))
                .map_err(|_| Error::unavailable())?;
            (url, config.worker_id.clone(), config.token.clone())
        };
        url.query_pairs_mut()
            .append_pair("workerId", &worker.lossy());
        if let Some(model) = model {
            url.query_pairs_mut().append_pair("model", model);
        }
        let response = self
            .client
            .get(url)
            .bearer_auth(token)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| Error::unavailable())?;
        if response.status() == StatusCode::NOT_FOUND && model.is_some() {
            return Err(Error::missing_model());
        }
        if !response.status().is_success() {
            return Err(Error::unavailable());
        }
        upstream::read_json(response, MAX_RESPONSE_BYTES)
            .await
            .map_err(|_| Error::unavailable())
    }

    pub(crate) async fn execute(
        &self,
        route: Value,
        request: InferenceRequest,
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
        let base = provider["baseUrl"]
            .as_str()
            .and_then(|url| normalize_base_url(url).ok())
            .ok_or_else(Error::unavailable)?;
        let family = provider_family(provider["kind"].as_str().unwrap_or(""), &base)
            .ok_or_else(Error::missing_model)?;
        let native = route["modelName"].as_str().ok_or_else(Error::unavailable)?;
        if Model::new(family, native).id != request.model {
            return Err(Error::missing_model());
        }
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

        let call = upstream::Call::new(
            &self.client,
            &route,
            request,
            base,
            native,
            family,
            provider["apiKey"].as_str(),
        )?;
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
                Guard::request(Some(signal))
                    .run(async { call.relay(started, send).await.map_err(anyhow::Error::from) })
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
    async fn models(&self) -> Result<Vec<Model>, Error> {
        let binding = self
            .encryption
            .bound_identity()
            .map_err(|_| Error::unavailable())?;
        let result = self.get(None).await?;
        if self.encryption.bound_identity().ok().as_ref() != Some(&binding) {
            return Err(Error::unavailable());
        }
        serde_json::from_value(result["data"].clone()).map_err(|_| Error::unavailable())
    }

    async fn infer(&self, request: InferenceRequest) -> Result<Response, Error> {
        let binding = self
            .encryption
            .bound_identity()
            .map_err(|_| Error::unavailable())?;
        let route = self.get(Some(&request.model)).await?;
        if self.encryption.bound_identity().ok().as_ref() != Some(&binding) {
            return Err(Error::unavailable());
        }
        self.execute(route, request).await
    }
}
