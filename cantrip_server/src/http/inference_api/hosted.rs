//! Optional bearer-authenticated inference on the Cantrip server origin.
use super::dispatch;
use crate::{
    auth::service::AuthService,
    http::middleware::{self, Context},
    settings::repository::SettingsRepository,
};
use axum::{
    Extension, Json, Router,
    extract::{Request, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use cantrip_inference_api::{
    CODEX_CATALOG_PATH, Catalog, Error, HOP_HEADER, Operation, codex_catalog, parse_http,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

pub(crate) const MODELS: &str = "/v1/models";
const CHAT: &str = "/v1/chat/completions";
const RESPONSES: &str = "/v1/responses";
const SETTINGS: &str = "/api/settings/inference-endpoint";
const KEY: &str = "/api/settings/inference-endpoint/key";

pub(in crate::http) fn is_public_route(path: &str) -> bool {
    matches!(
        path,
        MODELS | Catalog::PUBLIC_PATH | CODEX_CATALOG_PATH | CHAT | RESPONSES
    )
}

pub(in crate::http) fn requires_secure_transport(path: &str) -> bool {
    is_public_route(path) || matches!(path, SETTINGS | KEY)
}

fn unauthorized() -> Error {
    Error::new(
        StatusCode::UNAUTHORIZED,
        "invalid_api_key",
        "Provide a valid Cantrip inference API key.",
    )
}

fn control_error() -> Error {
    Error::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "inference_endpoint_unavailable",
        "The server inference endpoint settings could not be loaded or saved.",
    )
}

fn reply(body: Value) -> Response {
    ([(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

fn settings_owner(context: &Context) -> Result<&str, Error> {
    context
        .principal
        .user
        .as_ref()
        .map(|user| user.id.as_str())
        .ok_or_else(|| {
            Error::new(
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                "Sign in to manage your Cantrip inference endpoint.",
            )
        })
}

async fn authenticate(service: &AuthService, headers: &HeaderMap) -> Result<String, Error> {
    if headers.contains_key(HOP_HEADER) {
        return Err(Error::invalid(
            "Choose a model provider outside this inference gateway.",
        ));
    }
    let authorization = middleware::value(headers, "authorization").ok_or_else(unauthorized)?;
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1 {
        return Err(unauthorized());
    }
    let (scheme, key) = authorization.split_once(' ').ok_or_else(unauthorized)?;
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return Err(unauthorized());
    }
    SettingsRepository::new(service.repository.database.clone())
        .inference_endpoint_owner(key)
        .await
        .map_err(|_| Error::unavailable())?
        .ok_or_else(unauthorized)
}

async fn models(
    State(service): State<Arc<AuthService>>,
    headers: HeaderMap,
) -> Result<Response, Error> {
    let owner = authenticate(&service, &headers).await?;
    let catalog = dispatch::catalog(&service, &owner).await?;
    Ok(reply(catalog.openai_list()))
}

async fn catalog(
    State(service): State<Arc<AuthService>>,
    headers: HeaderMap,
) -> Result<Response, Error> {
    let owner = authenticate(&service, &headers).await?;
    let catalog = dispatch::catalog(&service, &owner).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(catalog)).into_response())
}

async fn codex_models(
    State(service): State<Arc<AuthService>>,
    headers: HeaderMap,
) -> Result<Response, Error> {
    let owner = authenticate(&service, &headers).await?;
    Ok(reply(codex_catalog(
        &dispatch::catalog(&service, &owner).await?,
    )))
}

async fn chat(
    State(service): State<Arc<AuthService>>,
    request: Request,
) -> Result<Response, Error> {
    infer(service, Operation::ChatCompletions, request).await
}

async fn responses(
    State(service): State<Arc<AuthService>>,
    request: Request,
) -> Result<Response, Error> {
    infer(service, Operation::Responses, request).await
}

async fn infer(
    service: Arc<AuthService>,
    operation: Operation,
    request: Request,
) -> Result<Response, Error> {
    let owner = authenticate(&service, request.headers()).await?;
    let request = parse_http(operation, request).await?;
    dispatch::infer(service, owner, None, request).await
}

fn settings(enabled: bool) -> Response {
    reply(json!({"enabled":enabled,"basePath":"/v1"}))
}

async fn status(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
) -> Result<Response, Error> {
    let owner = settings_owner(&context)?;
    let enabled = SettingsRepository::new(service.repository.database.clone())
        .inference_endpoint_enabled(owner)
        .await
        .map_err(|_| control_error())?;
    Ok(settings(enabled))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Toggle {
    enabled: bool,
}

async fn toggle(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
    Json(input): Json<Toggle>,
) -> Result<Response, Error> {
    let owner = settings_owner(&context)?;
    let enabled = SettingsRepository::new(service.repository.database.clone())
        .set_inference_endpoint(&service.config, &service.server_id, owner, input.enabled)
        .await
        .map_err(|_| control_error())?;
    Ok(settings(enabled))
}

async fn reveal(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
) -> Result<Response, Error> {
    let owner = settings_owner(&context)?;
    let api_key = SettingsRepository::new(service.repository.database.clone())
        .reveal_inference_endpoint_key(&service.config, &service.server_id, owner)
        .await
        .map_err(|_| control_error())?
        .ok_or_else(|| {
            Error::new(
                StatusCode::NOT_FOUND,
                "endpoint_disabled",
                "Enable the server inference endpoint to copy its key.",
            )
        })?;
    Ok(reply(json!({"apiKey":api_key.as_str()})))
}

async fn regenerate(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
) -> Result<Response, Error> {
    let owner = settings_owner(&context)?;
    let enabled = SettingsRepository::new(service.repository.database.clone())
        .regenerate_inference_endpoint_key(&service.config, &service.server_id, owner)
        .await
        .map_err(|_| control_error())?
        .ok_or_else(|| {
            Error::new(
                StatusCode::NOT_FOUND,
                "endpoint_disabled",
                "Enable the server inference endpoint to create an API key.",
            )
        })?;
    Ok(settings(enabled))
}

pub(super) fn routes() -> Router<Arc<AuthService>> {
    Router::new()
        .route(MODELS, get(models))
        .route(Catalog::PUBLIC_PATH, get(catalog))
        .route(CODEX_CATALOG_PATH, get(codex_models))
        .route(CHAT, post(chat))
        .route(RESPONSES, post(responses))
        .route(SETTINGS, get(status).patch(toggle))
        .route(KEY, get(reveal).post(regenerate))
}
