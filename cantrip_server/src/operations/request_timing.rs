//! Opt-in request measurements for local performance fixtures.
use axum::{extract::Request, http::HeaderValue, middleware::Next, response::Response};
use std::{cell::Cell, sync::OnceLock, time::Instant};

#[derive(Clone, Copy, Default)]
struct Timing {
    database_wait_ms: f64,
    worker_wait_ms: f64,
    worker_commands: u32,
}

tokio::task_local! {
    static REQUEST_TIMING: Cell<Timing>;
}

pub(crate) async fn run(next: Next, request: Request) -> Response {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if !ENABLED.get_or_init(|| std::env::var("CANTRIP_REQUEST_TIMINGS").as_deref() == Ok("1")) {
        return next.run(request).await;
    }
    REQUEST_TIMING
        .scope(Cell::default(), async {
            let mut response = next.run(request).await;
            let timing = REQUEST_TIMING.with(Cell::get);
            let value = format!(
                "database-wait;dur={:.3}, worker-wait;dur={:.3}, worker-commands;desc=\"{}\"",
                timing.database_wait_ms, timing.worker_wait_ms, timing.worker_commands
            );
            response
                .headers_mut()
                .insert("server-timing", HeaderValue::from_str(&value).unwrap());
            response
        })
        .await
}

pub(crate) async fn database<T>(wait: impl Future<Output = T>) -> T {
    let start = REQUEST_TIMING.try_with(|_| Instant::now()).ok();
    let result = wait.await;
    if let Some(start) = start {
        update(|timing| timing.database_wait_ms += elapsed(start));
    }
    result
}

pub(crate) async fn worker<T>(wait: impl Future<Output = T>) -> T {
    let start = REQUEST_TIMING.try_with(|_| Instant::now()).ok();
    let result = wait.await;
    if let Some(start) = start {
        update(|timing| {
            timing.worker_wait_ms += elapsed(start);
            timing.worker_commands += 1;
        });
    }
    result
}

fn elapsed(start: Instant) -> f64 {
    start.elapsed().as_secs_f64() * 1_000.0
}

fn update(update: impl FnOnce(&mut Timing)) {
    REQUEST_TIMING.with(|state| {
        let mut timing = state.get();
        update(&mut timing);
        state.set(timing);
    });
}
