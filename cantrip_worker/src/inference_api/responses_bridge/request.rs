use cantrip_inference_api::Error;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub(in crate::inference_api) type ToolAliases = HashMap<String, (String, String)>;

pub(in crate::inference_api) struct ChatRequest {
    pub body: Value,
    pub aliases: ToolAliases,
}

pub(in crate::inference_api) fn translate(input: &Value) -> Result<ChatRequest, Error> {
    for field in ["text", "truncation", "max_tool_calls", "context_management"] {
        if !input[field].is_null()
            && !(field == "truncation" && input[field] == "disabled")
            && !(field == "text" && input[field]["format"]["type"] == "text")
        {
            return Err(unsupported());
        }
    }
    let mut messages = Vec::new();
    if let Some(instructions) = input["instructions"].as_str() {
        messages.push(json!({"role":"system","content":instructions}));
    }
    if let Some(text) = input["input"].as_str() {
        messages.push(json!({"role":"user","content":text}));
    } else {
        let history = input["input"].as_array().ok_or_else(unsupported)?;
        for item in history {
            match item["type"].as_str().unwrap_or("message") {
                "message" => messages.push(message(item)?),
                "function_call" => function_call(&mut messages, item)?,
                "function_call_output" => {
                    let call_id = text(item, "call_id")?;
                    let output = content(item, "output", false)?;
                    messages.push(json!({"role":"tool","tool_call_id":call_id,"content":output}));
                }
                "reasoning" if item["encrypted_content"].is_null() => {}
                _ => return Err(unsupported()),
            }
        }
    }
    if messages.is_empty() {
        return Err(unsupported());
    }
    let mut chat = Map::from_iter([
        ("model".into(), input["model"].clone()),
        ("messages".into(), json!(messages)),
        ("stream".into(), json!(input["stream"] == true)),
    ]);
    for field in ["temperature", "top_p", "parallel_tool_calls", "user"] {
        if let Some(value) = input.get(field).filter(|value| !value.is_null()) {
            chat.insert(field.into(), value.clone());
        }
    }
    if let Some(max) = input.get("max_output_tokens") {
        chat.insert("max_completion_tokens".into(), max.clone());
    }
    if let Some(effort) = input["reasoning"]["effort"].as_str()
        && effort != "none"
    {
        chat.insert("reasoning_effort".into(), json!(effort));
    }
    let mut aliases = ToolAliases::new();
    if let Some(tools) = input["tools"].as_array().filter(|tools| !tools.is_empty()) {
        let mut names = HashSet::new();
        let mut declarations = Vec::new();
        for entry in tools {
            if entry["type"] == "namespace" {
                let namespace = text(entry, "name")?;
                let children = entry["tools"].as_array().ok_or_else(unsupported)?;
                for child in children {
                    let name = text(child, "name")?;
                    let alias = alias(namespace, name);
                    if !names.insert(alias.clone()) {
                        return Err(unsupported());
                    }
                    declarations.push(tool(child, &alias)?);
                    aliases.insert(alias, (namespace.to_owned(), name.to_owned()));
                }
            } else {
                let name = text(entry, "name")?;
                if !names.insert(name.to_owned()) {
                    return Err(unsupported());
                }
                declarations.push(tool(entry, name)?);
            }
        }
        chat.insert("tools".into(), json!(declarations));
        if let Some(choice) = input.get("tool_choice").filter(|choice| !choice.is_null()) {
            chat.insert("tool_choice".into(), tool_choice(choice)?);
        }
    }
    Ok(ChatRequest {
        body: Value::Object(chat),
        aliases,
    })
}

fn alias(namespace: &str, name: &str) -> String {
    let prefix: String = name
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
        .take(24)
        .collect();
    let identity = json!([namespace, name]).to_string();
    let digest = Sha256::digest(identity.as_bytes());
    let suffix: String = digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("ctns_{prefix}_{suffix}")
}

fn tool_name(item: &Value) -> Result<String, Error> {
    let name = text(item, "name")?;
    Ok(match item["namespace"].as_str() {
        Some(namespace) => alias(namespace, name),
        None => name.to_owned(),
    })
}

fn message(item: &Value) -> Result<Value, Error> {
    let role = text(item, "role")?;
    let role = match role {
        "user" | "assistant" | "system" => role,
        "developer" => "system",
        _ => return Err(unsupported()),
    };
    Ok(json!({"role":role,"content":content(item, "content", role == "user")?}))
}

fn content(item: &Value, field: &str, images: bool) -> Result<Value, Error> {
    let value = &item[field];
    if value.is_string() {
        return Ok(value.clone());
    }
    let parts = value.as_array().ok_or_else(unsupported)?;
    let mut translated = Vec::with_capacity(parts.len());
    for part in parts {
        match part["type"].as_str() {
            Some("input_text" | "output_text") => {
                translated.push(json!({"type":"text","text":text(part,"text")?}));
            }
            Some("refusal") => {
                translated.push(json!({"type":"text","text":text(part,"refusal")?}));
            }
            Some("input_image") if images => {
                let mut image = json!({"url":text(part,"image_url")?});
                if let Some(detail) = part["detail"].as_str() {
                    image["detail"] = json!(detail);
                }
                translated.push(json!({"type":"image_url","image_url":image}));
            }
            _ => return Err(unsupported()),
        }
    }
    // A plain string also works with Chat runtimes whose templates only accept
    // scalar text for assistant, system, and tool results.
    if translated.iter().all(|part| part["type"] == "text") {
        return Ok(json!(
            translated
                .iter()
                .filter_map(|part| part["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        ));
    }
    Ok(json!(translated))
}

fn function_call(messages: &mut Vec<Value>, item: &Value) -> Result<(), Error> {
    let id = text(item, "call_id")?;
    let name = tool_name(item)?;
    let args = text(item, "arguments")?;
    if messages
        .last()
        .is_none_or(|message| message["role"] != "assistant")
    {
        messages.push(json!({"role":"assistant","content":null}));
    }
    let message = messages.last_mut().unwrap();
    if message["tool_calls"].is_null() {
        message["tool_calls"] = json!([]);
    }
    message["tool_calls"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":id,"type":"function","function":{"name":name,"arguments":args}}));
    Ok(())
}

fn tool(item: &Value, name: &str) -> Result<Value, Error> {
    if item["type"] != "function" {
        return Err(unsupported());
    }
    let mut function = json!({"name":name});
    for field in ["description", "parameters", "strict"] {
        if let Some(value) = item.get(field).filter(|value| !value.is_null()) {
            function[field] = value.clone();
        }
    }
    Ok(json!({"type":"function","function":function}))
}

fn tool_choice(value: &Value) -> Result<Value, Error> {
    if matches!(value.as_str(), Some("auto" | "none" | "required")) {
        return Ok(value.clone());
    }
    if value["type"] == "function" {
        return Ok(json!({"type":"function","function":{"name":tool_name(value)?}}));
    }
    Err(unsupported())
}

fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, Error> {
    value[key].as_str().ok_or_else(unsupported)
}

fn unsupported() -> Error {
    Error::invalid(
        "This Chat Completions model cannot serve one of the requested Responses features.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn namespaced_aliases_match_declarations_and_history() {
        let input = json!({
            "model":"fixture",
            "input":[{"type":"function_call","call_id":"call_1","namespace":"files","name":"read","arguments":"{}"}],
            "tools":[
                {"type":"function","name":"read"},
                {"type":"namespace","name":"files","tools":[{"type":"function","name":"read"}]},
            ],
            "tool_choice":{"type":"function","namespace":"files","name":"read"},
        });
        let request = translate(&input).unwrap();
        let alias = request.body["tools"][1]["function"]["name"]
            .as_str()
            .unwrap();
        assert_ne!(alias, "read");
        assert_eq!(request.aliases[alias], ("files".into(), "read".into()));
        assert_eq!(
            request.body["messages"][0]["tool_calls"][0]["function"]["name"],
            alias
        );
        assert_eq!(request.body["tool_choice"]["function"]["name"], alias);
    }

    #[test]
    fn exports_complete_translated_tool_history() {
        let input = json!({
            "model":"fixture",
            "instructions":"You are a coding agent.",
            "input":[
                {"role":"user","content":[{"type":"input_text","text":"Inspect this"}]},
                {"type":"function_call","call_id":"call_1","name":"read","arguments":"{}"},
                {"type":"function_call","call_id":"call_2","name":"list","arguments":"{}"},
                {"type":"function_call_output","call_id":"call_1","output":"OK"},
                {"type":"function_call_output","call_id":"call_2","output":"Also OK"}
            ],
            "tools":[{"type":"function","name":"read","parameters":{"type":"object"}}]
        });
        let chat = translate(&input).unwrap().body;
        assert_eq!(chat["messages"][0]["role"], "system");
        assert_eq!(chat["messages"][2]["tool_calls"][1]["id"], "call_2");
        assert_eq!(chat["messages"][3]["tool_call_id"], "call_1");
        assert_eq!(chat["messages"][4]["content"], "Also OK");
        assert_eq!(chat["tools"][0]["function"]["name"], "read");
    }
}
