use super::repository::SettingsRepository;
use anyhow::Result;
use cantrip_inference_api::{Model, provider_family};
use serde_json::{Value, json};
use url::Url;

pub(crate) fn external_model(provider: &Value, model: &str) -> Option<Model> {
    let url = Url::parse(provider["base_url"].as_str()?).ok()?;
    let family = provider_family(provider["kind"].as_str()?, &url)?;
    Some(Model::new(family, model))
}

impl SettingsRepository {
    pub(crate) async fn inference_api_routes(
        &self,
        owner: &str,
        worker: &str,
    ) -> Result<Vec<(Model, Value)>> {
        let rows = self.json_rows(
            "SELECT jsonb_build_object('route',to_jsonb(r),'provider',to_jsonb(p),'profile',to_jsonb(m))
             FROM model_profiles m
             JOIN model_routes r ON r.model_id=m.id
             JOIN model_providers p ON p.id=r.provider_id AND p.owner_id=$1
             WHERE m.owner_id=$1 AND m.operation='language' AND r.enabled
             ORDER BY EXISTS(
                 SELECT 1 FROM provider_model_availability a
                 JOIN provider_models c ON c.id=a.provider_model_id AND c.provider_id=p.id
                 WHERE (c.id=r.provider_model_id OR c.native_model_id=r.model_name)
                   AND a.worker_id=$2 AND a.state='available'
             ) DESC, r.position, r.id",
            &[&owner, &worker],
        ).await?;

        Ok(rows.into_iter().filter_map(|row| {
            let (route, provider, profile) = (&row["route"], &row["provider"], &row["profile"]);
            let native = route["model_name"].as_str()?;
            let model = external_model(provider, native)?;
            let runtime = json!({
                "routeId": route["id"],
                "modelId": profile["id"],
                "modelName": native,
                "adapter": route["operation_adapter"],
                "options": route["operation_options"],
                "provider": {
                    "id": provider["id"],
                    "kind": provider["kind"],
                    "baseUrl": provider["base_url"],
                    "protectedApiKey": provider["protected_api_key"],
                    "maxConcurrentInference": provider["max_concurrent_inference"],
                    "inferenceConfigRevision": provider["inference_config_revision"],
                    "inferenceCatalogCreatedRevision": provider["inference_catalog_created_revision"]
                }
            });
            Some((model, runtime))
        }).collect())
    }
}
