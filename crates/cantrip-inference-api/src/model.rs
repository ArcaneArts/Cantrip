use crate::Operation;
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Model {
    pub id: String,
    pub object: String,
    pub created: u64,
    pub owned_by: String,
}

impl Model {
    pub fn new(family: &str, native_id: &str) -> Self {
        Self {
            id: format!("{family}:{native_id}"),
            object: "model".to_owned(),
            created: 0,
            owned_by: family.to_owned(),
        }
    }
}

/// Gateway discovery metadata. An omitted capability or protocol has no
/// affirmative evidence on every eligible route for this public model ID.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CatalogModel {
    #[serde(flatten)]
    pub model: Model,
    pub display_name: String,
    #[serde(default)]
    pub protocols: Vec<Operation>,
    pub context_window: Option<u64>,
    pub max_output_tokens: Option<u64>,
    pub supports_tools: Option<bool>,
    pub supports_vision: Option<bool>,
    pub supports_reasoning: Option<bool>,
}

impl CatalogModel {
    pub fn new(model: Model, display_name: String) -> Self {
        Self {
            model,
            display_name,
            protocols: Vec::new(),
            context_window: None,
            max_output_tokens: None,
            supports_tools: None,
            supports_vision: None,
            supports_reasoning: None,
        }
    }

    /// Account selection can change while keeping the public model ID.
    pub fn merge_route(&mut self, other: &Self) {
        fn common<T: Eq>(left: Option<T>, right: Option<T>) -> Option<T> {
            left.filter(|value| Some(value) == right.as_ref())
        }
        self.protocols
            .retain(|protocol| other.protocols.contains(protocol));
        self.context_window = self
            .context_window
            .zip(other.context_window)
            .map(|(a, b)| a.min(b));
        self.max_output_tokens = self
            .max_output_tokens
            .zip(other.max_output_tokens)
            .map(|(a, b)| a.min(b));
        self.supports_tools = common(self.supports_tools, other.supports_tools);
        self.supports_vision = common(self.supports_vision, other.supports_vision);
        self.supports_reasoning = common(self.supports_reasoning, other.supports_reasoning);
    }
}

impl From<Model> for CatalogModel {
    fn from(model: Model) -> Self {
        let name = model
            .id
            .split_once(':')
            .map_or(model.id.as_str(), |(_, name)| name);
        let name = name.to_owned();
        Self::new(model, name)
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Catalog {
    version: u8,
    pub models: Vec<CatalogModel>,
}

impl Catalog {
    pub const PUBLIC_PATH: &'static str = "/v1/cantrip/models";
    pub const RELAY_PATH: &'static str = "cantrip/models";

    pub fn new(mut models: Vec<CatalogModel>) -> Self {
        models.sort_by(|a, b| a.model.id.cmp(&b.model.id));
        Self { version: 1, models }
    }

    pub fn from_openai_list(mut list: serde_json::Value) -> serde_json::Result<Self> {
        let models: Vec<Model> = serde_json::from_value(list["data"].take())?;
        Ok(Self::new(
            models.into_iter().map(CatalogModel::from).collect(),
        ))
    }

    pub fn is_supported(&self) -> bool {
        self.version == 1
    }

    pub fn openai_list(self) -> serde_json::Value {
        let models: Vec<_> = self.models.into_iter().map(|entry| entry.model).collect();
        serde_json::json!({"object":"list","data":models})
    }
}

/// Provider families with a documented Chat Completions endpoint.
pub fn chat_completions_contract(family: &str) -> bool {
    matches!(
        family,
        "openai" | "xai" | "ollama" | "lm-studio" | "llama-cpp" | "vllm" | "openrouter"
    )
}

/// Subscription credential stores are separate from the gateway's endpoint adapters.
pub fn provider_family(kind: &str, base: &Url) -> Option<&'static str> {
    if !matches!(base.scheme(), "http" | "https")
        || !base.username().is_empty()
        || base.password().is_some()
    {
        return None;
    }
    let host = base.host_str()?.trim_end_matches('.');
    if [
        "chatgpt.com",
        "chat.openai.com",
        "claude.ai",
        "claude.com",
        "grok.com",
    ]
    .iter()
    .any(|domain| {
        host == *domain
            || host
                .strip_suffix(domain)
                .is_some_and(|prefix| prefix.ends_with('.'))
    }) {
        return None;
    }
    match kind {
        "ollama" => Some("ollama"),
        "lm-studio" => Some("lm-studio"),
        "llama-cpp" => Some("llama-cpp"),
        "vllm" => Some("vllm"),
        "unsloth" => Some("unsloth"),
        "litellm" => Some("litellm"),
        "mlx-lm" => Some("mlx-lm"),
        "openai-compatible" => match host {
            "api.openai.com" => Some("openai"),
            "api.x.ai" => Some("xai"),
            "api.z.ai"
                if base.path().trim_end_matches('/') == "/api/v1"
                    || base.path().starts_with("/api/v1/")
                    || base.path().starts_with("/api/coding/") =>
            {
                None
            }
            "api.z.ai" => Some("zai"),
            host if host == "openrouter.ai" || host.ends_with(".openrouter.ai") => {
                Some("openrouter")
            }
            _ => Some("compatible"),
        },
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_model_catalog_uses_capabilities_common_to_every_route() {
        let mut first: CatalogModel = Model::new("openai", "fixture").into();
        first.protocols = vec![Operation::ChatCompletions, Operation::Responses];
        first.context_window = Some(8192);
        first.max_output_tokens = Some(2000);
        first.supports_tools = Some(true);
        first.supports_vision = Some(false);
        let mut second = first.clone();
        second.protocols = vec![Operation::ChatCompletions];
        second.context_window = Some(4096);
        second.max_output_tokens = None;
        second.supports_tools = Some(false);
        first.merge_route(&second);
        assert_eq!(first.protocols, vec![Operation::ChatCompletions]);
        assert_eq!(first.context_window, Some(4096));
        assert_eq!(first.max_output_tokens, None);
        assert_eq!(first.supports_tools, None);
        assert_eq!(first.supports_vision, Some(false));
        let catalog = Catalog::new(vec![first]);
        assert_eq!(
            catalog.openai_list(),
            serde_json::json!({"object":"list","data":[Model::new("openai","fixture")]}),
        );
    }

    #[test]
    fn provider_prefixes_exclude_subscription_routes() {
        let openai = Url::parse("https://api.openai.com/v1").unwrap();
        assert_eq!(
            provider_family("openai-compatible", &openai),
            Some("openai")
        );
        assert_eq!(Model::new("openai", "gpt-6.2-sol").id, "openai:gpt-6.2-sol");
        for kind in ["chatgpt", "grok", "claude-code"] {
            assert_eq!(provider_family(kind, &openai), None);
        }
        for base in [
            "https://chatgpt.com./backend-api",
            "https://cli-chat-proxy.grok.com/v1",
            "https://api.z.ai/api/v1",
            "https://api.z.ai/api/coding/paas/v4",
        ] {
            assert_eq!(
                provider_family("openai-compatible", &Url::parse(base).unwrap()),
                None
            );
        }
    }
}
