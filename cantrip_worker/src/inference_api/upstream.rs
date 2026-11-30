use axum::http::StatusCode;
use bytes::Bytes;
use cantrip_inference_api::{
    Error, HOP_HEADER, InferenceRequest, MAX_RESPONSE_BYTES, Operation, Receipt,
};
use serde_json::{Value, json};
use std::{
    io,
    sync::{Arc, Mutex},
};
use tokio::sync::{mpsc, oneshot};
use url::Url;

pub(super) enum Head {
    Json(Bytes),
    Stream,
}

pub(super) struct Call {
    request: reqwest::RequestBuilder,
    operation: Operation,
    model: String,
    stream: bool,
    show_usage: bool,
}

impl Call {
    pub(super) fn new(
        client: &reqwest::Client,
        route: &Value,
        mut input: InferenceRequest,
        mut base: Url,
        native: &str,
        family: &str,
        key: Option<&str>,
    ) -> Result<Self, Error> {
        let mut path = base.path_segments_mut().map_err(|_| Error::unavailable())?;
        path.pop_if_empty()
            .extend(input.operation.path().split('/'));
        drop(path);

        let body = input
            .body
            .as_object_mut()
            .ok_or_else(|| Error::invalid("Send a JSON object."))?;
        if let Some(defaults) = route["options"]["parameters"].as_object() {
            for (name, value) in defaults {
                // Model, conversation, tools and streaming belong to the request.
                if matches!(
                    name.as_str(),
                    "temperature" | "top_p" | "reasoning_effort" | "reasoning"
                ) {
                    body.entry(name.clone()).or_insert_with(|| value.clone());
                }
            }
        }
        body.insert("model".into(), json!(native));
        let show_usage = body
            .get("stream_options")
            .and_then(|options| options["include_usage"].as_bool())
            .unwrap_or(false);
        if family == "openai" && input.operation == Operation::ChatCompletions && input.stream {
            body.insert("stream_options".into(), json!({"include_usage":true}));
        }
        if input.operation == Operation::Responses && matches!(family, "openai" | "xai") {
            body.insert("store".into(), json!(false));
        }

        let mut request = client
            .post(base)
            .header("content-type", "application/json")
            .header(
                "accept",
                if input.stream {
                    "text/event-stream"
                } else {
                    "application/json"
                },
            )
            .header(HOP_HEADER, "1")
            .body(input.body.to_string());
        if let Some(key) = key.filter(|key| !key.is_empty()) {
            request = request.bearer_auth(key);
        }
        Ok(Self {
            request,
            operation: input.operation,
            model: input.model,
            stream: input.stream,
            show_usage,
        })
    }

    pub(super) async fn relay(
        self,
        started: oneshot::Sender<Result<Head, Error>>,
        items: mpsc::Sender<io::Result<Bytes>>,
        receipt: Arc<Mutex<Receipt>>,
    ) -> io::Result<()> {
        let upstream = async {
            let response = self.request.send().await.map_err(|_| Error::upstream())?;
            receipt.lock().unwrap().health = super::health::observe(&response);
            if !response.status().is_success() {
                return Err(upstream_error(response.status()));
            }
            if self.stream
                && !response
                    .headers()
                    .get("content-type")
                    .and_then(|content| content.to_str().ok())
                    .is_some_and(|content| content.split(';').next() == Some("text/event-stream"))
            {
                return Err(Error::upstream());
            }
            Ok(response)
        }
        .await;
        let response = match upstream {
            Ok(response) => response,
            Err(error) => {
                let _ = started.send(Err(error));
                return Ok(());
            }
        };

        if !self.stream {
            let result = read_json(response, MAX_RESPONSE_BYTES)
                .await
                .and_then(|mut body| {
                    let expected = match self.operation {
                        Operation::ChatCompletions => "choices",
                        Operation::Responses => "output",
                    };
                    if !body["error"].is_null() || !body[expected].is_array() {
                        return Err(Error::upstream());
                    }
                    settle(&receipt, &body);
                    rewrite_model(&mut body, &self.model);
                    Ok(Head::Json(Bytes::from(body.to_string())))
                });
            let _ = started.send(result);
            return Ok(());
        }

        if started.send(Ok(Head::Stream)).is_err() {
            return Ok(());
        }
        if let Err(error) = stream(
            response,
            &items,
            &self.model,
            self.operation,
            &receipt,
            self.show_usage,
        )
        .await
        {
            let event = match self.operation {
                Operation::ChatCompletions => error.body(),
                Operation::Responses => json!({
                    "type":"error","code":error.code,"message":error.message,"param":null
                }),
            };
            let bytes = frame(self.operation, &event, Some("error"));
            let _ = items.send(Ok(bytes)).await;
        }
        Ok(())
    }
}

pub(super) async fn read_json(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Value, Error> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::upstream())? {
        if body.len() + chunk.len() > limit {
            return Err(Error::upstream());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| Error::upstream())
}

fn upstream_error(status: StatusCode) -> Error {
    match status {
        StatusCode::TOO_MANY_REQUESTS => Error::new(
            status,
            "upstream_rate_limited",
            "The model endpoint is rate limited. Try again later.",
        ),
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => Error::new(
            StatusCode::BAD_REQUEST,
            "upstream_rejected_request",
            "The model endpoint rejected the request. Check the model's supported parameters.",
        ),
        StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED | StatusCode::NOT_IMPLEMENTED => {
            Error::new(
                StatusCode::BAD_REQUEST,
                "unsupported_inference_operation",
                "The model endpoint does not support this operation.",
            )
        }
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Error::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "provider_authentication_failed",
            "The model endpoint rejected its configured credentials.",
        ),
        _ => Error::upstream(),
    }
}

fn rewrite_model(body: &mut Value, model: &str) {
    for field in ["model", "model_id"] {
        if body.get(field).is_some() {
            body[field] = json!(model);
        }
        if body["response"].get(field).is_some() {
            body["response"][field] = json!(model);
        }
    }
}

fn settle(receipt: &Mutex<Receipt>, body: &Value) {
    let mut receipt = receipt.lock().unwrap();
    record_usage(&mut receipt, body);
    receipt.completed = true;
}

fn record_usage(receipt: &mut Receipt, body: &Value) {
    if let Some(usage) = [&body["usage"], &body["response"]["usage"]]
        .into_iter()
        .find(|usage| usage.is_object())
    {
        receipt.usage = Some(usage.clone());
    }
}

fn frame(operation: Operation, value: &Value, event: Option<&str>) -> Bytes {
    let event = if operation == Operation::Responses {
        event.or_else(|| value["type"].as_str()).filter(|name| {
            name.bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_'))
        })
    } else {
        None
    };
    Bytes::from(match event {
        Some(event) => format!("event: {event}\ndata: {value}\n\n"),
        None => format!("data: {value}\n\n"),
    })
}

async fn stream(
    response: reqwest::Response,
    items: &mpsc::Sender<io::Result<Bytes>>,
    model: &str,
    operation: Operation,
    receipt: &Mutex<Receipt>,
    show_usage: bool,
) -> Result<(), Error> {
    let mut events = Events {
        response,
        buffer: Vec::new(),
        data: Vec::new(),
    };
    let mut terminal = false;
    while let Some(payload) = events.next().await? {
        if payload == b"[DONE]" {
            if operation == Operation::ChatCompletions {
                receipt.lock().unwrap().completed = true;
                let _ = items
                    .send(Ok(Bytes::from_static(b"data: [DONE]\n\n")))
                    .await;
                return Ok(());
            }
            break;
        }
        let mut body: Value = serde_json::from_slice(&payload).map_err(|_| Error::upstream())?;
        let kind = body["type"].as_str();
        record_usage(&mut receipt.lock().unwrap(), &body);
        if body.get("error").is_some_and(|error| !error.is_null())
            || matches!(kind, Some("error" | "response.failed"))
        {
            return Err(Error::upstream());
        }
        terminal |= matches!(kind, Some("response.completed" | "response.incomplete"))
            || body["choices"].as_array().is_some_and(|choices| {
                choices
                    .iter()
                    .any(|choice| !choice["finish_reason"].is_null())
            });
        rewrite_model(&mut body, model);
        if operation == Operation::ChatCompletions
            && !show_usage
            && body["choices"].as_array().is_some_and(Vec::is_empty)
            && body["usage"].is_object()
        {
            continue;
        }
        if items.send(Ok(frame(operation, &body, None))).await.is_err() {
            return Ok(());
        }
    }
    if terminal {
        receipt.lock().unwrap().completed = true;
        if operation == Operation::ChatCompletions {
            let _ = items
                .send(Ok(Bytes::from_static(b"data: [DONE]\n\n")))
                .await;
        }
        Ok(())
    } else {
        Err(Error::upstream())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metadata::{Abort, Guard};
    use axum::{Json, Router, body::Body, http::HeaderMap, response::IntoResponse, routing::post};
    use std::{convert::Infallible, time::Duration};
    use tokio::{net::TcpListener, time::timeout};

    async fn exchange(
        route: &'static str,
        handler: Router,
        operation: Operation,
        input: Value,
    ) -> (Call, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        assert_eq!(route, operation.path());
        let base = Url::parse(&format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
        let task = tokio::spawn(async move { axum::serve(listener, handler).await.unwrap() });
        let request = InferenceRequest::parse(operation, input).unwrap();
        let call = Call::new(
            &reqwest::Client::new(),
            &Value::Null,
            request,
            base,
            "sol",
            "openai",
            Some("fixture-key"),
        )
        .unwrap();
        (call, task)
    }

    #[tokio::test]
    async fn chat_completion_preserves_follow_up_tools_and_rewrites_native_model_id() {
        let handler = Router::new().route("/v1/chat/completions", post(
            |headers: HeaderMap, Json(input): Json<Value>| async move {
                assert_eq!(headers["authorization"], "Bearer fixture-key");
                assert_eq!(input["model"], "sol");
                assert_eq!(input["messages"][0]["tool_calls"][0]["id"], "call_1");
                assert_eq!(input["messages"][1]["tool_call_id"], "call_1");
                Json(json!({
                    "id":"chatcmpl_1","object":"chat.completion","model":"sol",
                    "choices":[{"index":0,"message":{"role":"assistant","content":"ready"},"finish_reason":"stop"}],
                    "usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}
                }))
            }
        ));
        let (call, provider) = exchange("chat/completions", handler, Operation::ChatCompletions, json!({
            "model":"openai:sol","messages":[
                {"role":"assistant","tool_calls":[{"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{}"}}]},
                {"role":"tool","tool_call_id":"call_1","content":"ready"}
            ]
        })).await;
        let (send, result) = oneshot::channel();
        let (items, _) = mpsc::channel(1);
        call.relay(send, items, Arc::new(Mutex::new(Receipt::default())))
            .await
            .unwrap();
        let Head::Json(body) = result.await.unwrap().unwrap() else {
            panic!("Expected JSON reply");
        };
        let result: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(result["model"], "openai:sol");
        assert_eq!(result["usage"]["total_tokens"], 14);
        provider.abort();
    }

    #[tokio::test]
    async fn responses_relay_streams_fragmented_events_and_closes_upstream_on_cancel() {
        let (closed, upstream_closed) = oneshot::channel::<()>();
        let closed = std::sync::Arc::new(std::sync::Mutex::new(Some(closed)));
        let handler = Router::new().route("/v1/responses", post(
            move |Json(input): Json<Value>| {
                let closed = closed.lock().unwrap().take().unwrap();
                async move {
                    assert_eq!(input["input"][1]["call_id"], "call_1");
                    assert_eq!(input["store"], false);
                    let fragments = futures::stream::iter([
                        Ok::<_, Infallible>(Bytes::from_static(b"event: response.cre")),
                        Ok(Bytes::from_static(b"ated\r\ndata: {\"type\":\"response.created\",\"response\":{\"model\":\"sol\"}}\r\n\r\n")),
                        Ok(Bytes::from_static(b"data: {\"type\":\"response.output_text.delta\",\"delta\":\"ready\"}\n\n")),
                    ]);
                    use futures::StreamExt;
                    let waits_for_client = futures::stream::once(async move {
                        let _guard = closed;
                        std::future::pending::<Result<Bytes, Infallible>>().await
                    });
                    ([("content-type", "text/event-stream")], Body::from_stream(fragments.chain(waits_for_client))).into_response()
                }
            }
        ));
        let (call, provider) = exchange(
            "responses",
            handler,
            Operation::Responses,
            json!({
                "model":"openai:sol","stream":true,"input":[
                    {"type":"function_call","call_id":"call_1","name":"lookup","arguments":"{}"},
                    {"type":"function_call_output","call_id":"call_1","output":"ready"}
                ]
            }),
        )
        .await;
        let (cancel, signal) = Abort::new();
        let (send, result) = oneshot::channel();
        let (items, mut stream) = mpsc::channel(2);
        let relay = tokio::spawn(async move {
            Guard::request(Some(signal))
                .run(async {
                    Ok(call
                        .relay(send, items, Arc::new(Mutex::new(Receipt::default())))
                        .await?)
                })
                .await
        });
        let test_time = Duration::from_secs(5);
        assert!(matches!(
            timeout(test_time, result).await.unwrap().unwrap().unwrap(),
            Head::Stream
        ));
        let created = timeout(test_time, stream.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(String::from_utf8_lossy(&created).contains("\"model\":\"openai:sol\""));
        let delta = timeout(test_time, stream.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(String::from_utf8_lossy(&delta).contains("event: response.output_text.delta"));
        cancel.abort(anyhow::anyhow!("Test client disconnected"));
        assert!(timeout(test_time, relay).await.unwrap().unwrap().is_err());
        assert!(timeout(test_time, upstream_closed).await.unwrap().is_err());
        provider.abort();
    }
}

struct Events {
    response: reqwest::Response,
    buffer: Vec<u8>,
    data: Vec<u8>,
}

impl Events {
    async fn next(&mut self) -> Result<Option<Vec<u8>>, Error> {
        loop {
            if let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let line = &self.buffer[..end];
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if line.is_empty() && !self.data.is_empty() {
                    self.buffer.drain(..=end);
                    return Ok(Some(std::mem::take(&mut self.data)));
                }
                if let Some(value) = line.strip_prefix(b"data:") {
                    if !self.data.is_empty() {
                        self.data.push(b'\n');
                    }
                    self.data
                        .extend_from_slice(value.strip_prefix(b" ").unwrap_or(value));
                    if self.data.len() > MAX_RESPONSE_BYTES {
                        return Err(Error::upstream());
                    }
                }
                self.buffer.drain(..=end);
                continue;
            }
            let Some(chunk) = self.response.chunk().await.map_err(|_| Error::upstream())? else {
                return Ok(None);
            };
            if self.buffer.len() + chunk.len() > MAX_RESPONSE_BYTES {
                return Err(Error::upstream());
            }
            self.buffer.extend_from_slice(&chunk);
        }
    }
}
