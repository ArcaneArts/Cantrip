use crate::{Error, InferenceRequest, Operation};
use serde_json::{Value, json};

pub(super) fn translate(input: Value) -> Result<InferenceRequest, Error> {
    if !input["thinking"].is_null() && input["thinking"]["type"] != "disabled" {
        return Err(Error::invalid(
            "This gateway's Messages routes do not expose Anthropic thinking blocks.",
        ));
    }
    if [
        "context_management",
        "mcp_servers",
        "container",
        "output_format",
    ]
    .into_iter()
    .any(|field| !input[field].is_null())
    {
        return Err(Error::invalid(
            "The model route does not support one of the requested Messages features.",
        ));
    }
    // Claude Code sends an effort hint even with thinking disabled. The
    // selected Chat route keeps its configured reasoning behavior.
    if !input["output_config"].is_null()
        && !input["output_config"]
            .as_object()
            .is_some_and(|config| config.keys().all(|field| field == "effort"))
    {
        return Err(Error::invalid(
            "This Messages route does not accept task budgets or output formats.",
        ));
    }
    let max = input["max_tokens"]
        .as_u64()
        .filter(|value| *value > 0)
        .ok_or_else(|| Error::invalid("Specify a positive max_tokens value."))?;
    let mut messages = Vec::new();
    if let Some(system) = input.get("system").filter(|value| !value.is_null()) {
        let content = if let Some(text) = system.as_str() {
            text.to_owned()
        } else {
            system
                .as_array()
                .ok_or_else(invalid_content)?
                .iter()
                .map(text_block)
                .collect::<Result<Vec<_>, _>>()?
                .join("\n")
        };
        if !content.is_empty() {
            messages.push(json!({"role":"system","content":content}));
        }
    }
    for message in input["messages"]
        .as_array()
        .filter(|messages| !messages.is_empty())
        .ok_or_else(|| Error::invalid("Provide at least one message."))?
    {
        translate_message(message, &mut messages)?;
    }
    let mut chat = json!({
        "model":input["model"], "messages":messages, "max_completion_tokens":max,
    });
    for field in ["stream", "temperature", "top_p"] {
        if let Some(value) = input.get(field) {
            chat[field] = value.clone();
        }
    }
    if chat["stream"] == true {
        chat["stream_options"] = json!({"include_usage":true});
    }
    if let Some(stop) = input["stop_sequences"]
        .as_array()
        .filter(|stop| !stop.is_empty())
    {
        chat["stop"] = json!(stop);
    }
    if let Some(tools) = input["tools"].as_array().filter(|tools| !tools.is_empty()) {
        let tools = tools.iter().map(function).collect::<Result<Vec<_>, _>>()?;
        chat["tools"] = json!(tools);
        if let Some(choice) = input.get("tool_choice").filter(|choice| !choice.is_null()) {
            chat["tool_choice"] = match choice["type"].as_str() {
                Some("auto") => json!("auto"),
                Some("any") => json!("required"),
                Some("none") => json!("none"),
                Some("tool") => {
                    json!({"type":"function","function":{"name":required_text(choice,"name")?}})
                }
                _ => return Err(Error::invalid("Select an Anthropic function tool choice.")),
            };
            if choice["disable_parallel_tool_use"] == true {
                chat["parallel_tool_calls"] = json!(false);
            }
        }
    }
    InferenceRequest::parse(Operation::ChatCompletions, chat)
}

fn translate_message(message: &Value, messages: &mut Vec<Value>) -> Result<(), Error> {
    let role = message["role"]
        .as_str()
        .filter(|role| matches!(*role, "user" | "assistant" | "system"))
        .ok_or_else(|| {
            Error::invalid("Only user, assistant, and system message roles are supported.")
        })?;
    let content = &message["content"];
    if content.is_string() {
        messages.push(json!({"role":role,"content":content}));
        return Ok(());
    }
    let blocks = content.as_array().ok_or_else(invalid_content)?;
    let mut pending = Vec::new();
    let mut tools = Vec::new();
    for block in blocks {
        match (role, block["type"].as_str()) {
            (_, Some("text")) => pending.push(json!({"type":"text","text":text_block(block)?})),
            ("user", Some("image")) => pending.push(image(block)?),
            ("assistant", Some("tool_use")) => {
                let input = &block["input"];
                if !input.is_object() {
                    return Err(invalid_content());
                }
                tools.push(json!({
                    "id":required_text(block,"id")?,
                    "type":"function",
                    "function":{"name":required_text(block,"name")?,"arguments":input.to_string()}
                }));
            }
            ("user", Some("tool_result")) => {
                if !pending.is_empty() {
                    messages.push(
                        json!({"role":"user","content":plain_text(std::mem::take(&mut pending))}),
                    );
                }
                messages.push(json!({
                    "role":"tool",
                    "tool_call_id":required_text(block,"tool_use_id")?,
                    "content":tool_result(block)?,
                }));
            }
            _ => return Err(invalid_content()),
        }
    }
    if !pending.is_empty() || !tools.is_empty() {
        let content = if pending.is_empty() {
            Value::Null
        } else {
            plain_text(pending)
        };
        let mut message = json!({"role":role,"content":content});
        if !tools.is_empty() {
            message["tool_calls"] = json!(tools);
        }
        messages.push(message);
    }
    Ok(())
}

fn plain_text(parts: Vec<Value>) -> Value {
    if parts.iter().all(|part| part["type"] == "text") {
        return json!(
            parts
                .iter()
                .filter_map(|part| part["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        );
    }
    json!(parts)
}

fn tool_result(block: &Value) -> Result<String, Error> {
    match &block["content"] {
        Value::String(text) => Ok(text.clone()),
        Value::Null => Ok(String::new()),
        Value::Array(parts) => Ok(parts
            .iter()
            .map(text_block)
            .collect::<Result<Vec<_>, _>>()?
            .join("\n")),
        _ => Err(invalid_content()),
    }
}

fn image(block: &Value) -> Result<Value, Error> {
    let source = &block["source"];
    let url = match source["type"].as_str() {
        Some("base64") => {
            let kind = required_text(source, "media_type")?;
            if !matches!(
                kind,
                "image/png" | "image/jpeg" | "image/gif" | "image/webp"
            ) {
                return Err(invalid_content());
            }
            format!("data:{kind};base64,{}", required_text(source, "data")?)
        }
        Some("url") => {
            let url = required_text(source, "url")?;
            if !url.starts_with("https://") && !url.starts_with("http://") {
                return Err(invalid_content());
            }
            url.to_owned()
        }
        _ => return Err(invalid_content()),
    };
    Ok(json!({"type":"image_url","image_url":{"url":url}}))
}

fn function(tool: &Value) -> Result<Value, Error> {
    if !tool["input_schema"].is_object()
        || !matches!(tool["type"].as_str(), None | Some("custom"))
        || tool["defer_loading"] == true
    {
        return Err(Error::invalid(
            "This endpoint accepts caller-executed function tools.",
        ));
    }
    let mut function =
        json!({"name":required_text(tool,"name")?,"parameters":tool["input_schema"]});
    if let Some(description) = tool["description"].as_str() {
        function["description"] = json!(description);
    }
    Ok(json!({"type":"function","function":function}))
}

fn text_block(value: &Value) -> Result<&str, Error> {
    if value["type"] == "text" {
        value["text"].as_str().ok_or_else(invalid_content)
    } else {
        Err(invalid_content())
    }
}

fn required_text<'a>(value: &'a Value, field: &str) -> Result<&'a str, Error> {
    value[field]
        .as_str()
        .filter(|text| !text.is_empty())
        .ok_or_else(invalid_content)
}

fn invalid_content() -> Error {
    Error::invalid("The model route accepts text, user images, and caller-executed tool results.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_translate_system_and_tool_round_trip() {
        let request = translate(json!({
            "model":"fixture:coding","max_tokens":600,"system":[{"type":"text","text":"A"},{"type":"text","text":"B"}],
            "messages":[
                {"role":"user","content":"Look it up"},
                {"role":"assistant","content":[{"type":"tool_use","id":"tool_1","name":"read","input":{"path":"fixture"}}]},
                {"role":"user","content":[{"type":"tool_result","tool_use_id":"tool_1","content":[{"type":"text","text":"ready"}]}]}
            ],
            "tools":[{"name":"read","input_schema":{"type":"object"}}],
            "tool_choice":{"type":"tool","name":"read","disable_parallel_tool_use":true}
        })).unwrap();
        assert_eq!(request.operation, Operation::ChatCompletions);
        let body = request.body;
        assert_eq!(body["messages"][0]["content"], "A\nB");
        assert_eq!(body["messages"][2]["tool_calls"][0]["id"], "tool_1");
        assert_eq!(body["messages"][3]["content"], "ready");
        assert_eq!(body["messages"][3]["tool_call_id"], "tool_1");
        assert_eq!(body["tools"][0]["function"]["name"], "read");
        assert_eq!(body["parallel_tool_calls"], false);
    }
}
