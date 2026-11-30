use cantrip_inference_api::{Catalog, CatalogModel, Operation};
use clap::ValueEnum;
use serde_json::{Map, Value, json};

pub(super) const PROVIDER_ID: &str = "cantrip";

#[derive(Clone, Copy, Debug, ValueEnum)]
pub(crate) enum OpenCodeFormat {
    V1,
    V2,
}

pub(super) fn opencode(
    catalog: &Catalog,
    base: &str,
    credential_env: Option<&str>,
    format: OpenCodeFormat,
) -> Value {
    let (root, runtime, settings, chat, responses) = match format {
        OpenCodeFormat::V1 => (
            "provider",
            "npm",
            "options",
            "@ai-sdk/openai-compatible",
            "@ai-sdk/openai",
        ),
        OpenCodeFormat::V2 => (
            "providers",
            "package",
            "settings",
            "@opencode/ai/providers/openai-compatible",
            "@opencode/ai/providers/openai-compatible/responses",
        ),
    };
    let mut models = Map::new();
    for entry in &catalog.models {
        let Some(protocol) = protocol(entry) else {
            continue;
        };
        let mut model = json!({"name":entry.display_name});
        if let Some((context, output)) = entry.context_window.zip(entry.max_output_tokens) {
            model["limit"] = json!({"context":context,"output":output});
        }
        let vision = entry.supports_vision == Some(true);
        let tools = entry.supports_tools == Some(true);
        let reasoning = entry.supports_reasoning == Some(true);
        match format {
            OpenCodeFormat::V1 => {
                model["tool_call"] = json!(tools);
                model["reasoning"] = json!(reasoning);
                model["modalities"] = json!({"input":if vision {vec!["text","image"]} else {vec!["text"]}, "output":["text"]});
                if protocol == Operation::Responses {
                    model["provider"] = json!({"npm":responses});
                }
            }
            OpenCodeFormat::V2 => {
                model["modelID"] = json!(entry.model.id);
                model["capabilities"] = json!({"tools":tools,"reasoning":{"supported":reasoning},"input":if vision {vec!["text","image"]} else {vec!["text"]},"output":["text"]});
                if protocol == Operation::Responses {
                    model[runtime] = json!(responses);
                }
            }
        }
        models.insert(entry.model.id.clone(), model);
    }
    let mut provider = json!({"name":"Cantrip","models":models});
    provider[runtime] = json!(chat);
    provider[settings] = json!({"baseURL":base});
    match format {
        OpenCodeFormat::V1 => {
            let key = credential_env.map_or_else(
                || super::LOCAL_PLACEHOLDER.to_owned(),
                |name| format!("{{env:{name}}}"),
            );
            provider[settings]["apiKey"] = json!(key);
        }
        OpenCodeFormat::V2 => {
            if let Some(name) = credential_env {
                provider["env"] = json!([name]);
            }
        }
    }
    let mut result = json!({"$schema":"https://opencode.ai/config.json"});
    result[root] = json!({PROVIDER_ID:provider});
    result
}

pub(super) fn pi(catalog: &Catalog, base: &str, key: &str) -> Value {
    let models = catalog.models.iter().filter_map(|entry| {
        let api = match protocol(entry)? {
            Operation::ChatCompletions => "openai-completions",
            Operation::Responses => "openai-responses",
        };
        let mut model = json!({
            "id":entry.model.id,"name":entry.display_name,"api":api,
            "reasoning":entry.supports_reasoning == Some(true),
            "input":if entry.supports_vision == Some(true) {vec!["text","image"]} else {vec!["text"]},
        });
        if let Some(context) = entry.context_window {
            model["contextWindow"] = json!(context);
        }
        if let Some(output) = entry.max_output_tokens {
            model["maxTokens"] = json!(output);
        }
        Some(model)
    }).collect::<Vec<_>>();
    json!({"providers":{PROVIDER_ID:{
        "baseUrl":base,"api":"openai-completions","apiKey":key,"models":models,
        "compat":{"supportsStore":false}
    }}})
}

pub(super) fn deepseek_harness(
    catalog: &Catalog,
    base: &str,
    credential_env: Option<&str>,
) -> Value {
    let mut providers = Map::new();
    for (operation, id, display, api) in [
        (
            Operation::ChatCompletions,
            "cantrip-chat",
            "Cantrip Chat",
            "openai-completions",
        ),
        (
            Operation::Responses,
            "cantrip-responses",
            "Cantrip Responses",
            "openai-responses",
        ),
    ] {
        let models = catalog.models.iter()
            .filter(|entry| protocol(entry) == Some(operation))
            .map(|entry| {
                let mut model = json!({
                    "id":entry.model.id,"name":entry.display_name,
                    "input":if entry.supports_vision == Some(true) {vec!["text","image"]} else {vec!["text"]},
                });
                if let Some(context) = entry.context_window {
                    model["contextWindow"] = json!(context);
                }
                if let Some(output) = entry.max_output_tokens {
                    model["maxTokens"] = json!(output);
                }
                model
            })
            .collect::<Vec<_>>();
        if models.is_empty() {
            continue;
        }
        let key_ref = credential_env.unwrap_or("CANTRIP_LOCAL_INFERENCE_KEY");
        providers.insert(
            id.into(),
            json!({
                "displayName":display,"baseURL":base,"api":api,"models":models,"apiKeyEnv":key_ref,
            }),
        );
    }
    json!([{"id":"llm-pi-ai","config":{"providers":providers}}])
}

pub(super) fn claude_code(catalog: &Catalog, base: &str, local: bool) -> Value {
    let options = catalog
        .models
        .iter()
        .filter(|model| model.protocols.contains(&Operation::ChatCompletions))
        .map(|model| json!({"model":model.model.id,"label":model.display_name}))
        .collect::<Vec<_>>();
    let mut env = json!({
        "ANTHROPIC_BASE_URL":base,
        "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY":"1",
        "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS":"1",
        "CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING":"1",
        "ENABLE_TOOL_SEARCH":"false",
        "MAX_THINKING_TOKENS":"0",
    });
    if local {
        env["ANTHROPIC_AUTH_TOKEN"] = json!(super::LOCAL_PLACEHOLDER);
    }
    json!({"env":env,"modelPicker":{"options":options}})
}

fn protocol(entry: &CatalogModel) -> Option<Operation> {
    [Operation::ChatCompletions, Operation::Responses]
        .into_iter()
        .find(|operation| entry.protocols.contains(operation))
}

#[cfg(test)]
mod tests {
    use super::*;
    use cantrip_inference_api::Model;

    #[test]
    fn provider_configurations_preserve_exact_ids_and_api_selection() {
        let mut first: CatalogModel = Model::new("openrouter", "owner/coder@1234").into();
        first.protocols = vec![Operation::ChatCompletions, Operation::Responses];
        first.supports_tools = Some(true);
        let mut second: CatalogModel = Model::new("openai", "responses").into();
        second.protocols = vec![Operation::Responses];
        second.context_window = Some(1024);
        second.max_output_tokens = Some(512);
        let excluded = Model::new("compatible", "unverified").into();
        let catalog = Catalog::new(vec![first, second, excluded]);
        let base = "https://cantrip.example/v1";
        let v1 = opencode(
            &catalog,
            base,
            Some("CANTRIP_INFERENCE_API_KEY"),
            OpenCodeFormat::V1,
        );
        assert_eq!(
            v1["provider"]["cantrip"]["models"]
                .as_object()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            v1["provider"]["cantrip"]["models"]["openrouter:owner/coder@1234"]["tool_call"],
            true
        );
        assert_eq!(
            v1["provider"]["cantrip"]["models"]["openai:responses"]["provider"]["npm"],
            "@ai-sdk/openai"
        );
        let pi = pi(&catalog, base, "CANTRIP_INFERENCE_API_KEY");
        let models = pi["providers"]["cantrip"]["models"].as_array().unwrap();
        assert_eq!(models[0]["api"], "openai-responses");
        assert_eq!(models[1]["id"], "openrouter:owner/coder@1234");
        assert!(pi.get("model").is_none());
        let patch = deepseek_harness(&catalog, base, Some("CANTRIP_INFERENCE_API_KEY"));
        let providers = &patch[0]["config"]["providers"];
        assert_eq!(
            providers["cantrip-chat"]["models"][0]["id"],
            "openrouter:owner/coder@1234"
        );
        assert_eq!(
            providers["cantrip-responses"]["models"][0]["contextWindow"],
            1024
        );
        assert_eq!(
            providers["cantrip-responses"]["apiKeyEnv"],
            "CANTRIP_INFERENCE_API_KEY"
        );
    }
}
