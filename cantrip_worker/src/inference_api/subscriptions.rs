//! Provider credentials stay within the worker that executes the request.
use super::{Gateway, upstream};
use crate::{
    claude_code::{Manager, inference::Failure},
    metadata::Signal,
    provider_access::{Access, Account},
};
use axum::{body::Bytes, http::StatusCode};
use cantrip_inference_api::{Error, InferenceRequest, Model, Operation, Receipt};
use cantrip_wire::{JsString, Value as WireValue};
use serde_json::{Value, json};
use std::{
    io,
    sync::{Arc, Mutex},
};
use tokio::sync::{mpsc, oneshot};
use url::Url;

const CHATGPT_ENDPOINT: &str = "https://chatgpt.com/backend-api/codex";

pub(super) enum Call {
    Http(Box<upstream::Call>),
    Chatgpt {
        access: Access,
        account: Account,
        call: Box<upstream::Call>,
    },
    Claude {
        manager: Arc<Manager>,
        owner: JsString,
        server: JsString,
        account: JsString,
        request: InferenceRequest,
    },
}

impl Call {
    pub(super) fn new(
        gateway: &Gateway,
        binding: (&JsString, &WireValue),
        route: &Value,
        mut request: InferenceRequest,
        native: &str,
        kind: &str,
    ) -> Result<Self, Error> {
        if Model::new(kind, native).id != request.model {
            return Err(Error::missing_model());
        }
        if request.operation != Operation::Responses {
            return Err(Error::from_code("unsupported_inference_operation"));
        }
        let provider = &route["provider"];
        let account: JsString = provider["accountId"]
            .as_str()
            .ok_or_else(Error::unavailable)?
            .into();
        if kind == "chatgpt" {
            let provider = provider["id"]
                .as_str()
                .ok_or_else(Error::unavailable)?
                .into();
            let url = Url::parse(CHATGPT_ENDPOINT).expect("valid ChatGPT Codex endpoint");
            let call =
                upstream::Call::new(&gateway.client, route, request, url, native, kind, None)?;
            return Ok(Self::Chatgpt {
                access: gateway.provider_access.clone(),
                account: Account {
                    provider,
                    id: account,
                },
                call: Box::new(call),
            });
        }
        if provider["boundWorkerId"].as_str() != gateway.encryption.worker_id().as_str() {
            return Err(Error::unavailable());
        }
        request.body["model"] = json!(native);
        if request.body["reasoning"].is_null()
            && let Some(reasoning) = route["options"]["parameters"].get("reasoning")
        {
            request.body["reasoning"] = reasoning.clone();
        }
        Ok(Self::Claude {
            manager: gateway.claude_code.clone(),
            owner: binding.0.clone(),
            server: binding
                .1
                .as_js_string()
                .ok_or_else(Error::unavailable)?
                .clone(),
            account,
            request,
        })
    }

    pub(super) async fn relay(
        self,
        head: oneshot::Sender<Result<upstream::Head, Error>>,
        items: mpsc::Sender<io::Result<Bytes>>,
        receipt: Arc<Mutex<Receipt>>,
        signal: Signal,
    ) -> anyhow::Result<()> {
        match self {
            Self::Http(call) => call.relay(head, items, receipt).await?,
            Self::Chatgpt {
                access,
                account,
                call,
            } => {
                let call = async {
                    let lease = access
                        .get(account.clone())
                        .await
                        .map_err(|_| Error::from_code("provider_authentication_failed"))?;
                    let credential = lease.value();
                    let identity = &credential["providerIdentity"];
                    if credential["providerKind"] != "chatgpt"
                        || identity["kind"] != "chatgpt"
                        || credential["providerId"].as_js_string() != Some(&account.provider)
                        || credential["providerAccountId"].as_js_string() != Some(&account.id)
                    {
                        return Err(Error::unavailable());
                    }
                    call.chatgpt(
                        credential["accessToken"]
                            .as_str()
                            .ok_or_else(Error::unavailable)?,
                        identity["accountId"]
                            .as_str()
                            .ok_or_else(Error::unavailable)?,
                    )
                }
                .await;
                match call {
                    Ok(call) => call.relay(head, items, receipt).await?,
                    Err(error) => {
                        let _ = head.send(Err(error));
                    }
                }
            }
            Self::Claude {
                manager,
                owner,
                server,
                account,
                request,
            } => {
                let response = manager
                    .external_responses(
                        &owner,
                        &server,
                        &WireValue::String(account),
                        &request.model,
                        &request.body,
                        &signal,
                    )
                    .await;
                match response {
                    Err(error) => {
                        let _ = head.send(Err(claude_error(&error)));
                    }
                    Ok(response) => {
                        {
                            let mut receipt = receipt.lock().unwrap();
                            receipt.completed = true;
                            receipt.usage = response.usage;
                        }
                        let body = Bytes::from(response.body);
                        if request.stream {
                            if head.send(Ok(upstream::Head::Stream)).is_ok() {
                                let _ = items.send(Ok(body)).await;
                            }
                        } else {
                            let _ = head.send(Ok(upstream::Head::Json(body)));
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

fn claude_error(error: &anyhow::Error) -> Error {
    if let Some(error) = error.downcast_ref::<Error>() {
        return *error;
    }
    match error.downcast_ref::<Failure>() {
        Some(Failure::SignIn) => Error::from_code("provider_authentication_failed"),
        Some(Failure::Quota) => Error::from_code("upstream_rate_limited"),
        Some(Failure::Model) => Error::missing_model(),
        Some(Failure::Timeout) => Error::new(
            StatusCode::GATEWAY_TIMEOUT,
            "provider_timed_out",
            "Claude Code timed out.",
        ),
        Some(Failure::UpstreamUnavailable) => Error::unavailable(),
        _ => Error::upstream(),
    }
}
