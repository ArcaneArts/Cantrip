use super::request::ToolAliases;
use cantrip_inference_api::{Error, MAX_RESPONSE_BYTES};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::SystemTime};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Part {
    Text,
    Refusal,
}

impl Part {
    fn field(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Refusal => "refusal",
        }
    }

    fn event(self) -> &'static str {
        match self {
            Self::Text => "output_text",
            Self::Refusal => "refusal",
        }
    }

    fn content(self, value: &str) -> Value {
        match self {
            Self::Text => json!({"type":"output_text","text":value,"annotations":[]}),
            Self::Refusal => json!({"type":"refusal","refusal":value}),
        }
    }
}

#[derive(Default)]
struct Tool {
    id: String,
    name: String,
    arguments: String,
}

pub(in crate::inference_api) struct Output {
    id: String,
    created: u64,
    model: String,
    aliases: ToolAliases,
    parts: Vec<(Part, String)>,
    tools: BTreeMap<u64, Tool>,
    usage: Value,
    finish: Option<String>,
    bytes: usize,
    sequence: u64,
}

impl Output {
    pub(in crate::inference_api) fn new(model: &str, aliases: ToolAliases) -> Self {
        let id = uuid::Uuid::new_v4().simple().to_string();
        Self {
            id: format!("resp_{id}"),
            created: SystemTime::UNIX_EPOCH
                .elapsed()
                .map_or(0, |time| time.as_secs()),
            model: model.to_owned(),
            aliases,
            parts: Vec::new(),
            tools: BTreeMap::new(),
            usage: Value::Null,
            finish: None,
            bytes: 0,
            sequence: 0,
        }
    }

    fn response(&self, status: &str, output: Vec<Value>) -> Value {
        json!({
            "id":self.id,"object":"response","created_at":self.created,"status":status,
            "model":self.model,"output":output,"usage":self.usage,"error":null,
            "incomplete_details": if status == "incomplete" {
                json!({"reason":if self.finish.as_deref() == Some("length") {"max_output_tokens"} else {"content_filter"}})
            } else { Value::Null },
            "parallel_tool_calls": false,"tools":[],"tool_choice":"auto",
        })
    }

    fn frame(&mut self, kind: &str, mut payload: Value) -> Value {
        payload["type"] = json!(kind);
        payload["sequence_number"] = json!(self.sequence);
        self.sequence += 1;
        payload
    }

    pub(in crate::inference_api) fn started(&mut self) -> Value {
        self.frame(
            "response.created",
            json!({"response":self.response("in_progress", Vec::new())}),
        )
    }

    fn add_bytes(&mut self, length: usize) -> Result<(), Error> {
        self.bytes = self.bytes.saturating_add(length);
        if self.bytes > MAX_RESPONSE_BYTES {
            return Err(Error::upstream());
        }
        Ok(())
    }

    pub(in crate::inference_api) fn read(
        &mut self,
        data: &Value,
        stream: bool,
    ) -> Result<Vec<Value>, Error> {
        if !data["error"].is_null() {
            return Err(Error::upstream());
        }
        if data["usage"].is_object() {
            self.usage = usage(&data["usage"]);
        }
        let choices = data["choices"].as_array().ok_or_else(Error::upstream)?;
        if choices.is_empty() && stream {
            return Ok(Vec::new());
        }
        if choices.len() != 1 {
            return Err(Error::upstream());
        }
        let choice = &choices[0];
        let delta = &choice[if stream { "delta" } else { "message" }];
        let mut events = Vec::new();
        for (field, part) in [("content", Part::Text), ("refusal", Part::Refusal)] {
            if let Some(value) = delta[field].as_str().filter(|value| !value.is_empty()) {
                self.add_bytes(value.len())?;
                let id = self.message_id();
                let index = self.parts.iter().position(|(kind, _)| *kind == part);
                let index = index.unwrap_or_else(|| {
                    let index = self.parts.len();
                    if index == 0 {
                        events.push(self.frame("response.output_item.added", json!({
                            "output_index":0,"item":{"id":id,"type":"message","role":"assistant","status":"in_progress","content":[]}
                        })));
                    }
                    events.push(self.frame("response.content_part.added", json!({
                        "output_index":0,"content_index":index,"item_id":id,"part":part.content("")
                    })));
                    self.parts.push((part, String::new()));
                    index
                });
                self.parts[index].1.push_str(value);
                let mut event = json!({"output_index":0,"content_index":index,"item_id":id});
                event["delta"] = json!(value);
                events.push(self.frame(&format!("response.{}.delta", part.event()), event));
            } else if !delta[field].is_null() && !delta[field].is_string() {
                return Err(Error::upstream());
            }
        }
        if let Some(calls) = delta["tool_calls"].as_array() {
            for (index, call) in calls.iter().enumerate() {
                let index = if stream {
                    call["index"].as_u64().ok_or_else(Error::upstream)?
                } else {
                    index as u64
                };
                let id = call["id"].as_str().unwrap_or_default();
                let name = call["function"]["name"].as_str().unwrap_or_default();
                let args = call["function"]["arguments"].as_str().unwrap_or_default();
                self.add_bytes(id.len() + name.len() + args.len())?;
                if self.tools.len() >= 128 && !self.tools.contains_key(&index) {
                    return Err(Error::upstream());
                }
                let tool = self.tools.entry(index).or_default();
                if !id.is_empty() {
                    if !tool.id.is_empty() && tool.id != id {
                        return Err(Error::upstream());
                    }
                    tool.id = id.to_owned();
                }
                tool.name.push_str(name);
                tool.arguments.push_str(args);
            }
        }
        if let Some(finish) = choice["finish_reason"].as_str() {
            self.finish = Some(finish.to_owned());
        }
        Ok(events)
    }

    fn message_id(&self) -> String {
        format!("msg_{}", &self.id[5..])
    }

    pub(in crate::inference_api) fn complete(mut self) -> Result<(Value, Vec<Value>), Error> {
        let status = match self.finish.as_deref() {
            Some("stop" | "tool_calls") => "completed",
            Some("length" | "content_filter") => "incomplete",
            _ => return Err(Error::upstream()),
        };
        let mut output = Vec::new();
        let mut events = Vec::new();
        if !self.parts.is_empty() {
            let id = self.message_id();
            let mut content = Vec::new();
            for (index, (part, value)) in std::mem::take(&mut self.parts).iter().enumerate() {
                let final_part = part.content(value);
                let mut done = json!({"output_index":0,"content_index":index,"item_id":id});
                done[part.field()] = json!(value);
                events.push(self.frame(&format!("response.{}.done", part.event()), done));
                events.push(self.frame(
                    "response.content_part.done",
                    json!({
                        "output_index":0,"content_index":index,"item_id":id,"part":final_part
                    }),
                ));
                content.push(final_part);
            }
            let item = json!({"id":id,"type":"message","role":"assistant","status":status,"content":content});
            events.push(self.frame(
                "response.output_item.done",
                json!({"output_index":0,"item":item}),
            ));
            output.push(item);
        }
        for (index, tool) in std::mem::take(&mut self.tools) {
            if tool.id.is_empty() || tool.name.is_empty() {
                return Err(Error::upstream());
            }
            if status != "completed" {
                continue;
            }
            let id = format!("fc_{}_{index}", &self.id[5..]);
            let output_index = output.len();
            let mut item = json!({"id":id,"type":"function_call","status":"in_progress",
                "call_id":tool.id,"name":tool.name,"arguments":""});
            if let Some((namespace, name)) = self.aliases.get(&tool.name) {
                item["namespace"] = json!(namespace);
                item["name"] = json!(name);
            }
            events.push(self.frame(
                "response.output_item.added",
                json!({"output_index":output_index,"item":item}),
            ));
            events.push(self.frame(
                "response.function_call_arguments.delta",
                json!({
                    "output_index":output_index,"item_id":id,"delta":tool.arguments
                }),
            ));
            events.push(self.frame("response.function_call_arguments.done", json!({
                "output_index":output_index,"item_id":id,"name":item["name"],"arguments":tool.arguments
            })));
            item["status"] = json!("completed");
            item["arguments"] = json!(tool.arguments);
            events.push(self.frame(
                "response.output_item.done",
                json!({"output_index":output_index,"item":item}),
            ));
            output.push(item);
        }
        let response = self.response(status, output);
        let complete = self.frame(&format!("response.{status}"), json!({"response":response}));
        events.push(complete);
        Ok((response, events))
    }
}

fn usage(chat: &Value) -> Value {
    let count = |value: &Value| value.as_u64().unwrap_or(0);
    let input = count(&chat["prompt_tokens"]);
    let output = count(&chat["completion_tokens"]);
    json!({
        "input_tokens": input,
        "input_tokens_details": {"cached_tokens":count(&chat["prompt_tokens_details"]["cached_tokens"])},
        "output_tokens": output,
        "output_tokens_details": {"reasoning_tokens":count(&chat["completion_tokens_details"]["reasoning_tokens"])},
        "total_tokens": chat["total_tokens"].as_u64().unwrap_or_else(|| input.saturating_add(output)),
    })
}
