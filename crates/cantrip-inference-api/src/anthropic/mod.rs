//! Anthropic Messages on top of the existing caller-executed inference route.
mod output;
mod request;
mod stream;

use crate::{
    Backend, Catalog, Error, InferenceRequest, MAX_RESPONSE_BYTES, Operation, parse_json_body,
};
use axum::{
    Json, Router, body,
    extract::{Path, Query, Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::future::Future;

pub const BASE_PATH: &str = "/anthropic";
pub const MESSAGES_PATH: &str = "/anthropic/v1/messages";
pub const COUNT_PATH: &str = "/anthropic/v1/messages/count_tokens";
pub const MODELS_PATH: &str = "/anthropic/v1/models";
pub const MODEL_PATH: &str = "/anthropic/v1/models/{model}";

pub fn is_route(path: &str) -> bool {
    matches!(path, MESSAGES_PATH | COUNT_PATH | MODELS_PATH)
        || path
            .strip_prefix(MODELS_PATH)
            .is_some_and(|tail| tail.starts_with('/'))
}

#[derive(Debug)]
pub struct Failure(Error);

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self(error)
    }
}

impl Failure {
    fn body(&self) -> Value {
        let kind = match self.0.status {
            StatusCode::UNAUTHORIZED => "authentication_error",
            StatusCode::FORBIDDEN => "permission_error",
            StatusCode::NOT_FOUND => "not_found_error",
            StatusCode::PAYLOAD_TOO_LARGE => "request_too_large",
            StatusCode::TOO_MANY_REQUESTS => "rate_limit_error",
            status if status.is_client_error() => "invalid_request_error",
            _ => "api_error",
        };
        json!({"type":"error","error":{"type":kind,"message":self.0.message},"request_id":null})
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0.status, Json(self.body())).into_response()
    }
}

pub fn no_token_count() -> Failure {
    Error::new(
        StatusCode::NOT_FOUND,
        "token_count_unavailable",
        "This inference gateway does not provide a model-specific Messages token count.",
    )
    .into()
}

pub async fn messages<F, Fut>(input: Request, infer: F) -> Result<Response, Failure>
where
    F: FnOnce(InferenceRequest) -> Fut,
    Fut: Future<Output = Result<Response, Error>>,
{
    if let Some(version) = input.headers().get("anthropic-version")
        && version != "2023-06-01"
    {
        return Err(Error::invalid("Use anthropic-version 2023-06-01.").into());
    }
    let chat = request::translate(parse_json_body(input).await?)?;
    let model = chat.model.clone();
    let streaming = chat.stream;
    let upstream = infer(chat).await?;
    if streaming {
        return Ok((
            [
                (header::CONTENT_TYPE, "text/event-stream"),
                (header::CACHE_CONTROL, "no-cache"),
            ],
            stream::translate(upstream.into_body(), model),
        )
            .into_response());
    }
    let bytes = body::to_bytes(upstream.into_body(), MAX_RESPONSE_BYTES)
        .await
        .map_err(|_| Error::upstream())?;
    let reply = serde_json::from_slice(&bytes).map_err(|_| Error::upstream())?;
    let mut output = output::Output::new(model);
    output.read(&reply, false)?;
    let (message, _) = output.finish(false)?;
    Ok(Json(message).into_response())
}

#[derive(Default, Deserialize)]
pub struct Page {
    limit: Option<usize>,
    after_id: Option<String>,
    before_id: Option<String>,
}

pub fn models(catalog: Catalog, page: Page) -> Result<Response, Failure> {
    let models = catalog
        .models
        .into_iter()
        .filter(|model| model.protocols.contains(&Operation::ChatCompletions))
        .map(model_info)
        .collect::<Vec<_>>();
    let limit = page.limit.unwrap_or(20);
    if !(1..=1000).contains(&limit) || page.after_id.is_some() && page.before_id.is_some() {
        return Err(Error::invalid("Use a limit between 1 and 1000 and one model cursor.").into());
    }
    let position = |id: &str| {
        models
            .iter()
            .position(|model| model["id"] == id)
            .ok_or_else(|| Error::invalid("The model cursor is no longer available."))
    };
    let (start, end, has_more) = if let Some(before) = page.before_id {
        let end = position(&before)?;
        (end.saturating_sub(limit), end, end > limit)
    } else {
        let start = page
            .after_id
            .as_deref()
            .map(position)
            .transpose()?
            .map_or(0, |index| index + 1);
        let end = start.saturating_add(limit).min(models.len());
        (start, end, end < models.len())
    };
    let data = &models[start..end];
    Ok(reply(json!({
        "data":data,"has_more":has_more,
        "first_id":data.first().map(|model| &model["id"]),
        "last_id":data.last().map(|model| &model["id"]),
    })))
}

pub fn model(catalog: Catalog, id: &str) -> Result<Response, Failure> {
    let entry = catalog
        .models
        .into_iter()
        .find(|model| model.model.id == id && model.protocols.contains(&Operation::ChatCompletions))
        .ok_or_else(Error::missing_model)?;
    Ok(reply(model_info(entry)))
}

fn model_info(model: crate::CatalogModel) -> Value {
    let mut info = json!({
        "type":"model","id":model.model.id,"display_name":model.display_name,
        "created_at":"1970-01-01T00:00:00Z",
    });
    if let Some(max) = model.max_output_tokens {
        info["max_tokens"] = json!(max);
    }
    info
}

fn reply(body: Value) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

pub(super) fn routes<B: Backend>() -> Router<B> {
    Router::new()
        .route(
            MODELS_PATH,
            get(
                |State(backend): State<B>, Query(page): Query<Page>| async move {
                    models(backend.catalog().await?, page)
                },
            ),
        )
        .route(
            MODEL_PATH,
            get(
                |State(backend): State<B>, Path(id): Path<String>| async move {
                    model(backend.catalog().await?, &id)
                },
            ),
        )
        .route(
            MESSAGES_PATH,
            post(|State(backend): State<B>, request: Request| async move {
                messages(
                    request,
                    |request| async move { backend.infer(request).await },
                )
                .await
            }),
        )
        .route(COUNT_PATH, post(|| async { no_token_count() }))
}
