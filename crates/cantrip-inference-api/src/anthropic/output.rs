use crate::{Error, MAX_RESPONSE_BYTES};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default)]
struct Tool {
    id: String,
    name: String,
    arguments: String,
}

pub(super) struct Output {
    model: String,
    id: String,
    text: String,
    text_started: bool,
    refused: bool,
    tools: BTreeMap<u64, Tool>,
    finish: Option<String>,
    stop_sequence: Option<String>,
    usage: Value,
    bytes: usize,
}

impl Output {
    pub(super) fn new(model: String) -> Self {
        Self {
            model,
            id: String::new(),
            text: String::new(),
            text_started: false,
            refused: false,
            tools: BTreeMap::new(),
            finish: None,
            stop_sequence: None,
            usage: json!({}),
            bytes: 0,
        }
    }

    fn message(&self, content: Vec<Value>, reason: Option<&str>) -> Value {
        json!({
            "type":"message","id":self.id,"model":self.model,"role":"assistant",
            "content":content,"stop_reason":reason,"stop_sequence":self.stop_sequence,
            "usage":self.usage,
        })
    }

    pub(super) fn read(&mut self, data: &Value, stream: bool) -> Result<Vec<Value>, Error> {
        if !data["error"].is_null() {
            return Err(Error::upstream());
        }
        if data["usage"].is_object() {
            self.usage = usage(&data["usage"]);
        }
        let choices = data["choices"].as_array().ok_or_else(Error::upstream)?;
        let mut events = Vec::new();
        if self.id.is_empty() {
            let id = data["id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .ok_or_else(Error::upstream)?;
            self.id = format!("msg_{id}");
            if stream {
                let mut message = self.message(Vec::new(), None);
                // The final Chat usage frame carries the actual cumulative counts.
                if message["usage"]["input_tokens"].is_null() {
                    message["usage"] = json!({"input_tokens":0,"output_tokens":0});
                }
                events.push(json!({"type":"message_start","message":message}));
            }
        }
        if stream && choices.is_empty() {
            return Ok(events);
        }
        if choices.len() != 1 {
            return Err(Error::upstream());
        }
        let choice = &choices[0];
        let delta = &choice[if stream { "delta" } else { "message" }];
        for field in ["content", "refusal"] {
            if let Some(text) = delta[field].as_str().filter(|text| !text.is_empty()) {
                self.add_bytes(text.len())?;
                self.refused |= field == "refusal";
                self.text.push_str(text);
                if stream && !self.text_started {
                    self.text_started = true;
                    events.push(json!({"type":"content_block_start","index":0,
                        "content_block":{"type":"text","text":""}}));
                }
                if stream {
                    events.push(json!({"type":"content_block_delta","index":0,
                        "delta":{"type":"text_delta","text":text}}));
                }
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
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.finish = Some(reason.to_owned());
            self.stop_sequence = choice["stop_sequence"].as_str().map(ToOwned::to_owned);
        }
        Ok(events)
    }

    fn add_bytes(&mut self, length: usize) -> Result<(), Error> {
        self.bytes = self.bytes.saturating_add(length);
        if self.bytes > MAX_RESPONSE_BYTES {
            return Err(Error::upstream());
        }
        Ok(())
    }

    pub(super) fn finish(mut self, stream: bool) -> Result<(Value, Vec<Value>), Error> {
        let reason = match self.finish.as_deref() {
            Some("tool_calls") if !self.tools.is_empty() => "tool_use",
            Some("length") => "max_tokens",
            Some("content_filter") => "refusal",
            Some("stop") if self.refused => "refusal",
            Some("stop" | "stop_sequence") if self.stop_sequence.is_some() => "stop_sequence",
            Some("stop") => "end_turn",
            _ => return Err(Error::upstream()),
        };
        let mut content = Vec::new();
        let mut events = Vec::new();
        if !self.text.is_empty() {
            if stream {
                events.push(json!({"type":"content_block_stop","index":0}));
            }
            content.push(json!({"type":"text","text":self.text}));
        }
        if reason == "tool_use" {
            for tool in std::mem::take(&mut self.tools).into_values() {
                if tool.id.is_empty() || tool.name.is_empty() {
                    return Err(Error::upstream());
                }
                let input: Value =
                    serde_json::from_str(&tool.arguments).map_err(|_| Error::upstream())?;
                if !input.is_object() {
                    return Err(Error::upstream());
                }
                if stream {
                    let index = content.len();
                    events.extend([
                        json!({"type":"content_block_start","index":index,"content_block":{
                            "type":"tool_use","id":tool.id,"name":tool.name,"input":{}
                        }}),
                        json!({"type":"content_block_delta","index":index,"delta":{
                            "type":"input_json_delta","partial_json":tool.arguments
                        }}),
                        json!({"type":"content_block_stop","index":index}),
                    ]);
                }
                content
                    .push(json!({"type":"tool_use","id":tool.id,"name":tool.name,"input":input}));
            }
        }
        if stream {
            events.push(json!({"type":"message_delta","delta":{"stop_reason":reason,
                "stop_sequence":self.stop_sequence},"usage":self.usage}));
            events.push(json!({"type":"message_stop"}));
        }
        Ok((self.message(content, Some(reason)), events))
    }
}

fn usage(chat: &Value) -> Value {
    let cached = chat["prompt_tokens_details"]["cached_tokens"].as_u64();
    let input = chat["prompt_tokens"]
        .as_u64()
        .map(|total| total.saturating_sub(cached.unwrap_or(0)));
    let output = chat["completion_tokens"].as_u64();
    let mut usage = json!({});
    if let Some(input) = input {
        usage["input_tokens"] = json!(input);
    }
    if let Some(output) = output {
        usage["output_tokens"] = json!(output);
    }
    if let Some(cached) = cached {
        usage["cache_read_input_tokens"] = json!(cached);
    }
    usage
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translated_tool_blocks_keep_the_id_and_usage() {
        let mut output = Output::new("route:model".into());
        let events = output.read(&json!({"id":"fixture","choices":[{"delta":{
            "tool_calls":[{"index":0,"id":"call_1","function":{"name":"Read","arguments":"{\"f\":"}}]
        }}]}), true).unwrap();
        assert_eq!(events[0]["type"], "message_start");
        output
            .read(
                &json!({"id":"fixture","choices":[{"delta":{
            "tool_calls":[{"index":0,"function":{"arguments":"\"a\"}"}}]
        },"finish_reason":"tool_calls"}]}),
                true,
            )
            .unwrap();
        output.read(&json!({"id":"fixture","choices":[],"usage":{
            "prompt_tokens":12,"completion_tokens":4,"prompt_tokens_details":{"cached_tokens":2}
        }}), true).unwrap();
        let (message, frames) = output.finish(true).unwrap();
        assert_eq!(message["content"][0]["id"], "call_1");
        assert_eq!(message["content"][0]["input"]["f"], "a");
        assert_eq!(message["usage"]["input_tokens"], 10);
        assert_eq!(message["usage"]["cache_read_input_tokens"], 2);
        assert_eq!(frames[3]["delta"]["stop_reason"], "tool_use");
        assert_eq!(frames[4]["type"], "message_stop");
    }
}
