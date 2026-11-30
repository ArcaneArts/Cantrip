//! Inference permissions share the existing Cantrip worker enrollment.
mod desktop;
mod dispatch;
mod hosted;

pub(super) use hosted::{is_public_route, requires_secure_transport};

use super::middleware;
use crate::{auth::service::AuthService, workers::credentials};
use axum::{
    Json, Router,
    extract::{Query, Request, State},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use cantrip_inference_api::{Catalog, Error, Operation, parse_http};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkerQuery {
    worker_id: String,
}

async fn authenticate_worker(
    service: &AuthService,
    worker: &str,
    headers: &HeaderMap,
) -> Result<String, Error> {
    let authorization = middleware::value(headers, "authorization");
    let authentication = credentials::authenticate(
        &service.workers.repository,
        &service.config,
        authorization.as_deref(),
        worker,
        "worker:agent-tools",
    )
    .await
    .map_err(|_| Error::unavailable())?
    .ok_or_else(|| {
        Error::new(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "The worker is not authenticated.",
        )
    })?;
    let owner = authentication.credential.owner_id;
    if service
        .workers
        .repository
        .get_worker(&owner, worker)
        .await
        .map_err(|_| Error::unavailable())?
        .is_none()
    {
        return Err(Error::unavailable());
    }
    Ok(owner)
}

async fn worker_models(
    State(service): State<Arc<AuthService>>,
    Query(input): Query<WorkerQuery>,
    headers: HeaderMap,
) -> Result<Json<Value>, Error> {
    let owner = authenticate_worker(&service, &input.worker_id, &headers).await?;
    let catalog = dispatch::catalog(&service, &owner).await?;
    Ok(Json(catalog.openai_list()))
}

async fn worker_catalog(
    State(service): State<Arc<AuthService>>,
    Query(input): Query<WorkerQuery>,
    headers: HeaderMap,
) -> Result<Json<Catalog>, Error> {
    let owner = authenticate_worker(&service, &input.worker_id, &headers).await?;
    let catalog = dispatch::catalog(&service, &owner).await?;
    Ok(Json(catalog))
}

async fn worker_chat(
    State(service): State<Arc<AuthService>>,
    Query(input): Query<WorkerQuery>,
    request: Request,
) -> Result<Response, Error> {
    worker_infer(
        service,
        &input.worker_id,
        Operation::ChatCompletions,
        request,
    )
    .await
}

async fn worker_responses(
    State(service): State<Arc<AuthService>>,
    Query(input): Query<WorkerQuery>,
    request: Request,
) -> Result<Response, Error> {
    worker_infer(service, &input.worker_id, Operation::Responses, request).await
}

async fn worker_infer(
    service: Arc<AuthService>,
    worker: &str,
    operation: Operation,
    request: Request,
) -> Result<Response, Error> {
    let owner = authenticate_worker(&service, worker, request.headers()).await?;
    let request = parse_http(operation, request).await?;
    dispatch::infer(service, owner, Some(worker), request).await
}

pub(super) fn routes() -> Router<Arc<AuthService>> {
    Router::new()
        .merge(desktop::routes())
        .merge(hosted::routes())
        .route("/api/internal/inference/worker/models", get(worker_models))
        .route(
            "/api/internal/inference/worker/cantrip/models",
            get(worker_catalog),
        )
        .route(
            "/api/internal/inference/worker/chat/completions",
            post(worker_chat),
        )
        .route(
            "/api/internal/inference/worker/responses",
            post(worker_responses),
        )
}
