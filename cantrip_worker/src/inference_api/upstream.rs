use super::responses_bridge;
use axum::http::StatusCode;
use bytes::Bytes;
use cantrip_inference_api::{
    Error, HOP_HEADER, InferenceRequest, MAX_RESPONSE_BYTES, Operation, Receipt,
    chat_completions_contract, rewrite_model_id,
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
    fallback: Option<Result<(reqwest::RequestBuilder, responses_bridge::ToolAliases), Error>>,
    operation: Operation,
    model: String,
    stream: bool,
    collect_stream: bool,
    show_usage: bool,
}

impl Call {
    pub(super) fn chatgpt(mut self, token: &str, account: &str) -> Result<Self, Error> {
        let mut workspace =
            reqwest::header::HeaderValue::from_str(account).map_err(|_| Error::unavailable())?;
        workspace.set_sensitive(true);
        self.request = self
            .request
            .bearer_auth(token)
            .header("ChatGPT-Account-ID", workspace);
        Ok(self)
    }

    pub(super) fn new(
        client: &reqwest::Client,
        route: &Value,
        mut input: InferenceRequest,
        base: Url,
        native: &str,
        family: &str,
        key: Option<&str>,
    ) -> Result<Self, Error> {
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
        // The subscription backend serves Responses over SSE. Adapt JSON clients
        // by collecting the terminal response instead of changing their contract.
        let collect_stream = family == "chatgpt" && !input.stream;
        if family == "chatgpt" {
            body.insert("stream".into(), json!(true));
            if let Some(text) = body.get("input").and_then(Value::as_str) {
                let items = json!([{"type":"message","role":"user","content":[
                    {"type":"input_text","text":text}
                ]}]);
                body.insert("input".into(), items);
            }
        }
        let show_usage = body
            .get("stream_options")
            .and_then(|options| options["include_usage"].as_bool())
            .unwrap_or(false);
        if family == "openai" && input.operation == Operation::ChatCompletions && input.stream {
            body.insert("stream_options".into(), json!({"include_usage":true}));
        }
        if input.operation == Operation::Responses && matches!(family, "openai" | "xai" | "chatgpt")
        {
            body.insert("store".into(), json!(false));
        }

        let request = request(
            client,
            base.clone(),
            input.operation,
            &input.body,
            input.stream || collect_stream,
            key,
        )?;
        let fallback = (input.operation == Operation::Responses
            && chat_completions_contract(family))
        .then(|| {
            let mut chat = responses_bridge::translate(&input.body)?;
            if family == "openai" && input.stream {
                chat.body["stream_options"] = json!({"include_usage":true});
            }
            let request = self::request(
                client,
                base,
                Operation::ChatCompletions,
                &chat.body,
                input.stream,
                key,
            )?;
            Ok((request, chat.aliases))
        });
        Ok(Self {
            request,
            fallback,
            operation: input.operation,
            model: input.model,
            stream: input.stream,
            collect_stream,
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
            let mut response = self.request.send().await.map_err(|_| Error::upstream())?;
            let native_status = response.status();
            let translated = self.fallback.is_some()
                && matches!(
                    native_status,
                    StatusCode::NOT_FOUND
                        | StatusCode::METHOD_NOT_ALLOWED
                        | StatusCode::NOT_IMPLEMENTED
                );
            let aliases = if translated && let Some(fallback) = self.fallback {
                let (fallback, aliases) = fallback?;
                drop(response);
                response = fallback.send().await.map_err(|_| Error::upstream())?;
                Some(aliases)
            } else {
                None
            };
            receipt.lock().unwrap().health = super::health::observe(&response);
            if !response.status().is_success() {
                return Err(upstream_error(response.status()));
            }
            if (self.stream || self.collect_stream)
                && !response
                    .headers()
                    .get("content-type")
                    .and_then(|content| content.to_str().ok())
                    .is_some_and(|content| content.split(';').next() == Some("text/event-stream"))
            {
                return Err(Error::upstream());
            }
            Ok((response, aliases))
        }
        .await;
        let (response, aliases) = match upstream {
            Ok(response) => response,
            Err(error) => {
                let _ = started.send(Err(error));
                return Ok(());
            }
        };

        if self.collect_stream {
            let result = collect_response(response).await.map(|mut body| {
                settle(&receipt, &body);
                rewrite_model_id(&mut body, &self.model);
                Head::Json(Bytes::from(body.to_string()))
            });
            let _ = started.send(result);
            return Ok(());
        }
        if !self.stream {
            let result = read_json(response, MAX_RESPONSE_BYTES)
                .await
                .and_then(|mut body| {
                    if let Some(aliases) = aliases {
                        let mut output = responses_bridge::Output::new(&self.model, aliases);
                        output.read(&body, false)?;
                        let (translated, _) = output.complete()?;
                        settle(&receipt, &body);
                        return Ok(Head::Json(Bytes::from(translated.to_string())));
                    }
                    let expected = match self.operation {
                        Operation::ChatCompletions => "choices",
                        Operation::Responses => "output",
                    };
                    if !body["error"].is_null() || !body[expected].is_array() {
                        return Err(Error::upstream());
                    }
                    settle(&receipt, &body);
                    rewrite_model_id(&mut body, &self.model);
                    Ok(Head::Json(Bytes::from(body.to_string())))
                });
            let _ = started.send(result);
            return Ok(());
        }

        if started.send(Ok(Head::Stream)).is_err() {
            return Ok(());
        }
        let result = if let Some(aliases) = aliases {
            bridge_stream(response, &items, &self.model, &receipt, aliases).await
        } else {
            stream(
                response,
                &items,
                &self.model,
                self.operation,
                &receipt,
                self.show_usage,
            )
            .await
        };
        if let Err(error) = result {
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

async fn collect_response(response: reqwest::Response) -> Result<Value, Error> {
    let mut events = Events {
        response,
        buffer: Vec::new(),
        data: Vec::new(),
    };
    let mut items = Vec::new();
    let mut item_bytes = 0_usize;
    while let Some(data) = events.next().await? {
        let mut event: Value = serde_json::from_slice(&data).map_err(|_| Error::upstream())?;
        match event["type"].as_str() {
            Some("response.output_item.done") if event["item"].is_object() => {
                item_bytes = item_bytes.saturating_add(data.len());
                if item_bytes > MAX_RESPONSE_BYTES {
                    return Err(Error::upstream());
                }
                items.push(event["item"].take());
            }
            Some("response.completed" | "response.incomplete") if event["response"].is_object() => {
                let mut response = event["response"].take();
                if response["output"].as_array().is_none_or(Vec::is_empty) {
                    response["output"] = json!(items);
                }
                return Ok(response);
            }
            Some("response.failed" | "error") => return Err(Error::upstream()),
            _ => {}
        }
    }
    Err(Error::upstream())
}

fn request(
    client: &reqwest::Client,
    mut base: Url,
    operation: Operation,
    body: &Value,
    stream: bool,
    key: Option<&str>,
) -> Result<reqwest::RequestBuilder, Error> {
    base.path_segments_mut()
        .map_err(|_| Error::unavailable())?
        .pop_if_empty()
        .extend(operation.path().split('/'));
    let request = client
        .post(base)
        .header("content-type", "application/json")
        .header(
            "accept",
            if stream {
                "text/event-stream"
            } else {
                "application/json"
            },
        )
        .header(HOP_HEADER, "1")
        .body(body.to_string());
    Ok(match key.filter(|key| !key.is_empty()) {
        Some(key) => request.bearer_auth(key),
        None => request,
    })
}

async fn bridge_stream(
    response: reqwest::Response,
    items: &mpsc::Sender<io::Result<Bytes>>,
    model: &str,
    receipt: &Mutex<Receipt>,
    aliases: responses_bridge::ToolAliases,
) -> Result<(), Error> {
    let mut events = Events {
        response,
        buffer: Vec::new(),
        data: Vec::new(),
    };
    let mut output = responses_bridge::Output::new(model, aliases);
    if items
        .send(Ok(frame(Operation::Responses, &output.started(), None)))
        .await
        .is_err()
    {
        return Ok(());
    }
    while let Some(payload) = events.next().await? {
        if payload == b"[DONE]" {
            break;
        }
        let chunk: Value = serde_json::from_slice(&payload).map_err(|_| Error::upstream())?;
        record_usage(&mut receipt.lock().unwrap(), &chunk);
        for event in output.read(&chunk, true)? {
            if items
                .send(Ok(frame(Operation::Responses, &event, None)))
                .await
                .is_err()
            {
                return Ok(());
            }
        }
    }
    let (_, final_events) = output.complete()?;
    receipt.lock().unwrap().completed = true;
    for event in final_events {
        if items
            .send(Ok(frame(Operation::Responses, &event, None)))
            .await
            .is_err()
        {
            break;
        }
    }
    Ok(())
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
        rewrite_model_id(&mut body, model);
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
    async fn chatgpt_responses_preserve_native_compaction_and_account_scope() {
        let handler = Router::new().route(
            "/v1/responses",
            post(|headers: HeaderMap, Json(input): Json<Value>| async move {
                assert_eq!(headers["authorization"], "Bearer subscription-fixture");
                assert_eq!(headers["chatgpt-account-id"], "workspace-fixture");
                assert_eq!(input["model"], "sol");
                assert_eq!(input["store"], false);
                assert_eq!(input["stream"], true);
                assert_eq!(input["input"][0]["encrypted_content"], "reasoning-fixture");
                assert_eq!(input["input"][1]["type"], "compaction_trigger");
                let events = [
                    json!({"type":"response.output_item.done","item":{
                        "type":"compaction","encrypted_content":"compaction-fixture"
                    }}),
                    json!({"type":"response.completed","response":{
                        "model":"sol","usage":{"input_tokens":3,"output_tokens":2}
                    }}),
                ];
                let data = events
                    .iter()
                    .map(|event| format!("data: {event}\n\n"))
                    .collect::<String>();
                ([("content-type", "text/event-stream")], data)
            }),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = Url::parse(&format!("http://{}/v1", listener.local_addr().unwrap())).unwrap();
        let provider = tokio::spawn(async move { axum::serve(listener, handler).await.unwrap() });
        let mut request = InferenceRequest::parse(
            Operation::Responses,
            json!({
                "model":"chatgpt:sol","stream":true,"input":[
                    {"type":"reasoning","encrypted_content":"reasoning-fixture","summary":[]},
                    {"type":"compaction_trigger"}
                ]
            }),
        )
        .unwrap();
        let call = Call::new(
            &reqwest::Client::new(),
            &Value::Null,
            InferenceRequest::parse(Operation::Responses, request.body.clone()).unwrap(),
            base.clone(),
            "sol",
            "chatgpt",
            None,
        )
        .unwrap()
        .chatgpt("subscription-fixture", "workspace-fixture")
        .unwrap();
        let (send, head) = oneshot::channel();
        let (items, mut output) = mpsc::channel(8);
        let usage = Arc::new(Mutex::new(Receipt::default()));
        call.relay(send, items, usage.clone()).await.unwrap();
        assert!(matches!(head.await.unwrap().unwrap(), Head::Stream));
        let compaction = output.recv().await.unwrap().unwrap();
        assert!(
            String::from_utf8_lossy(&compaction)
                .contains("\"encrypted_content\":\"compaction-fixture\"")
        );
        let finished = output.recv().await.unwrap().unwrap();
        assert!(String::from_utf8_lossy(&finished).contains("\"model\":\"chatgpt:sol\""));
        assert_eq!(
            usage.lock().unwrap().usage.as_ref().unwrap()["input_tokens"],
            3
        );
        request.body["stream"] = json!(false);
        let request = InferenceRequest::parse(Operation::Responses, request.body).unwrap();
        let call = Call::new(
            &reqwest::Client::new(),
            &Value::Null,
            request,
            base,
            "sol",
            "chatgpt",
            None,
        )
        .unwrap()
        .chatgpt("subscription-fixture", "workspace-fixture")
        .unwrap();
        let (send, head) = oneshot::channel();
        let (items, _) = mpsc::channel(8);
        call.relay(send, items, Arc::new(Mutex::new(Receipt::default())))
            .await
            .unwrap();
        let Head::Json(body) = head.await.unwrap().unwrap() else {
            panic!("Expected JSON reply");
        };
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["model"], "chatgpt:sol");
        assert_eq!(body["output"][0]["encrypted_content"], "compaction-fixture");
        provider.abort();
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
    async fn responses_fallback_preserves_streamed_calls_and_follow_up_results() {
        let handler = Router::new().route("/v1/chat/completions", post(
            |headers: HeaderMap, Json(input): Json<Value>| async move {
                assert_eq!(headers["authorization"], "Bearer fixture-key");
                assert_eq!(input["model"], "sol");
                if input["stream"] == true {
                    assert_eq!(input["tools"][0]["function"]["name"], "read");
                    let chunks = [
                        json!({"choices":[{"delta":{"content":"Reading "},"finish_reason":null}]}),
                        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read","arguments":"{\"name\":"}}]},"finish_reason":null}]}),
                        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"file\"}"}}]},"finish_reason":"tool_calls"}]}),
                        json!({"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}),
                    ];
                    let mut body = chunks.iter().map(|chunk| format!("data: {chunk}\n\n")).collect::<String>();
                    body.push_str("data: [DONE]\n\n");
                    return ([("content-type", "text/event-stream")], body).into_response();
                }
                assert_eq!(input["messages"][1]["tool_calls"][0]["id"], "call_1");
                assert_eq!(input["messages"][2]["tool_call_id"], "call_1");
                assert_eq!(input["messages"][2]["content"], "contents");
                Json(json!({"choices":[{"message":{"content":"Done"},"finish_reason":"stop"}]})).into_response()
            }
        ));
        let input = json!({
            "model":"openai:sol", "input":"read the file", "stream":true,
            "tools":[{"type":"function","name":"read","parameters":{"type":"object"}}]
        });
        let (call, provider) =
            exchange("responses", handler.clone(), Operation::Responses, input).await;
        let (send, head) = oneshot::channel();
        let (items, mut events) = mpsc::channel(16);
        let receipt = Arc::new(Mutex::new(Receipt::default()));
        call.relay(send, items, receipt.clone()).await.unwrap();
        assert!(matches!(head.await.unwrap().unwrap(), Head::Stream));
        let mut terminal = Value::Null;
        while let Some(frame) = events.recv().await {
            let frame = frame.unwrap();
            let text = std::str::from_utf8(&frame).unwrap();
            let (_, data) = text.split_once("\ndata: ").unwrap();
            let data: Value = serde_json::from_str(data).unwrap();
            if data["type"] == "response.completed" {
                terminal = data["response"].clone();
            }
        }
        assert!(receipt.lock().unwrap().completed);
        assert_eq!(
            receipt.lock().unwrap().usage.as_ref().unwrap()["total_tokens"],
            15
        );
        assert_eq!(terminal["model"], "openai:sol");
        assert_eq!(terminal["output"][0]["content"][0]["text"], "Reading ");
        let mut tool_call = terminal["output"][1].clone();
        assert_eq!(tool_call["call_id"], "call_1");
        assert_eq!(tool_call["arguments"], r#"{"name":"file"}"#);
        tool_call.as_object_mut().unwrap().remove("status");

        let input = json!({"model":"openai:sol","input":[
            {"role":"user","content":"read the file"},
            tool_call,
            {"type":"function_call_output","call_id":"call_1","output":"contents"}
        ]});
        let (follow_up, second_provider) =
            exchange("responses", handler, Operation::Responses, input).await;
        let (send, head) = oneshot::channel();
        let (items, _) = mpsc::channel(1);
        follow_up
            .relay(send, items, Arc::new(Mutex::new(Receipt::default())))
            .await
            .unwrap();
        let Head::Json(body) = head.await.unwrap().unwrap() else {
            panic!("Expected JSON reply");
        };
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap()["output"][0]["content"][0]["text"],
            "Done"
        );
        provider.abort();
        second_provider.abort();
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
