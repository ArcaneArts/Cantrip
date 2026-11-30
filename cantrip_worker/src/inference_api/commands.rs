//! Dispatch worker-owned inference over the authenticated command bus.
use super::Gateway;
use crate::{
    encryption::Service,
    metadata::{Abort, Guard, Signal},
};
use anyhow::{Context, Result, ensure};
use axum::http::header::CONTENT_TYPE;
use base64::{Engine, engine::general_purpose::STANDARD};
use cantrip_inference_api::{InferenceRequest, MAX_RELAY_FRAME_BYTES, Operation, Receipt};
use cantrip_wire::{Value, value::json};
use futures::StreamExt;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

pub(crate) const RUN: &str = "inference.api.run";
pub(crate) const CANCEL: &str = "inference.api.cancel";

type ActiveCalls = Arc<Mutex<HashMap<String, Arc<Abort>>>>;

pub(crate) struct Commands {
    gateway: Gateway,
    encryption: Arc<Service>,
    active: ActiveCalls,
}

impl Commands {
    pub(crate) fn new(gateway: Gateway, encryption: Arc<Service>) -> Self {
        Self {
            gateway,
            encryption,
            active: ActiveCalls::default(),
        }
    }

    fn id(&self, command: &Value) -> Result<String> {
        let (owner, server) = self.encryption.bound_identity()?;
        ensure!(
            command["ownerId"].as_js_string() == Some(&owner)
                && command["serverId"] == server
                && command["workerId"].as_js_string() == Some(self.encryption.worker_id()),
            "The inference request belongs to another worker scope."
        );
        Ok(command["operationId"]
            .as_str()
            .context("Missing inference operation ID")?
            .to_owned())
    }

    pub(crate) fn register(&self, command: &Value) -> Result<Flight> {
        let id = self.id(command)?;
        let (abort, signal) = Abort::new();
        let mut active = self.active.lock().unwrap();
        ensure!(
            !active.contains_key(&id),
            "The inference operation is already active."
        );
        active.insert(id.clone(), Arc::new(abort));
        Ok(Flight {
            id,
            signal,
            active: self.active.clone(),
        })
    }

    pub(crate) fn cancel(&self, command: &Value) -> Result<Value> {
        let id = self.id(command)?;
        let active = self.active.lock().unwrap();
        let abort = active.get(&id);
        if let Some(abort) = abort {
            abort.abort(anyhow::anyhow!("The inference caller disconnected."));
        }
        Ok(json!({"cancelled":abort.is_some()}))
    }

    pub(crate) async fn run(
        &self,
        command: &Value,
        flight: Flight,
        stopping: Signal,
        emit: impl Fn(Value) -> Result<()>,
    ) -> Result<Value> {
        self.id(command)?;
        let operation = command["operation"]
            .as_str()
            .and_then(Operation::from_path)
            .context("Unknown inference operation")?;
        let body = serde_json::from_str(&command["input"].stringify())?;
        let request = match InferenceRequest::parse(operation, body) {
            Ok(request) => request,
            Err(error) => return Ok(json!({"error":error.code})),
        };
        let route = serde_json::from_str(&command["route"].stringify())?;
        let receipt = Arc::new(Mutex::new(Receipt::default()));
        let response = Guard::request(Some(Signal::any(vec![flight.signal.clone(), stopping])))
            .run(async {
                let response = match self.gateway.execute(route, request, receipt.clone()).await {
                    Ok(response) => response,
                    Err(error) => return Ok(Some(error.code)),
                };
                let stream = response
                    .headers()
                    .get(CONTENT_TYPE)
                    .is_some_and(|content| content == "text/event-stream");
                emit(json!({"type":"inference.api.head","stream":stream}))?;
                let mut body = response.into_body().into_data_stream();
                while let Some(bytes) = body.next().await {
                    for chunk in bytes?.chunks(MAX_RELAY_FRAME_BYTES) {
                        emit(json!({"type":"inference.api.chunk","bytes":STANDARD.encode(chunk)}))?;
                    }
                }
                Ok(None)
            })
            .await;
        let receipt = receipt.lock().unwrap().clone();
        Ok(json!({
            "error":response.unwrap_or(Some("inference_cancelled")),
            "receipt":serde_json::to_value(receipt)?
        }))
    }
}

pub(crate) struct Flight {
    id: String,
    signal: Signal,
    active: ActiveCalls,
}

impl Drop for Flight {
    fn drop(&mut self) {
        self.active.lock().unwrap().remove(&self.id);
    }
}
