//! Optional bearer-authenticated inference on the Cantrip server origin.
use super::dispatch;
use crate::{
    auth::service::AuthService,
    http::middleware::{self, Context},
    settings::{inference_api::Subscription, repository::SettingsRepository},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, Request, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use cantrip_inference_api::{
    CODEX_CATALOG_PATH, Catalog, CodexCatalogQuery, Error, HOP_HEADER, Operation, anthropic,
    codex_catalog, parse_http,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

pub(crate) const MODELS: &str = "/v1/models";
const CHAT: &str = "/v1/chat/completions";
const RESPONSES: &str = "/v1/responses";
const SETTINGS: &str = "/api/settings/inference-endpoint";
const KEY: &str = "/api/settings/inference-endpoint/key";
const SUBSCRIPTIONS: &str = "/api/settings/inference-subscriptions";

pub(in crate::http) fn is_public_route(path: &str) -> bool {
    anthropic::is_route(path)
        || matches!(
            path,
            MODELS | Catalog::PUBLIC_PATH | CODEX_CATALOG_PATH | CHAT | RESPONSES
        )
}

pub(in crate::http) fn requires_secure_transport(path: &str) -> bool {
    is_public_route(path) || matches!(path, SETTINGS | KEY | SUBSCRIPTIONS)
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
    authenticate_key(service, headers, false).await
}

async fn authenticate_key(
    service: &AuthService,
    headers: &HeaderMap,
    messages: bool,
) -> Result<String, Error> {
    if headers.contains_key(HOP_HEADER) {
        return Err(Error::invalid(
            "Choose a model provider outside this inference gateway.",
        ));
    }
    if headers.get_all(header::AUTHORIZATION).iter().count() > 1
        || (messages && headers.get_all("x-api-key").iter().count() > 1)
    {
        return Err(unauthorized());
    }
    let bearer = if headers.contains_key(header::AUTHORIZATION) {
        let authorization = middleware::value(headers, "authorization").ok_or_else(unauthorized)?;
        let (scheme, key) = authorization.split_once(' ').ok_or_else(unauthorized)?;
        if !scheme.eq_ignore_ascii_case("Bearer") {
            return Err(unauthorized());
        }
        Some(key.to_owned())
    } else {
        None
    };
    let alternate = if messages && headers.contains_key("x-api-key") {
        Some(middleware::value(headers, "x-api-key").ok_or_else(unauthorized)?)
    } else {
        None
    };
    if let (Some(bearer), Some(alternate)) = (&bearer, &alternate)
        && bearer != alternate
    {
        return Err(unauthorized());
    }
    let key = bearer.or(alternate).ok_or_else(unauthorized)?;
    SettingsRepository::new(service.repository.database.clone())
        .inference_endpoint_owner(&key)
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
    Query(query): Query<CodexCatalogQuery>,
    headers: HeaderMap,
) -> Result<Response, Error> {
    let owner = authenticate(&service, &headers).await?;
    Ok(reply(codex_catalog(
        &dispatch::catalog(&service, &owner).await?,
        query,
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

async fn messages(
    State(service): State<Arc<AuthService>>,
    request: Request,
) -> Result<Response, anthropic::Failure> {
    let owner = authenticate_key(&service, request.headers(), true).await?;
    anthropic::messages(request, |request| {
        dispatch::infer(service, owner, None, request)
    })
    .await
}

async fn messages_models(
    State(service): State<Arc<AuthService>>,
    Query(page): Query<anthropic::Page>,
    headers: HeaderMap,
) -> Result<Response, anthropic::Failure> {
    let owner = authenticate_key(&service, &headers, true).await?;
    anthropic::models(dispatch::catalog(&service, &owner).await?, page)
}

async fn messages_model(
    State(service): State<Arc<AuthService>>,
    Path(model): Path<String>,
    headers: HeaderMap,
) -> Result<Response, anthropic::Failure> {
    let owner = authenticate_key(&service, &headers, true).await?;
    anthropic::model(dispatch::catalog(&service, &owner).await?, &model)
}

async fn messages_count(
    State(service): State<Arc<AuthService>>,
    headers: HeaderMap,
) -> Result<Response, anthropic::Failure> {
    authenticate_key(&service, &headers, true).await?;
    Err(anthropic::no_token_count())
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

async fn subscriptions(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
) -> Result<Response, Error> {
    let owner = settings_owner(&context)?;
    let settings = SettingsRepository::new(service.repository.database.clone())
        .inference_subscriptions(owner)
        .await
        .map_err(|_| control_error())?;
    Ok(reply(json!(settings)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubscriptionChange {
    provider: Subscription,
    enabled: bool,
    confirmed: bool,
}

async fn set_subscription(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
    Json(input): Json<SubscriptionChange>,
) -> Result<Response, Error> {
    let owner = settings_owner(&context)?;
    if input.enabled && !input.confirmed {
        return Err(Error::invalid(
            "Confirm the provider terms notice to enable subscription inference.",
        ));
    }
    let settings = SettingsRepository::new(service.repository.database.clone())
        .set_inference_subscription(owner, input.provider, input.enabled)
        .await
        .map_err(|_| control_error())?;
    Ok(reply(json!(settings)))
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
        .route(anthropic::MESSAGES_PATH, post(messages))
        .route(anthropic::MODELS_PATH, get(messages_models))
        .route(anthropic::MODEL_PATH, get(messages_model))
        .route(anthropic::COUNT_PATH, post(messages_count))
        .route(CODEX_CATALOG_PATH, get(codex_models))
        .route(CHAT, post(chat))
        .route(RESPONSES, post(responses))
        .route(SETTINGS, get(status).patch(toggle))
        .route(SUBSCRIPTIONS, get(subscriptions).patch(set_subscription))
        .route(KEY, get(reveal).post(regenerate))
}
