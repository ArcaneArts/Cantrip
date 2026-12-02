use super::repository::SettingsRepository;
use anyhow::Result;
use cantrip_inference_api::{
    CatalogModel, Model, Operation, chat_completions_contract, provider_family,
};
use serde_json::{Value, json};
use url::{Host, Url};

mod endpoint;
mod selection;
mod subscriptions;
pub(crate) use subscriptions::Subscription;

#[derive(Clone)]
pub(crate) struct Candidate {
    pub catalog: CatalogModel,
    pub runtime: Value,
    pub connection_revision: i32,
    provider_id: String,
    worker_scoped: bool,
    observed_workers: Vec<String>,
}

impl Candidate {
    pub(crate) fn provider_id(&self) -> &str {
        &self.provider_id
    }

    pub(crate) fn subscription_account(&self) -> Option<&str> {
        self.runtime["provider"]["accountId"].as_str()
    }

    pub(crate) fn select_worker<'a>(
        &self,
        connected: &'a [String],
        origin_worker: Option<&str>,
    ) -> Option<&'a str> {
        let eligible = |worker: &&String| {
            !self.worker_scoped
                || self.observed_workers.is_empty()
                || self.observed_workers.contains(worker)
        };
        let origin = connected
            .iter()
            .find(|worker| Some(worker.as_str()) == origin_worker)
            .filter(eligible);
        let observed = connected
            .iter()
            .filter(eligible)
            .find(|worker| self.observed_workers.contains(worker));
        origin
            .or(observed)
            .or_else(|| connected.iter().find(eligible))
            .map(String::as_str)
    }
}

pub(crate) fn external_model(provider: &Value, model: &str) -> Option<Model> {
    let url = Url::parse(provider["base_url"].as_str()?).ok()?;
    let family = provider_family(provider["kind"].as_str()?, &url)?;
    Some(Model::new(family, model))
}

fn worker_scoped(kind: &str, url: &Url) -> bool {
    kind != "openai-compatible"
        || match url.host() {
            Some(Host::Ipv4(ip)) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
            Some(Host::Ipv6(ip)) => {
                ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
            }
            Some(Host::Domain(host)) => {
                !host.contains('.') || host.ends_with(".local") || host.ends_with(".lan")
            }
            None => true,
        }
}

impl SettingsRepository {
    pub(crate) async fn inference_api_routes(&self, owner: &str) -> Result<Vec<Candidate>> {
        let rows = self.json_rows(
            "SELECT jsonb_build_object('route',to_jsonb(r),'provider',to_jsonb(p),'profile',to_jsonb(m),'catalog',to_jsonb(c),
              'accountId',a.id,'boundWorker',a.bound_worker_id,
              'observedWorkers', ARRAY(
                 SELECT DISTINCT a.worker_id FROM provider_model_availability a
                 JOIN provider_models c ON c.id=a.provider_model_id AND c.provider_id=p.id
                 WHERE (c.id=r.provider_model_id OR (r.provider_model_id IS NULL AND c.native_model_id=r.model_name))
                   AND a.worker_id IS NOT NULL AND a.state='available'
              ))
             FROM model_profiles m
             JOIN model_routes r ON r.model_id=m.id
             JOIN model_providers p ON p.id=r.provider_id AND p.owner_id=$1
             LEFT JOIN provider_models c ON c.provider_id=p.id
               AND (c.id=r.provider_model_id OR (r.provider_model_id IS NULL AND c.native_model_id=r.model_name))
             LEFT JOIN inference_subscription_opt_ins consent ON consent.owner_id=p.owner_id AND consent.provider_kind=p.kind
             LEFT JOIN model_provider_accounts a ON a.provider_id=p.id AND a.enabled AND consent.owner_id IS NOT NULL AND (
                 (p.kind='chatgpt' AND a.credential_state='signed-in' AND a.protected_credential IS NOT NULL)
                 OR (p.kind='claude-code' AND EXISTS (
                     SELECT 1 FROM model_provider_account_workers b
                     JOIN workers w ON w.id=b.worker_id AND w.owner_id=p.owner_id
                     WHERE b.account_id=a.id AND b.worker_id=a.bound_worker_id AND b.auth_state='signed-in'
                 ))
             ) AND NOT EXISTS (
                 SELECT 1 FROM provider_model_availability denied
                 WHERE denied.provider_model_id=c.id AND denied.provider_account_id=a.id
                   AND denied.state='unavailable'
             )
             WHERE m.owner_id=$1 AND m.operation='language' AND r.enabled
               AND (p.kind NOT IN ('chatgpt','claude-code') OR a.id IS NOT NULL)
             ORDER BY r.position, r.id, a.position, a.id",
            &[&owner],
        ).await?;

        Ok(rows.into_iter().filter_map(|row| {
            let (route, provider, profile) = (&row["route"], &row["provider"], &row["profile"]);
            let native = route["model_name"].as_str()?;
            let account = row["accountId"].as_str();
            let provider_id = provider["id"].as_str()?.to_owned();
            let kind = provider["kind"].as_str()?;
            let (model, worker_scoped, observed_workers) = if account.is_some() {
                let bound = row["boundWorker"].as_str().map(str::to_owned);
                (Model::new(kind, native), bound.is_some(), bound.into_iter().collect())
            } else {
                let url = Url::parse(provider["base_url"].as_str()?).ok()?;
                (
                    external_model(provider, native)?,
                    worker_scoped(kind, &url),
                    serde_json::from_value(row["observedWorkers"].clone()).ok()?,
                )
            };
            let connection_revision = i32::try_from(provider["connection_revision"].as_i64()?).ok()?;
            let runtime = json!({
                "routeId": route["id"],
                "modelId": profile["id"],
                "modelName": native,
                "adapter": route["operation_adapter"],
                "options": route["operation_options"],
                "provider": {
                    "id": provider["id"],
                    "kind": provider["kind"],
                    "accountId": account,
                    "boundWorkerId": row["boundWorker"],
                    "baseUrl": provider["base_url"],
                    "protectedApiKey": provider["protected_api_key"],
                    "maxConcurrentInference": provider["max_concurrent_inference"],
                    "inferenceConfigRevision": provider["inference_config_revision"],
                    "inferenceCatalogCreatedRevision": provider["inference_catalog_created_revision"]
                }
            });
            Some(Candidate {
                catalog: catalog_model(model, native, &row["catalog"]),
                runtime,
                connection_revision,
                provider_id,
                worker_scoped,
                observed_workers,
            })
        }).collect())
    }
}

/// A provider contract is evidence for the endpoint it exposes. Generic
/// compatible servers and version-dependent endpoints require model evidence.
fn catalog_model(model: Model, native: &str, metadata: &Value) -> CatalogModel {
    let name = metadata["display_name"]
        .as_str()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(native);
    let protocols = if matches!(model.owned_by.as_str(), "chatgpt" | "claude-code") {
        vec![Operation::Responses]
    } else if chat_completions_contract(&model.owned_by) {
        vec![Operation::ChatCompletions, Operation::Responses]
    } else {
        Vec::new()
    };
    let mut entry = CatalogModel::new(model, name.to_owned());
    entry.protocols = protocols;
    entry.context_window = metadata["context_window"]
        .as_u64()
        .filter(|tokens| *tokens > 0);
    entry.max_output_tokens = metadata["max_output_tokens"]
        .as_u64()
        .filter(|tokens| *tokens > 0);
    entry.supports_tools = if entry.model.owned_by == "claude-code" {
        Some(true) // The worker adapter exposes caller-executed function tools.
    } else {
        metadata["supports_tools"].as_bool()
    };
    entry.supports_vision = if entry.model.owned_by == "claude-code" {
        Some(false)
    } else {
        metadata["supports_vision"].as_bool()
    };
    entry.supports_reasoning = metadata["supports_reasoning"].as_bool();
    entry
}
