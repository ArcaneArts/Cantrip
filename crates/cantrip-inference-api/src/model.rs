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
