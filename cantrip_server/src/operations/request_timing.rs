//! Opt-in request measurements for local performance fixtures.
use axum::{extract::Request, http::HeaderValue, middleware::Next, response::Response};
use std::{
    sync::{Arc, Mutex, OnceLock},
    time::Instant,
};

#[derive(Clone, Copy, Default)]
struct Timing {
    database_wait_ms: f64,
    worker_wait_ms: f64,
    worker_commands: u32,
}

tokio::task_local! {
    static REQUEST_TIMING: Arc<Mutex<Timing>>;
}

pub(crate) async fn run(next: Next, request: Request) -> Response {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if !ENABLED.get_or_init(|| std::env::var("CANTRIP_REQUEST_TIMINGS").as_deref() == Ok("1")) {
        return next.run(request).await;
    }
    REQUEST_TIMING
        .scope(Arc::default(), async {
            let mut response = next.run(request).await;
            let timing = REQUEST_TIMING.with(|timing| *timing.lock().unwrap());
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
    measure(wait, |timing, elapsed| timing.database_wait_ms += elapsed).await
}

pub(crate) async fn worker<T>(wait: impl Future<Output = T>) -> T {
    measure(wait, |timing, elapsed| {
        timing.worker_wait_ms += elapsed;
        timing.worker_commands += 1;
    })
    .await
}

async fn measure<T>(wait: impl Future<Output = T>, record: impl FnOnce(&mut Timing, f64)) -> T {
    let timing = REQUEST_TIMING
        .try_with(Arc::clone)
        .ok()
        .map(|timing| (timing, Instant::now()));
    let result = wait.await;
    // Shared, owned futures can resume outside the request that first polled
    // them. Attribute the wait to that request without reading another task.
    if let Some((timing, start)) = timing {
        record(
            &mut timing.lock().unwrap(),
            start.elapsed().as_secs_f64() * 1_000.0,
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::task::Poll;

    #[tokio::test]
    async fn a_worker_wait_can_finish_outside_its_original_request_scope() {
        let timing = Arc::new(Mutex::new(Timing::default()));
        let (complete, response) = tokio::sync::oneshot::channel();
        let mut wait = Box::pin(worker(response));
        REQUEST_TIMING
            .scope(timing.clone(), async {
                assert_eq!(futures::poll!(&mut wait), Poll::Pending);
            })
            .await;
        complete.send(17).unwrap();
        assert_eq!(wait.await.unwrap(), 17);
        assert_eq!(timing.lock().unwrap().worker_commands, 1);
    }
}
