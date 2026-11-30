//! Stable server-endpoint credentials with separate verification and key reveal.
use super::SettingsRepository;
use crate::{auth::crypto::hash_secret, config::ServerConfig};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use cantrip_crypto::{Zeroizing, open_aes_gcm, seal_aes_gcm};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::{ErrorKind, Write},
};

const LOCAL_KEY_FILE: &str = "inference-endpoint-sealing-key";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Envelope {
    key_id: Option<String>,
    nonce: String,
    ciphertext: String,
}

fn local_key(config: &ServerConfig, create: bool) -> Result<Zeroizing<[u8; 32]>> {
    let path = config.data_directory.join(LOCAL_KEY_FILE);
    let read = || -> Result<Zeroizing<[u8; 32]>> {
        let bytes = Zeroizing::new(fs::read(&path)?);
        let key = bytes
            .as_slice()
            .try_into()
            .context("Invalid local inference sealing key")?;
        Ok(Zeroizing::new(key))
    };
    match read() {
        Ok(key) => return Ok(key),
        Err(error)
            if create
                && error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|error| error.kind() == ErrorKind::NotFound) => {}
        Err(error) => return Err(error),
    }
    fs::create_dir_all(&config.data_directory)?;
    let mut key = Zeroizing::new([0; 32]);
    getrandom::fill(key.as_mut()).context("Generate the local inference sealing key")?;
    let mut staged = tempfile::NamedTempFile::new_in(&config.data_directory)?;
    staged.write_all(key.as_ref())?;
    staged.as_file().sync_all()?;
    match staged.persist_noclobber(&path) {
        Ok(_) => Ok(key),
        Err(error) if error.error.kind() == ErrorKind::AlreadyExists => read(),
        Err(error) => Err(error.error.into()),
    }
}

fn key_for(config: &ServerConfig, id: Option<&str>, create: bool) -> Result<Zeroizing<[u8; 32]>> {
    match id {
        Some(id) => {
            let key = config
                .secret_encryption
                .as_ref()
                .and_then(|ring| ring.keys.iter().find(|key| key.id == id))
                .context("The inference key encryption key ID is unavailable")?;
            Ok(Zeroizing::new(key.key))
        }
        None => local_key(config, create),
    }
}

fn aad(server: &str, owner: &str) -> Vec<u8> {
    serde_json::to_vec(&["cantrip-inference-endpoint-key-v1", server, owner])
        .expect("serialize inference key context")
}

fn generate(config: &ServerConfig, server: &str, owner: &str) -> Result<(String, Value)> {
    let mut random = Zeroizing::new([0_u8; 48]);
    getrandom::fill(random.as_mut()).context("Generate an inference endpoint API key")?;
    let key = Zeroizing::new(URL_SAFE_NO_PAD.encode(random.as_ref()));
    let verifier = hash_secret(&key);
    let key_id = config
        .secret_encryption
        .as_ref()
        .map(|ring| ring.active_key_id.clone());
    let sealing_key = key_for(config, key_id.as_deref(), true)?;
    let mut nonce = [0_u8; 12];
    getrandom::fill(&mut nonce).context("Generate an inference key nonce")?;
    let ciphertext = seal_aes_gcm(
        sealing_key.as_ref(),
        &nonce,
        key.as_bytes(),
        &aad(server, owner),
    )?;
    let encrypted = serde_json::to_value(Envelope {
        key_id,
        nonce: URL_SAFE_NO_PAD.encode(nonce),
        ciphertext: URL_SAFE_NO_PAD.encode(ciphertext),
    })?;
    Ok((verifier, encrypted))
}

fn valid_key(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl SettingsRepository {
    pub(crate) async fn inference_endpoint_enabled(&self, owner: &str) -> Result<bool> {
        self.database
            .query(
                "SELECT enabled FROM inference_api_endpoints WHERE owner_id=$1",
                &[&owner],
            )
            .await?
            .first()
            .map(|row| row.get(0))
            .transpose()
            .map(|value| value.unwrap_or(false))
    }

    pub(crate) async fn set_inference_endpoint(
        &self,
        config: &ServerConfig,
        server: &str,
        owner: &str,
        enabled: bool,
    ) -> Result<bool> {
        let existing = self
            .database
            .query(
                "UPDATE inference_api_endpoints SET enabled=$2 WHERE owner_id=$1 RETURNING enabled",
                &[&owner, &enabled],
            )
            .await?;
        if !existing.is_empty() || !enabled {
            return Ok(enabled);
        }
        let (verifier, encrypted) = generate(config, server, owner)?;
        self.database.query(
            "INSERT INTO inference_api_endpoints(owner_id,enabled,verifier,encrypted_key) VALUES($1,true,$2,$3)
             ON CONFLICT(owner_id) DO UPDATE SET enabled=true",
            &[&owner,&verifier,&encrypted],
        ).await?;
        Ok(true)
    }

    pub(crate) async fn regenerate_inference_endpoint_key(
        &self,
        config: &ServerConfig,
        server: &str,
        owner: &str,
    ) -> Result<Option<bool>> {
        let (verifier, encrypted) = generate(config, server, owner)?;
        self.database.query(
            "UPDATE inference_api_endpoints SET verifier=$2,encrypted_key=$3 WHERE owner_id=$1 RETURNING enabled",
            &[&owner,&verifier,&encrypted],
        ).await?.first().map(|row| row.get(0)).transpose()
    }

    pub(crate) async fn reveal_inference_endpoint_key(
        &self,
        config: &ServerConfig,
        server: &str,
        owner: &str,
    ) -> Result<Option<Zeroizing<String>>> {
        let rows = self.database.query(
            "SELECT encrypted_key,verifier FROM inference_api_endpoints WHERE owner_id=$1 AND enabled",
            &[&owner],
        ).await?;
        let Some(row) = rows.first() else {
            return Ok(None);
        };
        let envelope: Envelope = serde_json::from_value(row.get(0)?)?;
        let verifier: String = row.get(1)?;
        let sealing_key = key_for(config, envelope.key_id.as_deref(), false)?;
        let secret = open_aes_gcm(
            sealing_key.as_ref(),
            &URL_SAFE_NO_PAD.decode(envelope.nonce)?,
            &URL_SAFE_NO_PAD.decode(envelope.ciphertext)?,
            &aad(server, owner),
        )?;
        let secret = std::str::from_utf8(&secret).context("Invalid decrypted inference key")?;
        ensure!(
            valid_key(secret) && hash_secret(secret) == verifier,
            "Invalid decrypted inference key"
        );
        Ok(Some(Zeroizing::new(secret.to_owned())))
    }

    pub(crate) async fn inference_endpoint_owner(&self, key: &str) -> Result<Option<String>> {
        if !valid_key(key) {
            return Ok(None);
        }
        let verifier = hash_secret(key);
        self.database
            .query(
                "SELECT e.owner_id FROM inference_api_endpoints e
             JOIN users u ON u.id=e.owner_id AND u.status='active'
             WHERE e.verifier=$1 AND e.enabled",
                &[&verifier],
            )
            .await?
            .first()
            .map(|row| row.get(0))
            .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inference_key_envelope_is_owner_and_server_bound() -> Result<()> {
        let root = tempfile::tempdir()?;
        let environment = cantrip_config::Environment::from([
            ("CANTRIP_AUTH_MODE".into(), "none".into()),
            (
                "CANTRIP_DATA_DIR".into(),
                root.path().to_string_lossy().into_owned(),
            ),
        ]);
        let config = ServerConfig::read(&environment, root.path())?;
        let (verifier, encrypted) = generate(&config, "server", "alice")?;
        let envelope: Envelope = serde_json::from_value(encrypted)?;
        let key = key_for(&config, envelope.key_id.as_deref(), false)?;
        let nonce = URL_SAFE_NO_PAD.decode(envelope.nonce)?;
        let ciphertext = URL_SAFE_NO_PAD.decode(envelope.ciphertext)?;
        let decoded = open_aes_gcm(key.as_ref(), &nonce, &ciphertext, &aad("server", "alice"))?;
        let secret = std::str::from_utf8(&decoded)?;
        assert!(valid_key(secret));
        assert!(hash_secret(secret) == verifier);
        assert!(open_aes_gcm(key.as_ref(), &nonce, &ciphertext, &aad("server", "bob")).is_err());
        assert!(
            open_aes_gcm(
                key.as_ref(),
                &nonce,
                &ciphertext,
                &aad("other-server", "alice")
            )
            .is_err()
        );
        Ok(())
    }
}
