//! The Codex model picker has its own model catalog wire format.
use crate::{Catalog, CatalogModel, Operation};
use serde::Deserialize;
use serde_json::{Value, json};

pub const CODEX_CATALOG_PATH: &str = "/v1/cantrip/codex-models";

#[derive(Default, Deserialize)]
pub struct CodexCatalogQuery {
    #[serde(default)]
    pub chatgpt: bool,
}

pub fn codex_catalog(catalog: &Catalog, query: CodexCatalogQuery) -> Value {
    let models = catalog
        .models
        .iter()
        .filter(|entry| {
            entry.protocols.contains(&Operation::Responses)
                && (!query.chatgpt || entry.model.owned_by == "chatgpt")
        })
        .enumerate()
        .map(|(priority, entry)| model_info(entry, priority))
        .collect::<Vec<_>>();
    json!({"models":models})
}

fn model_info(entry: &CatalogModel, priority: usize) -> Value {
    let shell = if entry.supports_tools == Some(true) {
        "shell_command"
    } else {
        "disabled"
    };
    let input = if entry.supports_vision == Some(true) {
        vec!["text", "image"]
    } else {
        vec!["text"]
    };
    json!({
        "slug": entry.model.id,
        "display_name": entry.display_name,
        "description": match entry.supports_tools {
            Some(true) => None,
            Some(false) => Some("This model does not support function tools."),
            None => Some("Cantrip has no function tool capability metadata for this model."),
        },
        "base_instructions": "You are Codex, a coding agent. Follow developer and user instructions. Use the available tools to inspect and modify the repository, run commands, and verify your work.",
        "supported_reasoning_levels": [],
        "shell_type": shell,
        "tool_mode": "direct",
        "supports_search_tool": false,
        "visibility": "list",
        "supported_in_api": true,
        "priority": priority,
        "include_apps_usage_instructions": false,
        "supports_reasoning_summary_parameter": false,
        "default_reasoning_summary": "auto",
        "support_verbosity": false,
        "truncation_policy": {"mode":"bytes","limit":10000},
        "experimental_supported_tools": [],
        "input_modalities": input,
        "context_window": entry.context_window,
        "max_context_window": entry.context_window
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Model;

    #[test]
    fn codex_catalog_retains_public_ids_and_omits_unverified_responses_models() {
        let mut native: CatalogModel = Model::new("openai", "fixture").into();
        native.model.id.push_str("@7ae9cc452caf79ab");
        native.context_window = Some(8192);
        native.supports_tools = Some(true);
        native.protocols = vec![Operation::Responses];

        let unknown = Model::new("compatible", "fixture").into();
        let catalog = codex_catalog(
            &Catalog::new(vec![unknown, native]),
            CodexCatalogQuery::default(),
        );
        let models = catalog["models"].as_array().unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0]["slug"], "openai:fixture@7ae9cc452caf79ab");
        assert_eq!(models[0]["shell_type"], "shell_command");
        assert_eq!(models[0]["context_window"], 8192);
        assert_eq!(models[0]["input_modalities"], json!(["text"]));
    }
}
