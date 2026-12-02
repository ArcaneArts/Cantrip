mod formats;

use std::{env, fs, io::Read, path::PathBuf, time::Duration};

use cantrip_cli::connection::CONNECTION_ENVIRONMENT_VARIABLE;
use cantrip_inference_api::{
    CODEX_CATALOG_PATH, Catalog, MAX_RESPONSE_BYTES, WORKER_ENDPOINT_FILE, WorkerEndpoint,
};
use clap::{Args, Subcommand};
use serde_json::{Value, json};
use url::{Host, Url};

const KEY_VARIABLE: &str = "CANTRIP_INFERENCE_API_KEY";
const LOCAL_PLACEHOLDER: &str = "cantrip-local";

#[derive(Debug, Subcommand)]
pub(crate) enum Command {
    /// Test the endpoint and list models and their known capabilities.
    Connect(Endpoint),
    /// Export a Cantrip provider for OpenCode.
    Opencode {
        #[command(flatten)]
        endpoint: Endpoint,
        /// Match the major version of the installed OpenCode client.
        #[arg(long, value_enum, default_value = "v2")]
        format: formats::OpenCodeFormat,
    },
    /// Export the Cantrip provider entry for Pi's models.json.
    Pi {
        #[command(flatten)]
        endpoint: Endpoint,
        /// Print a Pi extension that refreshes Cantrip models from the endpoint.
        #[arg(long)]
        live: bool,
    },
    /// Export a DeepSeek Harness Cordis profile patch.
    DeepseekHarness(Endpoint),
    /// Export a Claude Code Messages gateway and its model picker entries.
    ClaudeCode(Endpoint),
    /// Print a Codex provider configuration or its static catalog.
    Codex {
        #[command(flatten)]
        endpoint: Endpoint,
        /// Export ModelInfo JSON for Codex versions that require model_catalog_json.
        #[arg(long)]
        catalog: bool,
        /// Export a ChatGPT subscription profile with native OpenAI compaction.
        #[arg(long)]
        chatgpt: bool,
    },
}

#[derive(Debug, Args)]
pub(crate) struct Endpoint {
    /// Actual /v1 URL from Cantrip Settings. HTTPS is required for a remote endpoint.
    #[arg(long, conflicts_with = "worker_data_dir")]
    base_url: Option<Url>,
    /// Find the local Worker listener in this worker profile directory.
    #[arg(long)]
    worker_data_dir: Option<PathBuf>,
}

impl Endpoint {
    fn base_url(self) -> Result<Url, String> {
        if let Some(base) = self.base_url {
            return Ok(base);
        }
        let directory = self.worker_data_dir
            .or_else(|| env::var_os(CONNECTION_ENVIRONMENT_VARIABLE).and_then(|file| {
                PathBuf::from(file).parent().map(ToOwned::to_owned)
            }))
            .or_else(|| env::var_os("CANTRIP_WORKER_DATA_DIR").map(PathBuf::from))
            .ok_or("Use --worker-data-dir or copy the current Base URL from Cantrip Settings and pass --base-url.")?;
        let data = fs::read(directory.join(WORKER_ENDPOINT_FILE))
            .map_err(|_| "The worker has not published its inference listener in this profile.")?;
        let endpoint: WorkerEndpoint = serde_json::from_slice(&data)
            .map_err(|_| "The worker inference listener record is invalid.")?;
        Url::parse(&endpoint.base_url()).map_err(|_| "The worker inference URL is invalid.".into())
    }
}

pub(crate) fn run(command: Command, json_output: bool) -> Result<(), String> {
    let endpoint = match command {
        Command::Connect(endpoint) => endpoint,
        Command::Opencode { endpoint, format } => {
            let (base, catalog, local) = configuration_catalog(endpoint)?;
            return print_configuration(&formats::opencode(
                &catalog,
                base.as_str(),
                (!local).then_some(KEY_VARIABLE),
                format,
            ));
        }
        Command::Pi { endpoint, live } => {
            let (base, catalog, local) = configuration_catalog(endpoint)?;
            if live {
                let insertion = format!("{}", json!({"baseUrl":base.as_str(),"hosted":!local}));
                print!(
                    "{}",
                    include_str!("inference/pi-provider.ts").replace(
                        "/* CANTRIP_SETTINGS */ { baseUrl: \"\", hosted: false }",
                        &insertion,
                    )
                );
                return Ok(());
            }
            let key = if local {
                LOCAL_PLACEHOLDER.to_owned()
            } else {
                format!("${KEY_VARIABLE}")
            };
            return print_configuration(&formats::pi(&catalog, base.as_str(), &key));
        }
        Command::DeepseekHarness(endpoint) => {
            let (base, catalog, local) = configuration_catalog(endpoint)?;
            return print_configuration(&formats::deepseek_harness(
                &catalog,
                base.as_str(),
                (!local).then_some(KEY_VARIABLE),
            ));
        }
        Command::ClaudeCode(endpoint) => {
            let (base, catalog, local) = configuration_catalog(endpoint)?;
            let messages = base
                .join(cantrip_inference_api::anthropic::BASE_PATH)
                .map_err(|_| "The Messages endpoint URL is invalid.")?;
            return print_configuration(&formats::claude_code(&catalog, messages.as_str(), local));
        }
        Command::Codex {
            endpoint,
            catalog,
            chatgpt,
        } => {
            return codex_setup(endpoint, catalog, chatgpt, json_output);
        }
    };
    let base = endpoint.base_url()?;
    let (catalog, local) = connect(&base)?;
    if json_output {
        println!(
            "{}",
            json!({"baseUrl":base.as_str(),"credentialEnv":(!local).then_some(KEY_VARIABLE),"catalog":catalog})
        );
        return Ok(());
    }
    println!("Cantrip endpoint {base}");
    if local {
        println!("Use this URL from a tool running on this machine. No API key is required.");
    } else {
        println!("Use the Cantrip server API key with your tool's credential settings.");
    }
    if catalog.models.is_empty() {
        println!("Connected. No models are currently available.");
    }
    for model in catalog.models {
        let paths = model
            .protocols
            .iter()
            .map(|protocol| protocol.path())
            .collect::<Vec<_>>();
        let protocols = if paths.is_empty() {
            "Protocol support unknown".into()
        } else {
            paths.join(", ")
        };
        println!(
            "  {}  ·  {}  ·  {}",
            model.display_name, model.model.id, protocols
        );
    }
    Ok(())
}

fn configuration_catalog(endpoint: Endpoint) -> Result<(Url, Catalog, bool), String> {
    let mut base = endpoint.base_url()?;
    if base.path() == "/v1/" {
        base.set_path("/v1");
    }
    let (catalog, local) = connect(&base)?;
    Ok((base, catalog, local))
}

fn print_configuration(value: &Value) -> Result<(), String> {
    let output = serde_json::to_string_pretty(value)
        .map_err(|_| "Could not export the provider configuration.")?;
    println!("{output}");
    Ok(())
}

fn codex_setup(
    endpoint: Endpoint,
    export_catalog: bool,
    chatgpt: bool,
    json_output: bool,
) -> Result<(), String> {
    let mut base = endpoint.base_url()?;
    if base.path() == "/v1/" {
        base.set_path("/v1");
    }
    let path = if chatgpt {
        format!("{CODEX_CATALOG_PATH}?chatgpt=true")
    } else {
        CODEX_CATALOG_PATH.to_owned()
    };
    let (catalog, local) = fetch_catalog(&base, &path)?;
    let catalog: Value = serde_json::from_slice(&catalog)
        .map_err(|_| "The endpoint did not return a Codex model catalog.")?;
    let models = catalog["models"]
        .as_array()
        .ok_or("The endpoint did not return a Codex model catalog.")?;
    if export_catalog {
        println!(
            "{}",
            serde_json::to_string_pretty(&catalog)
                .map_err(|_| "Could not export the model catalog.")?
        );
        return Ok(());
    }
    let catalog_url = base
        .join(&path)
        .map_err(|_| "The Codex model catalog URL is invalid.")?;
    let (profile, name, compaction) = if chatgpt {
        ("cantrip-chatgpt", "Cantrip ChatGPT", "v2")
    } else {
        ("cantrip", "Cantrip", "unsupported")
    };
    let mut config = format!(
        "[model_providers.{profile}]
name = {name:?}
base_url = {:?}
model_catalog_url = {:?}
wire_api = \"responses\"
supports_websockets = false
requires_openai_auth = false
",
        base.as_str(),
        catalog_url.as_str(),
    );
    if local {
        config.push_str(
            "experimental_bearer_token = \"cantrip-local\"
",
        );
    } else {
        config.push_str(&format!(
            "env_key = {KEY_VARIABLE:?}
"
        ));
    }
    config.push_str(&format!(
        "
[model_providers.{profile}.capabilities]
remote_compaction = {compaction:?}

[profiles.{profile}]
model_provider = {profile:?}
web_search = \"disabled\"

[profiles.{profile}.features]
api_key_model_discovery = true
"
    ));
    if json_output {
        println!(
            "{}",
            json!({
                "baseUrl":base.as_str(), "catalogUrl":catalog_url.as_str(), "configuration":config,
                "eligibleModels":models.len(),"credentialEnv":(!local).then_some(KEY_VARIABLE)
            })
        );
    } else {
        if models.is_empty() {
            eprintln!("Connected. Cantrip currently has no models with known Responses support.");
        }
        print!("{config}");
    }
    Ok(())
}

fn connect(base: &Url) -> Result<(Catalog, bool), String> {
    let (bytes, local) = fetch_catalog(base, Catalog::PUBLIC_PATH)?;
    let catalog: Catalog = serde_json::from_slice(&bytes)
        .map_err(|_| "The endpoint did not return a Cantrip model catalog.")?;
    if !catalog.is_supported() {
        return Err("This version of the Cantrip model catalog is unsupported.".into());
    }
    Ok((catalog, local))
}

fn fetch_catalog(base: &Url, path: &str) -> Result<(Vec<u8>, bool), String> {
    let loopback = match base.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        Some(Host::Domain(name)) => name.eq_ignore_ascii_case("localhost"),
        None => false,
    };
    let local = base.scheme() == "http" && loopback;
    if (!local && base.scheme() != "https")
        || !base.username().is_empty()
        || base.password().is_some()
        || base.query().is_some()
        || base.fragment().is_some()
        || !matches!(base.path(), "/v1" | "/v1/")
    {
        return Err("Use an uncredentialed Cantrip /v1 loopback HTTP or HTTPS base URL.".into());
    }
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "Could not start the HTTP client.")?;
    let mut request = client.get(
        base.join(path)
            .map_err(|_| "The Cantrip catalog URL is invalid.")?,
    );
    if !local {
        let key = env::var(KEY_VARIABLE)
            .map_err(|_| format!("Provide the server API key in {KEY_VARIABLE}."))?;
        request = request.bearer_auth(key);
    }
    let response = request
        .send()
        .map_err(|_| "Could not reach the Cantrip endpoint.")?;
    if !response.status().is_success() {
        return Err(format!(
            "The Cantrip endpoint returned HTTP {}.",
            response.status().as_u16()
        ));
    }
    let mut bytes = Vec::new();
    response
        .take(MAX_RESPONSE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the Cantrip model catalog.")?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("The Cantrip model catalog exceeds the size limit.".into());
    }
    Ok((bytes, local))
}
