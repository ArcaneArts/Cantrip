//! Native clients use the existing account session from their webview cookie jar.
use super::dispatch;
use crate::{
    auth::service::AuthService,
    config::AuthMode,
    http::middleware::{self, Context},
};
use axum::{
    Extension, Json, Router,
    extract::{Request, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use cantrip_inference_api::{Catalog, Error, Operation, parse_http};
use serde_json::Value;
use std::sync::Arc;

fn owner(service: &AuthService, context: &Context, headers: &HeaderMap) -> Result<String, Error> {
    if middleware::value(headers, "x-cantrip-native-inference").as_deref() != Some("1")
        || headers.contains_key("origin")
        || headers.contains_key("sec-fetch-site")
    {
        return Err(Error::new(
            StatusCode::FORBIDDEN,
            "native_endpoint_only",
            "Use the Cantrip desktop endpoint.",
        ));
    }
    let user = context
        .principal
        .user
        .as_ref()
        .filter(
            |user| match middleware::value(headers, "x-cantrip-account-id").as_deref() {
                Some(expected) => expected == user.id,
                None => service.config.auth_mode == AuthMode::None,
            },
        )
        .ok_or_else(|| {
            Error::new(
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                "Sign in to this Cantrip server.",
            )
        })?;
    Ok(user.id.clone())
}

async fn models(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
    headers: HeaderMap,
) -> Result<Json<Value>, Error> {
    let owner = owner(&service, &context, &headers)?;
    let catalog = dispatch::catalog(&service, &owner).await?;
    Ok(Json(catalog.openai_list()))
}

async fn catalog(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
    headers: HeaderMap,
) -> Result<Json<Catalog>, Error> {
    let owner = owner(&service, &context, &headers)?;
    let catalog = dispatch::catalog(&service, &owner).await?;
    Ok(Json(catalog))
}

async fn chat(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
    request: Request,
) -> Result<Response, Error> {
    infer(service, &context, Operation::ChatCompletions, request).await
}

async fn responses(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
    request: Request,
) -> Result<Response, Error> {
    infer(service, &context, Operation::Responses, request).await
}

async fn infer(
    service: Arc<AuthService>,
    context: &Context,
    operation: Operation,
    request: Request,
) -> Result<Response, Error> {
    let owner = owner(&service, context, request.headers())?;
    let request = parse_http(operation, request).await?;
    dispatch::infer(service, owner, None, request).await
}

pub(super) fn routes() -> Router<Arc<AuthService>> {
    Router::new()
        .route("/api/internal/inference/client/models", get(models))
        .route(
            "/api/internal/inference/client/cantrip/models",
            get(catalog),
        )
        .route(
            "/api/internal/inference/client/chat/completions",
            post(chat),
        )
        .route("/api/internal/inference/client/responses", post(responses))
}
