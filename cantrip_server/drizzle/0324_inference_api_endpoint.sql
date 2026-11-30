CREATE TABLE inference_api_endpoints (
    owner_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enabled boolean NOT NULL,
    verifier text UNIQUE NOT NULL,
    encrypted_key jsonb NOT NULL
);
