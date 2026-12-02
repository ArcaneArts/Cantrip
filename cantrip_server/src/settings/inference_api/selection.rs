//! Durable account selection for every ingress on this Cantrip server.
use super::{Candidate, SettingsRepository};
use anyhow::Result;
use cantrip_inference_api::AccountHealth;
use serde_json::{Value, json};

const SWITCH_BASIS_POINTS: u64 = 200;

struct OptionState<'a> {
    provider: &'a str,
    health: AccountHealth,
}

fn choose<'a>(active: Option<&str>, options: &[OptionState<'a>], now_ms: i64) -> Option<&'a str> {
    let usable = |option: &&OptionState<'_>| {
        option
            .health
            .retry_after_ms
            .is_none_or(|after| after <= now_ms)
    };
    let low = |option: &OptionState<'_>| {
        option.health.current_limits(now_ms).any(|window| {
            window
                .remaining_basis_points()
                .is_some_and(|value| value < SWITCH_BASIS_POINTS)
        })
    };
    let current = options
        .iter()
        .find(|option| Some(option.provider) == active)
        .filter(usable);
    if let Some(current) = current {
        if !low(current) {
            return Some(current.provider);
        }
        if let Some(next) = options
            .iter()
            .filter(usable)
            .find(|option| option.provider != current.provider && !low(option))
        {
            return Some(next.provider);
        }
        return Some(current.provider);
    }

    options
        .iter()
        .filter(usable)
        .find(|option| !low(option))
        .or_else(|| options.iter().find(usable))
        .map(|option| option.provider)
}

impl SettingsRepository {
    pub(crate) async fn select_inference_api_account(
        &self,
        owner: &str,
        model: &str,
        candidates: Vec<Candidate>,
    ) -> Result<Option<Candidate>> {
        if candidates.is_empty() {
            return Ok(None);
        }
        let owner = owner.to_owned();
        let model = model.to_owned();
        self.database.transaction(move |tx| Box::pin(async move {
            tx.query(
                "INSERT INTO inference_api_active_accounts (owner_id,model_key)
                 VALUES ($1,$2) ON CONFLICT DO NOTHING",
                &[&owner,&model],
            ).await?;
            let active = tx.query(
                "SELECT provider_id FROM inference_api_active_accounts
                 WHERE owner_id=$1 AND model_key=$2 FOR UPDATE",
                &[&owner,&model],
            ).await?[0].get::<Option<String>>(0)?;
            let records = tx.query(
                "SELECT provider_id,connection_revision,observed_at_ms,retry_after_ms,rate_limits
                 FROM inference_api_account_health WHERE owner_id=$1 AND model_key=$2",
                &[&owner,&model],
            ).await?;
            let options = candidates.iter().map(|candidate| {
                let provider = candidate.provider_id();
                Ok(OptionState {
                    provider,
                    health: records.iter().find(|row| {
                        row.get::<String>(0).ok().as_deref() == Some(provider)
                            && row.get::<i32>(1).ok() == Some(candidate.connection_revision)
                    }).map(|row| -> Result<AccountHealth> {
                        Ok(AccountHealth {
                            observed_at_ms: row.get(2)?,
                            retry_after_ms: row.get(3)?,
                            rate_limits: serde_json::from_value(row.get::<Value>(4)?)?,
                        })
                    }).transpose()?.unwrap_or_default(),
                })
            }).collect::<Result<Vec<_>>>()?;
            let chosen = choose(active.as_deref(), &options, crate::auth::now().timestamp_millis());
            if chosen != active.as_deref() {
                tx.query(
                    "UPDATE inference_api_active_accounts SET provider_id=$3 WHERE owner_id=$1 AND model_key=$2",
                    &[&owner,&model,&chosen],
                ).await?;
            }
            let chosen = chosen.map(str::to_owned);
            Ok(candidates.into_iter().find(|candidate| Some(candidate.provider_id()) == chosen.as_deref()))
        })).await
    }

    pub(crate) async fn observe_inference_api_account(
        &self,
        owner: &str,
        candidate: &Candidate,
        health: &AccountHealth,
    ) -> Result<()> {
        self.database.query(
            "INSERT INTO inference_api_account_health (
                 owner_id,model_key,provider_id,connection_revision,observed_at_ms,retry_after_ms,rate_limits
             ) SELECT $1,$2,p.id,$4,$5,$6,$7 FROM model_providers p
             WHERE p.id=$3 AND p.owner_id=$1 AND p.connection_revision=$4
             ON CONFLICT (owner_id,model_key,provider_id) DO UPDATE SET
                 connection_revision=EXCLUDED.connection_revision,
                 observed_at_ms=EXCLUDED.observed_at_ms,
                 retry_after_ms=EXCLUDED.retry_after_ms,
                 rate_limits=EXCLUDED.rate_limits
             WHERE inference_api_account_health.connection_revision != EXCLUDED.connection_revision
                OR inference_api_account_health.observed_at_ms <= EXCLUDED.observed_at_ms",
            &[&owner,&candidate.catalog.model.id,&candidate.provider_id(),&candidate.connection_revision,
                &health.observed_at_ms,&health.retry_after_ms,&json!(health.rate_limits)],
        ).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cantrip_inference_api::{LimitKind, RateLimit};

    fn observed(provider: &str, remaining: u64, reset_at_ms: i64) -> OptionState<'_> {
        OptionState {
            provider,
            health: AccountHealth {
                observed_at_ms: 500,
                retry_after_ms: None,
                rate_limits: vec![RateLimit {
                    kind: LimitKind::Tokens,
                    limit: 1000,
                    remaining,
                    reset_at_ms,
                }],
            },
        }
    }

    #[test]
    fn selects_once_below_two_percent_and_ignores_expired_or_missing_usage() {
        let mut options = [observed("first", 20, 1000), observed("second", 100, 1000)];
        assert_eq!(choose(Some("first"), &options, 600), Some("first"));
        options[0].health.rate_limits[0].remaining = 19;
        assert_eq!(choose(Some("first"), &options, 600), Some("second"));
        assert_eq!(choose(Some("second"), &options, 600), Some("second"));
        assert_eq!(choose(Some("first"), &options, 1000), Some("first"));
        options[0].health.rate_limits.clear();
        assert_eq!(choose(Some("first"), &options, 600), Some("first"));
        options[0].health.retry_after_ms = Some(800);
        assert_eq!(choose(Some("first"), &options, 600), Some("second"));
    }

    #[tokio::test]
    async fn persistent_inference_routes_share_accounts_and_enforce_subscription_consent()
    -> Result<()> {
        use crate::database::Database;
        use cantrip_inference_api::Model;
        use std::sync::Arc;

        let root = tempfile::tempdir()?;
        let database = Arc::new(Database::pglite(root.path()).await?);
        crate::migrations::migrate(&database).await?;
        database
            .execute("INSERT INTO users(id,kind,role,status,display_name) VALUES ('owner','anonymous','owner','active','Fixture')")
            .await?;
        database
            .execute(
                "INSERT INTO model_providers(id,owner_id,name,kind,base_url) VALUES
             ('first','owner','First','openai-compatible','https://api.openai.com/v1'),
             ('second','owner','Second','openai-compatible','https://api.openai.com/v1')",
            )
            .await?;
        let candidate = |provider: &str| Candidate {
            catalog: Model::new("openai", "fixture").into(),
            runtime: json!({}),
            connection_revision: 1,
            provider_id: provider.into(),
            worker_scoped: false,
            observed_workers: Vec::new(),
        };
        let accounts = vec![candidate("first"), candidate("second")];
        let repository = SettingsRepository::new(database.clone());
        let model = &accounts[0].catalog.model.id;
        assert_eq!(
            repository
                .select_inference_api_account("owner", model, accounts.clone())
                .await?
                .unwrap()
                .provider_id(),
            "first"
        );
        let now = crate::auth::now().timestamp_millis();
        let mut low = observed("first", 19, now + 60_000).health;
        low.observed_at_ms = now;
        repository
            .observe_inference_api_account("owner", &accounts[0], &low)
            .await?;
        let selected =
            futures::future::try_join_all((0..8).map(|_| {
                repository.select_inference_api_account("owner", model, accounts.clone())
            }))
            .await?;
        assert!(
            selected
                .iter()
                .all(|choice| choice.as_ref().unwrap().provider_id() == "second")
        );
        let retained = SettingsRepository::new(database);
        assert_eq!(
            retained
                .select_inference_api_account("owner", model, accounts.clone())
                .await?
                .unwrap()
                .provider_id(),
            "second"
        );
        // PGlite can only open once per process, even after closing.
        super::super::subscriptions::verify_subscription_routes(&retained).await?;
        retained.database.close().await?;
        Ok(())
    }
}
