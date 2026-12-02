use super::{Candidate, SettingsRepository};
use crate::auth::crypto::hash_secret;
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Subscription {
    Chatgpt,
    ClaudeCode,
}

impl Subscription {
    fn kind(self) -> &'static str {
        match self {
            Self::Chatgpt => "chatgpt",
            Self::ClaudeCode => "claude-code",
        }
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubscriptionSettings {
    chatgpt: bool,
    claude_code: bool,
}

impl SettingsRepository {
    pub(crate) async fn inference_chatgpt_conversation(
        &self,
        owner: &str,
        model: &str,
        conversation: &str,
        candidates: Vec<Candidate>,
    ) -> Result<Option<Candidate>> {
        let Some(account) = candidates.first().and_then(Candidate::subscription_account) else {
            return Ok(None);
        };
        let conversation = hash_secret(conversation);
        // Account IDs outlive deletion here so an existing encrypted history never
        // gets sent to a replacement subscription after its original account is removed.
        let mut rows = self
            .database
            .query(
                "SELECT account_id FROM inference_chatgpt_conversation_accounts
             WHERE owner_id=$1 AND model_key=$2 AND conversation_key=$3",
                &[&owner, &model, &conversation],
            )
            .await?;
        if rows.is_empty() {
            rows = self.database.query(
                "INSERT INTO inference_chatgpt_conversation_accounts(owner_id,model_key,conversation_key,account_id)
                 VALUES($1,$2,$3,$4)
                 ON CONFLICT (owner_id,model_key,conversation_key)
                 DO UPDATE SET conversation_key=EXCLUDED.conversation_key RETURNING account_id",
                &[&owner, &model, &conversation, &account],
            ).await?;
        }
        let pinned: String = rows[0].get(0)?;
        Ok(candidates
            .into_iter()
            .find(|candidate| candidate.subscription_account() == Some(&pinned)))
    }

    pub(crate) async fn inference_subscriptions(
        &self,
        owner: &str,
    ) -> Result<SubscriptionSettings> {
        let mut settings = SubscriptionSettings::default();
        for row in self
            .database
            .query(
                "SELECT provider_kind FROM inference_subscription_opt_ins WHERE owner_id=$1",
                &[&owner],
            )
            .await?
        {
            match row.get::<String>(0)?.as_str() {
                "chatgpt" => settings.chatgpt = true,
                "claude-code" => settings.claude_code = true,
                _ => {}
            }
        }
        Ok(settings)
    }

    pub(crate) async fn set_inference_subscription(
        &self,
        owner: &str,
        subscription: Subscription,
        enabled: bool,
    ) -> Result<SubscriptionSettings> {
        let sql = if enabled {
            "INSERT INTO inference_subscription_opt_ins(owner_id,provider_kind) VALUES($1,$2)
             ON CONFLICT (owner_id,provider_kind) DO NOTHING"
        } else {
            "DELETE FROM inference_subscription_opt_ins WHERE owner_id=$1 AND provider_kind=$2"
        };
        self.database
            .query(sql, &[&owner, &subscription.kind()])
            .await?;
        self.inference_subscriptions(owner).await
    }
}

#[cfg(test)]
pub(super) async fn verify_subscription_routes(repository: &SettingsRepository) -> Result<()> {
    use cantrip_inference_api::Operation;
    repository.database.execute("
            INSERT INTO users(id,kind,role,status,display_name)
                VALUES ('other','anonymous','owner','active','Other');
            INSERT INTO workers(id,owner_id,name,platform,architecture,started_at,last_seen_at)
                VALUES ('bound','owner','Fixture','linux','x64',now(),now());
            INSERT INTO model_providers(id,owner_id,name,kind,base_url) VALUES
                ('openai-sub','owner','ChatGPT','chatgpt','https://chatgpt.com/backend-api/codex'),
                ('claude-sub','owner','Claude','claude-code','https://claude.ai');
            INSERT INTO model_provider_accounts(
                id,provider_id,protected_label,credential_home_key,position,credential_state,protected_credential,bound_worker_id
            ) VALUES
                ('first','openai-sub','{}','home-1',0,'signed-in','{}',NULL),
                ('second','openai-sub','{}','home-2',1,'signed-in','{}',NULL),
                ('claude','claude-sub','{}','home-3',0,'signed-out',NULL,'bound');
            INSERT INTO model_provider_account_workers(account_id,worker_id,auth_state) VALUES
                ('claude','bound','signed-in');
            INSERT INTO model_profiles(id,owner_id,name,operation) VALUES
                ('gpt-profile','owner','GPT','language'),
                ('claude-profile','owner','Claude','language');
            INSERT INTO model_routes(id,model_id,provider_id,model_name) VALUES
                ('gpt-route','gpt-profile','openai-sub','gpt-fixture'),
                ('claude-route','claude-profile','claude-sub','claude-fixture');
        ").await?;
    assert!(repository.inference_api_routes("owner").await?.is_empty());
    let status = repository
        .set_inference_subscription("owner", Subscription::ClaudeCode, true)
        .await?;
    assert!(!status.chatgpt && status.claude_code);
    let routes = repository.inference_api_routes("owner").await?;
    assert_eq!(routes.len(), 1);
    let claude = &routes[0];
    assert_eq!(claude.catalog.model.id, "claude-code:claude-fixture");
    assert_eq!(claude.catalog.protocols, vec![Operation::Responses]);
    assert_eq!(claude.select_worker(&["other".into()], None), None);
    assert_eq!(claude.select_worker(&["bound".into()], None), Some("bound"));
    assert!(repository.inference_api_routes("other").await?.is_empty());

    let status = repository
        .set_inference_subscription("owner", Subscription::Chatgpt, true)
        .await?;
    assert!(status.chatgpt && status.claude_code);
    let model = "chatgpt:gpt-fixture";
    let mut routes = repository.inference_api_routes("owner").await?;
    routes.retain(|candidate| candidate.catalog.model.id == model);
    let pinned = repository
        .inference_chatgpt_conversation("owner", model, "fixture-thread", routes.clone())
        .await?
        .unwrap();
    assert_eq!(pinned.subscription_account(), Some("first"));
    routes.reverse();
    let pinned = repository
        .inference_chatgpt_conversation("owner", model, "fixture-thread", routes.clone())
        .await?
        .unwrap();
    assert_eq!(pinned.subscription_account(), Some("first"));
    routes.pop();
    assert!(
        repository
            .inference_chatgpt_conversation("owner", model, "fixture-thread", routes)
            .await?
            .is_none()
    );
    let status = repository
        .set_inference_subscription("owner", Subscription::Chatgpt, false)
        .await?;
    assert!(!status.chatgpt && status.claude_code);
    let routes = repository.inference_api_routes("owner").await?;
    assert_eq!(routes.len(), 1);
    assert_eq!(routes[0].catalog.model.id, "claude-code:claude-fixture");
    Ok(())
}
