CREATE TABLE inference_subscription_opt_ins (
    owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_kind text NOT NULL CHECK (provider_kind IN ('chatgpt', 'claude-code')),
    confirmed_at timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, provider_kind)
);
--> statement-breakpoint
CREATE TABLE inference_chatgpt_conversation_accounts (
    owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    model_key text NOT NULL,
    conversation_key text NOT NULL,
    account_id text NOT NULL,
    PRIMARY KEY (owner_id, model_key, conversation_key)
);
