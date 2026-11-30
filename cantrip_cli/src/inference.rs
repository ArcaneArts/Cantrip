use std::{env, fs, io::Read, path::PathBuf, time::Duration};

use cantrip_cli::connection::CONNECTION_ENVIRONMENT_VARIABLE;
use cantrip_inference_api::{Catalog, MAX_RESPONSE_BYTES, WORKER_ENDPOINT_FILE, WorkerEndpoint};
use clap::{Args, Subcommand};
use serde_json::json;
use url::{Host, Url};

const KEY_VARIABLE: &str = "CANTRIP_INFERENCE_API_KEY";

#[derive(Debug, Subcommand)]
pub(crate) enum Command {
    /// Test the endpoint and list models and their known capabilities.
    Connect(Endpoint),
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
    let Command::Connect(endpoint) = command;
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

fn connect(base: &Url) -> Result<(Catalog, bool), String> {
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
        base.join(Catalog::PUBLIC_PATH)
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
    let catalog: Catalog = serde_json::from_slice(&bytes)
        .map_err(|_| "The endpoint did not return a Cantrip model catalog.")?;
    if !catalog.is_supported() {
        return Err("This version of the Cantrip model catalog is unsupported.".into());
    }
    Ok((catalog, local))
}
