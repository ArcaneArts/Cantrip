//! The public wire contract used by all Cantrip inference listeners.
pub mod anthropic;
mod codex;
mod health;
mod listener;
mod model;

pub use codex::{CODEX_CATALOG_PATH, CodexCatalogQuery, codex_catalog};
pub use health::{AccountHealth, LimitKind, RateLimit, Receipt};
pub use listener::{
    CLIENT_PORT, WORKER_ENDPOINT_FILE, WORKER_PORT, WorkerEndpoint, bind_loopback, serve_loopback,
};
pub use model::{Catalog, CatalogModel, Model, chat_completions_contract, provider_family};

use axum::{
    Json, Router, body,
    extract::{Query, Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use std::future::Future;

pub const MAX_REQUEST_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_RELAY_FRAME_BYTES: usize = 32 * 1024;
pub const HOP_HEADER: &str = "cantrip-inference-hop";

pub fn rewrite_model_id(body: &mut Value, model: &str) {
    for field in ["model", "model_id"] {
        if body.get(field).is_some() {
            body[field] = json!(model);
        }
        if body["response"].get(field).is_some() {
            body["response"][field] = json!(model);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    ChatCompletions,
    Responses,
}

impl Operation {
    pub fn from_path(path: &str) -> Option<Self> {
        match path {
            "chat/completions" => Some(Self::ChatCompletions),
            "responses" => Some(Self::Responses),
            _ => None,
        }
    }

    pub fn path(self) -> &'static str {
        match self {
            Self::ChatCompletions => "chat/completions",
            Self::Responses => "responses",
        }
    }
}

pub struct InferenceRequest {
    pub operation: Operation,
    pub model: String,
    pub stream: bool,
    pub body: Value,
}

impl InferenceRequest {
    pub fn parse(operation: Operation, body: Value) -> Result<Self, Error> {
        let model = body["model"]
            .as_str()
            .filter(|model| !model.is_empty() && model.len() <= 1024)
            .ok_or_else(|| Error::invalid("Specify a model ID from GET /v1/models."))?
            .to_owned();
        let stream = match body.get("stream") {
            None => false,
            Some(value) => value
                .as_bool()
                .ok_or_else(|| Error::invalid("The stream field must be a boolean."))?,
        };
        match operation {
            Operation::ChatCompletions => {
                if body["messages"].as_array().is_none_or(Vec::is_empty) {
                    return Err(Error::invalid("Provide at least one chat message."));
                }
            }
            Operation::Responses => {
                if body.get("input").is_none_or(Value::is_null) {
                    return Err(Error::invalid("Provide input for the response."));
                }
                if body["background"] == true
                    || ["previous_response_id", "conversation", "prompt"]
                        .into_iter()
                        .any(|field| !body[field].is_null())
                {
                    return Err(Error::invalid(
                        "Send the conversation history and tool outputs in input. Stored and background responses are unavailable.",
                    ));
                }
            }
        }
        if body["store"] == true {
            return Err(Error::invalid(
                "Send conversation history with each request. Stored responses are unavailable.",
            ));
        }
        if body["tools"]
            .as_array()
            .is_some_and(|tools| tools.iter().any(|tool| !caller_tool(operation, tool)))
        {
            return Err(Error::invalid(
                "This endpoint accepts caller-executed function tools.",
            ));
        }
        Ok(Self {
            operation,
            model,
            stream,
            body,
        })
    }
}

fn caller_tool(operation: Operation, tool: &Value) -> bool {
    tool["type"] == "function"
        || (operation == Operation::Responses
            && tool["type"] == "namespace"
            && tool["name"].is_string()
            && tool["tools"]
                .as_array()
                .is_some_and(|children| children.iter().all(|child| child["type"] == "function")))
}

#[derive(Clone, Copy, Debug)]
pub struct Error {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: &'static str,
}

impl Error {
    pub const fn new(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
        }
    }

    pub const fn invalid(message: &'static str) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid_request", message)
    }

    pub const fn missing_model() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "model_not_found",
            "Choose an available model from GET /v1/models.",
        )
    }

    pub const fn unavailable() -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "inference_unavailable",
            "No connected worker can serve this model right now.",
        )
    }

    pub const fn upstream() -> Self {
        Self::new(
            StatusCode::BAD_GATEWAY,
            "upstream_error",
            "The model endpoint could not complete the request.",
        )
    }

    pub fn from_code(code: &str) -> Self {
        match code {
            "model_not_found" => Self::missing_model(),
            "inference_unavailable" | "unauthorized" | "inference_cancelled" => Self::unavailable(),
            "invalid_request" => Self::invalid("Send a valid inference request."),
            "unsupported_inference_operation" => Self::new(
                StatusCode::BAD_REQUEST,
                "unsupported_inference_operation",
                "The model endpoint does not support this operation.",
            ),
            "upstream_rejected_request" => Self::new(
                StatusCode::BAD_REQUEST,
                "upstream_rejected_request",
                "The model endpoint rejected the request. Check the model's supported parameters.",
            ),
            "upstream_rate_limited" => Self::new(
                StatusCode::TOO_MANY_REQUESTS,
                "upstream_rate_limited",
                "The model endpoint is rate limited. Try again later.",
            ),
            "provider_authentication_failed" => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "provider_authentication_failed",
                "The model endpoint rejected its configured credentials.",
            ),
            "subscription_account_unavailable" => Self::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "subscription_account_unavailable",
                "This conversation’s ChatGPT account is unavailable. Restore the original account or start a new conversation.",
            ),
            "provider_timed_out" => Self::new(
                StatusCode::GATEWAY_TIMEOUT,
                "provider_timed_out",
                "The subscription provider timed out.",
            ),
            _ => Self::upstream(),
        }
    }

    pub fn body(self) -> Value {
        let kind = match self.status {
            StatusCode::UNAUTHORIZED => "authentication_error",
            StatusCode::TOO_MANY_REQUESTS => "rate_limit_error",
            status if status.is_client_error() => "invalid_request_error",
            _ => "server_error",
        };
        json!({"error":{"message":self.message,"type":kind,"param":null,"code":self.code}})
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.status, Json(self.body())).into_response()
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message)
    }
}

impl std::error::Error for Error {}

pub trait Backend: Clone + Send + Sync + 'static {
    fn catalog(&self) -> impl Future<Output = Result<Catalog, Error>> + Send;
    fn infer(
        &self,
        request: InferenceRequest,
    ) -> impl Future<Output = Result<Response, Error>> + Send;
}

pub fn router<B: Backend>(backend: B) -> Router {
    Router::new()
        .merge(anthropic::routes::<B>())
        .route("/v1/models", get(models::<B>))
        .route(Catalog::PUBLIC_PATH, get(catalog::<B>))
        .route(CODEX_CATALOG_PATH, get(codex_models::<B>))
        .route("/v1/chat/completions", post(chat::<B>))
        .route("/v1/responses", post(responses::<B>))
        .with_state(backend)
}

async fn models<B: Backend>(State(backend): State<B>) -> Result<Json<Value>, Error> {
    Ok(Json(backend.catalog().await?.openai_list()))
}

async fn catalog<B: Backend>(State(backend): State<B>) -> Result<Response, Error> {
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(backend.catalog().await?),
    )
        .into_response())
}

async fn codex_models<B: Backend>(
    State(backend): State<B>,
    Query(query): Query<CodexCatalogQuery>,
) -> Result<Response, Error> {
    let models = codex_catalog(&backend.catalog().await?, query);
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(models)).into_response())
}

async fn chat<B: Backend>(State(backend): State<B>, request: Request) -> Result<Response, Error> {
    infer(backend, Operation::ChatCompletions, request).await
}

async fn responses<B: Backend>(
    State(backend): State<B>,
    request: Request,
) -> Result<Response, Error> {
    infer(backend, Operation::Responses, request).await
}

async fn infer<B: Backend>(
    backend: B,
    operation: Operation,
    request: Request,
) -> Result<Response, Error> {
    backend.infer(parse_http(operation, request).await?).await
}

pub async fn parse_http(operation: Operation, request: Request) -> Result<InferenceRequest, Error> {
    InferenceRequest::parse(operation, parse_json_body(request).await?)
}

async fn parse_json_body(request: Request) -> Result<Value, Error> {
    if request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.split(';').next().unwrap_or("").trim())
        .is_none_or(|mime| !mime.eq_ignore_ascii_case("application/json"))
    {
        return Err(Error::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_content_type",
            "Send an application/json request.",
        ));
    }
    let bytes = body::to_bytes(request.into_body(), MAX_REQUEST_BYTES)
        .await
        .map_err(|_| {
            Error::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "invalid_request_body",
                "The request body could not be read within the size limit.",
            )
        })?;
    serde_json::from_slice(&bytes)
        .map_err(|_| Error::invalid("Send a valid JSON inference request."))
}
