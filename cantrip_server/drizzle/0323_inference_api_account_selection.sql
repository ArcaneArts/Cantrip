CREATE TABLE inference_api_active_accounts (
    owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    model_key text NOT NULL,
    provider_id text REFERENCES model_providers(id) ON DELETE SET NULL,
    PRIMARY KEY (owner_id, model_key)
);
--> statement-breakpoint
CREATE TABLE inference_api_account_health (
    owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    model_key text NOT NULL,
    provider_id text NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
    connection_revision integer NOT NULL,
    observed_at_ms bigint NOT NULL,
    retry_after_ms bigint,
    rate_limits jsonb NOT NULL,
    PRIMARY KEY (owner_id, model_key, provider_id)
);
