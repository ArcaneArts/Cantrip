use crate::{
    auth::service::AuthService,
    settings::{inference_api::Candidate, repository::SettingsRepository},
    wire::{Value, value::json},
    workers::{
        bridge::{CommandError, EventHandler},
        command_bus::RequestTimeout,
    },
};
use axum::{
    body::{Body, Bytes},
    http::header,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use cantrip_inference_api::{
    Catalog, CatalogModel, Error, InferenceRequest, MAX_RELAY_FRAME_BYTES, Receipt,
};
use std::{
    collections::BTreeMap,
    io,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::sync::mpsc;

pub(super) async fn available(
    service: &AuthService,
    owner: &str,
) -> Result<(Vec<String>, Vec<Candidate>), Error> {
    let workers = service
        .workers
        .repository
        .list_workers(owner)
        .await
        .map_err(|_| Error::unavailable())?;
    let connected = workers
        .into_iter()
        .filter_map(|worker| {
            let id = worker["workerId"].as_str()?;
            service
                .workers
                .commands
                .is_connected(id)
                .then(|| id.to_owned())
        })
        .collect();
    let routes = SettingsRepository::new(service.repository.database.clone())
        .inference_api_routes(owner)
        .await
        .map_err(|_| Error::unavailable())?;
    Ok((connected, routes))
}

pub(super) async fn catalog(service: &AuthService, owner: &str) -> Result<Catalog, Error> {
    let (connected, candidates) = available(service, owner).await?;
    let mut models = BTreeMap::<String, CatalogModel>::new();
    for candidate in candidates {
        if candidate.select_worker(&connected, None).is_some() {
            let entry = candidate.catalog;
            models
                .entry(entry.model.id.clone())
                .and_modify(|model| model.merge_route(&entry))
                .or_insert(entry);
        }
    }
    Ok(Catalog::new(models.into_values().collect()))
}

pub(super) async fn infer(
    service: Arc<AuthService>,
    owner: String,
    origin: Option<&str>,
    request: InferenceRequest,
) -> Result<Response, Error> {
    let (connected, mut candidates) = available(&service, &owner).await?;
    candidates.retain(|candidate| candidate.catalog.model.id == request.model);
    if candidates.is_empty() {
        return Err(Error::missing_model());
    }
    let accepts_operation = |candidate: &Candidate| {
        !matches!(
            candidate.catalog.model.owned_by.as_str(),
            "chatgpt" | "claude-code"
        ) || candidate.catalog.protocols.contains(&request.operation)
    };
    if !candidates.iter().any(accepts_operation) {
        return Err(Error::invalid(
            "This subscription model uses the Responses API.",
        ));
    }
    candidates.retain(|candidate| {
        accepts_operation(candidate) && candidate.select_worker(&connected, origin).is_some()
    });
    let repository = SettingsRepository::new(service.repository.database.clone());
    if candidates
        .first()
        .is_some_and(|candidate| candidate.catalog.model.owned_by == "chatgpt")
        && let Some(conversation) = request.body["prompt_cache_key"]
            .as_str()
            .filter(|key| !key.is_empty() && key.len() <= 1024)
    {
        let route = repository
            .inference_chatgpt_conversation(&owner, &request.model, conversation, candidates)
            .await
            .map_err(|_| Error::unavailable())?
            .ok_or_else(|| Error::from_code("subscription_account_unavailable"))?;
        let worker = route
            .select_worker(&connected, origin)
            .ok_or_else(Error::unavailable)?;
        return attempt(service, owner, worker.to_owned(), &request, route)
            .await
            .map_err(|failure| failure.error);
    }
    // A single retry is reserved for an explicit upstream rejection before response output.
    let mut rejection = None;
    for _ in 0..2 {
        let selected = repository
            .select_inference_api_account(&owner, &request.model, candidates)
            .await
            .map_err(|_| Error::unavailable())?;
        let Some(candidate) = selected else {
            return Err(rejection.unwrap_or_else(Error::unavailable));
        };
        let worker = candidate
            .select_worker(&connected, origin)
            .ok_or_else(Error::unavailable)?;
        match attempt(
            service.clone(),
            owner.clone(),
            worker.to_owned(),
            &request,
            candidate,
        )
        .await
        {
            Ok(response) => return Ok(response),
            Err(error) if error.retryable && rejection.is_none() => {
                rejection = Some(error.error);
                candidates = repository
                    .inference_api_routes(&owner)
                    .await
                    .map_err(|_| Error::unavailable())?;
                candidates.retain(|candidate| {
                    candidate.catalog.model.id == request.model
                        && accepts_operation(candidate)
                        && candidate.select_worker(&connected, origin).is_some()
                });
            }
            Err(error) => return Err(error.error),
        }
    }
    Err(rejection.unwrap_or_else(Error::unavailable))
}

struct Failed {
    error: Error,
    retryable: bool,
}

impl From<Error> for Failed {
    fn from(error: Error) -> Self {
        Self {
            error,
            retryable: false,
        }
    }
}

enum Event {
    Head(bool),
    Chunk(Bytes),
    Finished(Result<(), Failed>),
}

struct Cancel {
    service: Arc<AuthService>,
    worker: String,
    command: Value,
    settled: Arc<AtomicBool>,
}

impl Drop for Cancel {
    fn drop(&mut self) {
        if !self.settled.load(Ordering::Acquire) {
            let (service, worker, command) = (
                self.service.clone(),
                self.worker.clone(),
                self.command.clone(),
            );
            tokio::spawn(async move {
                let _ = service
                    .workers
                    .commands
                    .request(&worker, command, Some(Duration::from_secs(10)), None)
                    .await;
            });
        }
    }
}

async fn attempt(
    service: Arc<AuthService>,
    owner: String,
    worker: String,
    request: &InferenceRequest,
    candidate: Candidate,
) -> Result<Response, Failed> {
    let operation_id = uuid::Uuid::new_v4().to_string();
    let scope = json!({"type":"inference.api.cancel","serverId":service.server_id,
        "ownerId":owner,"workerId":worker,"operationId":operation_id});
    let settled = Arc::new(AtomicBool::new(false));
    let cancel = Cancel {
        service: service.clone(),
        worker: worker.clone(),
        command: scope.clone(),
        settled: settled.clone(),
    };
    let mut command = scope;
    command["type"] = json!("inference.api.run");
    command["operation"] = json!(request.operation.path());
    command["input"] = Value::from_serialize(&request.body);
    command["route"] = Value::from_serialize(&candidate.runtime);
    let (send, mut incoming) = mpsc::channel(16);
    let on_event = handler(send.clone(), request.stream);
    tokio::spawn(async move {
        let result = service
            .workers
            .commands
            .request_with_timeout(
                &worker,
                command,
                RequestTimeout::After(Duration::from_secs(1800)),
                Some(on_event),
            )
            .await;
        let command_finished = result.is_ok();
        let result = match result {
            Ok(Some(result)) => {
                let receipt: Receipt =
                    serde_json::from_str(&result["receipt"].stringify()).unwrap_or_default();
                let repository = SettingsRepository::new(service.repository.database.clone());
                let observed = if let Some(health) = &receipt.health {
                    repository
                        .observe_inference_api_account(&owner, &candidate, health)
                        .await
                        .is_ok()
                        && health.retry_after_ms.is_some()
                } else {
                    false
                };
                if let Some(usage) = receipt.usage {
                    let _ = repository
                        .record_token_usage(
                            &owner,
                            &usage_input(
                                &operation_id,
                                &worker,
                                &candidate,
                                receipt.completed,
                                &usage,
                            ),
                        )
                        .await;
                }
                result["error"].as_str().map_or(Ok(()), |code| {
                    Err(Failed {
                        error: Error::from_code(code),
                        retryable: observed
                            && matches!(
                                code,
                                "upstream_rate_limited" | "provider_authentication_failed"
                            ),
                    })
                })
            }
            _ => Err(Error::unavailable().into()),
        };
        if command_finished {
            settled.store(true, Ordering::Release);
        }
        let _ = send.send(Event::Finished(result)).await;
    });
    match incoming.recv().await {
        Some(Event::Head(stream)) => {
            let body = Body::from_stream(futures::stream::unfold(
                (incoming, cancel),
                |(mut incoming, cancel)| async move {
                    match incoming.recv().await {
                        Some(Event::Chunk(chunk)) => Some((Ok(chunk), (incoming, cancel))),
                        Some(Event::Finished(Ok(()))) => None,
                        _ => {
                            incoming.close();
                            Some((
                                Err(io::Error::other("The inference stream was interrupted.")),
                                (incoming, cancel),
                            ))
                        }
                    }
                },
            ));
            let content_type = if stream {
                "text/event-stream"
            } else {
                "application/json"
            };
            Ok((
                [
                    (header::CONTENT_TYPE, content_type),
                    (header::CACHE_CONTROL, "no-cache"),
                ],
                body,
            )
                .into_response())
        }
        Some(Event::Finished(Err(error))) => Err(error),
        _ => Err(Error::upstream().into()),
    }
}

fn handler(send: mpsc::Sender<Event>, stream: bool) -> EventHandler {
    let valid_head = Arc::new(AtomicBool::new(false));
    Arc::new(move |event| {
        let send = send.clone();
        let valid_head = valid_head.clone();
        Box::pin(async move {
            let malformed = || CommandError {
                message: "The worker inference stream was interrupted.".into(),
                code: None,
                unavailable: false,
                request_id: None,
                encoding_error: None,
                inference: None,
            };
            let event = match event["type"].as_str() {
                Some("inference.api.head")
                    if event["stream"].as_bool() == Some(stream)
                        && !valid_head.swap(true, Ordering::AcqRel) =>
                {
                    Event::Head(stream)
                }
                Some("inference.api.chunk") if valid_head.load(Ordering::Acquire) => {
                    let encoded = event["bytes"].as_str().ok_or_else(malformed)?;
                    if encoded.len() > MAX_RELAY_FRAME_BYTES.div_ceil(3) * 4 {
                        return Err(malformed());
                    }
                    let chunk = STANDARD.decode(encoded).map_err(|_| malformed())?;
                    if chunk.len() > MAX_RELAY_FRAME_BYTES {
                        return Err(malformed());
                    }
                    Event::Chunk(Bytes::from(chunk))
                }
                _ => return Err(malformed()),
            };
            send.send(event).await.map_err(|_| malformed())
        })
    })
}

fn usage_input(
    operation: &str,
    worker: &str,
    candidate: &Candidate,
    completed: bool,
    usage: &serde_json::Value,
) -> Value {
    let count = |path: &str| {
        usage
            .pointer(path)
            .and_then(|value| value.as_i64())
            .filter(|value| *value >= 0)
    };
    let either = |first, second| count(first).or_else(|| count(second));
    let usage = json!({
        "inputTokens":either("/input_tokens","/prompt_tokens"),
        "outputTokens":either("/output_tokens","/completion_tokens"),
        "totalTokens":count("/total_tokens"),
        "cachedInputTokens":either("/input_tokens_details/cached_tokens","/prompt_tokens_details/cached_tokens"),
        "reasoningOutputTokens":either("/output_tokens_details/reasoning_tokens","/completion_tokens_details/reasoning_tokens")
    });
    json!({
        "sourceKey":format!("inference-api:{operation}"),
        "modelRouteId":candidate.runtime["routeId"],
        "providerAccountId":candidate.runtime["provider"]["accountId"],
        "workerId":worker,
        "executionAttemptId":operation,
        "attemptKind":"external-inference",
        "attemptStatus":if completed { "completed" } else { "unknown" },
        "usage":usage
    })
}
