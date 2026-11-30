//! Worker authentication is resolved against the owning Cantrip account.
use super::middleware::{self, Context};
use crate::{
    auth::service::AuthService, settings::repository::SettingsRepository, workers::credentials,
};
use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use cantrip_inference_api::Error;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueryInput {
    worker_id: String,
    model: Option<String>,
}

async fn worker_models(
    State(service): State<Arc<AuthService>>,
    Extension(context): Extension<Arc<Context>>,
    Query(input): Query<QueryInput>,
    headers: HeaderMap,
) -> Response {
    let authorization = middleware::value(&headers, "authorization");
    let authentication = credentials::authenticate(
        &service.workers.repository,
        &service.config,
        authorization.as_deref(),
        &input.worker_id,
        "worker:agent-tools",
    )
    .await;
    let owner = match authentication {
        Ok(Some(authentication)) => authentication.credential.owner_id,
        Ok(None) => {
            return Error::new(
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                "The worker is not authenticated.",
            )
            .into_response();
        }
        Err(cause) => return middleware::failure(&service, &context.id, &cause),
    };
    match service
        .workers
        .repository
        .get_worker(&owner, &input.worker_id)
        .await
    {
        Ok(Some(_)) => {}
        Ok(None) => return Error::unavailable().into_response(),
        Err(cause) => return middleware::failure(&service, &context.id, &cause),
    }

    let repository = SettingsRepository::new(service.repository.database.clone());
    let routes = match repository
        .inference_api_routes(&owner, &input.worker_id)
        .await
    {
        Ok(routes) => routes,
        Err(cause) => return middleware::failure(&service, &context.id, &cause),
    };
    let response = match input.model.as_deref() {
        Some(model) => match routes
            .into_iter()
            .find(|(candidate, _)| candidate.id == model)
        {
            Some((_, route)) => route,
            None => return Error::missing_model().into_response(),
        },
        None => json!({"data": routes.into_iter().map(|(model, _)| model).collect::<Vec<_>>()}),
    };
    Json(response).into_response()
}

pub(super) fn routes() -> Router<Arc<AuthService>> {
    Router::new().route("/api/internal/inference/worker/models", get(worker_models))
}
