//! `harvest`: collect and DCAP-verify each cohort box's founding keys.
//!
//! ```text
//! seismic-tee node harvest tee/networks/devnet-3
//! ```
//!
//! A founding cohort boots identity-free: each box generates its summit
//! keypairs into tmpfs at boot, its custodian mints a candidate `root_key`,
//! and its attestation service serves `GET /v1/quote?nonce=…` → `{pubkeys,
//! candidate tx_io_pk@0, evidence}` on `:7879` until the box accepts its
//! config POST. Harvest is the step between provisioning and `assemble`: it
//! polls every box's harvest endpoint, fetches its three keys plus a TDX quote
//! over a fresh per-box nonce (`report_data` binds the nonce and all three
//! keys, so a quote replayed from an earlier harvest can't satisfy it),
//! DCAP-verifies each quote against the network's intended image
//! measurements, and archives the verified facts under `inputs/harvest/` — the
//! provenance `assemble` pins the founding validator set and the founding
//! `tx_io_pk@0` from.
//!
//! Verification here is load-bearing, not hygiene: consensus membership is
//! gated by whose pubkeys enter the genesis validator set, and founding keys
//! bypass the deposit contract's admission path — so the harvest is the one
//! moment TEE residency can be checked before the set is pinned. The check is
//! the enclave's verify-quote library, against the policy promoted from
//! `inputs/measurements.json` by the same admission compiler `assemble` uses.
//! It is purely preventive: future users and joiners re-run the same
//! verification against the archive rather than trust this run's verdict.
//! Each archived record is a complete input to that check, which
//! `seismic-tee verify-founding` replays over the whole committed
//! directory.
//!
//! The archived file is the verifier's own document, written verbatim: the
//! record beside everything the verdict rested on — the DCAP collateral the
//! verifier consumed, the instant it judged at, digests of the trust anchors
//! it judged with, and its report. Intel's TCB Info, QE Identity and both
//! CRLs carry `nextUpdate` on a roughly 30-day cadence, so without that
//! bundle a founding quote stops being re-verifiable about a month after the
//! founding. The document shape is the verifier's and frozen: it is what the
//! verifier reads back.
//!
//! Any anomaly burns the whole harvest: a quote window already closed (HTTP
//! 410 — the box accepted a config POST), a failed verification, or a cohort
//! whose size doesn't match the authored withdrawal credentials all abort the
//! run and write nothing. A harvested key is trustworthy only if the same box
//! later accepts the real configure cleanly — never retry around a burned
//! harvest; re-found instead (`pulumi destroy` + fresh `up`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use anyhow::{Context as _, bail};
use clap::Args;
use seismic_crypto::pq::{Kem, TxKem};
use seismic_measurement_admission::promote_measurements;
use seismic_tee_common::founding::{is_bare_hex, load_founder_credentials};
use seismic_tee_common::network_dir::INPUTS_DIRNAME;
use seismic_tee_common::{Descriptors, NetworkDir, NodeDescriptor, http, next_step};
use seismic_tee_context::{DirArgs, load_nodes};
use seismic_verify_quote::{HarvestRecord, SeismicMeasurementPolicy, verify_harvest};
use serde_json::{Value, json};

use crate::verify::DEFAULT_ATTESTATION_TYPE;

/// Harvest-endpoint polling. The attestation service serves it from boot —
/// well before the config POST — so an unreachable box is normally just still
/// booting; same cadence as the other cohort gathers (bootnodes, genesis).
pub const POLL_INTERVAL: Duration = Duration::from_secs(5);
pub const HARVEST_TIMEOUT: Duration = Duration::from_secs(15 * 60);
pub const WAIT_LOG_INTERVAL: Duration = Duration::from_secs(30);

/// One cohort box: its node name (its key in the descriptor map, and its
/// filename in `inputs/harvest/`), where its harvest endpoint is, and the
/// fresh 32-byte nonce minted for this run's quote request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HarvestTarget {
    pub name: String,
    /// `http://<ip>:7879`, or wherever the harvest endpoint answers.
    pub harvest_url: String,
    pub nonce: [u8; 32],
}

impl HarvestTarget {
    /// A target for one descriptor, with a nonce minted here and never handed
    /// to anyone but the box, so its quote can only answer this request.
    pub fn new(name: &str, descriptor: &NodeDescriptor) -> Self {
        Self {
            name: name.to_string(),
            harvest_url: descriptor.harvest_url(),
            nonce: rand::random(),
        }
    }

    fn nonce_hex(&self) -> String {
        hex::encode(self.nonce)
    }
}

/// What a box served: the pubkeys in summit's keystore wire spelling, its
/// candidate's `tx_io_pk@0` as a KEM key, all bare lowercase hex, and
/// the evidence, verbatim.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quote {
    pub node_public_key: String,
    pub consensus_public_key: String,
    pub candidate_tx_io_public_key: String,
    pub evidence: Value,
}

/// Why one quote fetch did not produce a quote.
#[derive(Debug)]
pub enum FetchError {
    /// HTTP 410: the box already took a config POST. Burns the harvest.
    WindowClosed(String),
    /// Any other 4xx: not a boot-tail condition. Burns the harvest.
    Rejected(u16, String),
    /// A malformed response body: retrying can't fix an endpoint serving the
    /// wrong shape. Burns the harvest.
    Malformed(String),
    /// No connection: the normal boot tail, retried.
    Unreachable(String),
    /// Connected, but a 5xx or no full answer in time: the box is up and its
    /// keys or candidate are not written yet, or its quote is queued behind
    /// another's — retried.
    NotReady(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::WindowClosed(url) => write!(f, "HTTP 410 from {url}: it took a config POST"),
            Self::Rejected(status, url) => write!(f, "HTTP {status} from {url}"),
            Self::Malformed(message) | Self::Unreachable(message) | Self::NotReady(message) => {
                f.write_str(message)
            }
        }
    }
}

/// Fetch one box's `{pubkeys, evidence}` from its harvest endpoint.
pub async fn fetch_quote(
    client: &reqwest::Client,
    target: &HarvestTarget,
) -> Result<Quote, FetchError> {
    let url = format!("{}/v1/quote", target.harvest_url);
    let response = client
        .get(&url)
        .query(&[("nonce", target.nonce_hex())])
        .send()
        .await
        .map_err(|e| {
            if e.is_connect() {
                FetchError::Unreachable(e.to_string())
            } else {
                FetchError::NotReady(e.to_string())
            }
        })?;
    let status = response.status();
    if status.as_u16() == 410 {
        return Err(FetchError::WindowClosed(url));
    }
    if status.is_client_error() {
        return Err(FetchError::Rejected(status.as_u16(), url));
    }
    if !status.is_success() {
        return Err(FetchError::NotReady(format!(
            "HTTP {} from {url}",
            status.as_u16()
        )));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|e| FetchError::Malformed(format!("{url}: response is not JSON: {e}")))?;
    let Some(object) = body.as_object() else {
        return Err(FetchError::Malformed(format!(
            "{url}: expected a JSON object, got {body}"
        )));
    };
    let key = |name: &str, nbytes: usize| -> Result<String, FetchError> {
        match object.get(name).and_then(Value::as_str) {
            Some(value) if is_bare_hex(value, nbytes) => Ok(value.to_string()),
            other => Err(FetchError::Malformed(format!(
                "{url}: {name} is not {} lowercase hex chars: {}",
                2 * nbytes,
                other.map_or_else(|| "absent".to_string(), |v| format!("{v:?}")),
            ))),
        }
    };
    let node_public_key = key("node_public_key", 32)?;
    let consensus_public_key = key("consensus_public_key", 48)?;
    // Held to the KEM's own key width, as the two keys above are to theirs:
    // no other width can be the candidate a manifest pins (tdx-init refuses
    // such a pin), and everything downstream of here may assume it. The
    // refusal counts the value rather than quoting it: a key is kilobytes.
    let candidate_tx_io_public_key = match object
        .get("candidate_tx_io_public_key")
        .and_then(Value::as_str)
    {
        Some(value) if is_bare_hex(value, TxKem::ENCAPSULATION_KEY_LEN) => value.to_string(),
        other => {
            return Err(FetchError::Malformed(format!(
                "{url}: candidate_tx_io_public_key is not {} lowercase hex chars: {}",
                2 * TxKem::ENCAPSULATION_KEY_LEN,
                other.map_or_else(
                    || "absent".to_string(),
                    |v| format!("a string of {}", v.len())
                ),
            )));
        }
    };
    let Some(evidence) = object.get("evidence").filter(|e| e.is_object()) else {
        return Err(FetchError::Malformed(format!(
            "{url}: response carries no evidence object"
        )));
    };
    Ok(Quote {
        node_public_key,
        consensus_public_key,
        candidate_tx_io_public_key,
        evidence: evidence.clone(),
    })
}

/// Poll every target's harvest endpoint until each serves its quote, or
/// `timeout`.
///
/// Round-robin like the other cohort gathers, so a slow box doesn't serialize
/// behind the others. Transport errors and 5xx are the normal boot tail —
/// retried until the deadline, then aborted with a per-box report. A closed
/// quote window (410) or any other 4xx burns the harvest immediately: waiting
/// can't fix a box that already took its config POST, or an endpoint that
/// rejects well-formed requests.
pub async fn collect_quotes(
    client: &reqwest::Client,
    targets: &[HarvestTarget],
    timeout: Duration,
    interval: Duration,
) -> anyhow::Result<BTreeMap<String, Quote>> {
    let mut quotes = BTreeMap::new();
    let mut last_error: BTreeMap<String, String> = BTreeMap::new();
    let started = Instant::now();
    let deadline = started + timeout;
    let mut next_log = started;
    loop {
        for target in targets {
            if quotes.contains_key(&target.name) {
                continue;
            }
            match fetch_quote(client, target).await {
                Ok(quote) => {
                    println!("  ✓ {}: pubkeys + quote harvested", target.name);
                    quotes.insert(target.name.clone(), quote);
                }
                Err(FetchError::WindowClosed(_)) => bail!(
                    "{}: quote window closed (HTTP 410) — the box already accepted a config POST, \
                     so its founding keys are not harvestable. The harvest is burned: re-found \
                     (`pulumi destroy` + fresh `up`) rather than retrying around it.",
                    target.name
                ),
                Err(FetchError::Rejected(status, url)) => bail!(
                    "{}: the harvest endpoint rejected the quote request (HTTP {status} from \
                     {url}) — not a boot-tail condition; check that the image and this CLI \
                     agree on the harvest API.",
                    target.name
                ),
                Err(FetchError::Malformed(message)) => bail!("{}: {message}", target.name),
                Err(FetchError::Unreachable(message) | FetchError::NotReady(message)) => {
                    last_error.insert(target.name.clone(), message);
                }
            }
        }
        let pending: Vec<&str> = targets
            .iter()
            .filter(|t| !quotes.contains_key(&t.name))
            .map(|t| t.name.as_str())
            .collect();
        if pending.is_empty() {
            return Ok(quotes);
        }
        let now = Instant::now();
        if now >= deadline {
            let listing: Vec<String> = pending
                .iter()
                .map(|name| {
                    format!(
                        "  ✗ {name}: {}",
                        last_error
                            .get(*name)
                            .map_or("never answered", String::as_str)
                    )
                })
                .collect();
            bail!(
                "{} box(es) never served a founding quote after {}s (harvest endpoint not \
                 up?):\n{}",
                pending.len(),
                timeout.as_secs(),
                listing.join("\n")
            );
        }
        if now >= next_log {
            println!(
                "waiting for founding quotes ({}s elapsed, {}s until timeout): {}",
                now.duration_since(started).as_secs(),
                deadline.saturating_duration_since(now).as_secs(),
                pending.join(", ")
            );
            next_log = now + WAIT_LOG_INTERVAL;
        }
        tokio::time::sleep(interval).await;
    }
}

/// Abort if two boxes served the same key.
///
/// Summit's genesis keys validator accounts by node pubkey, so a repeated key
/// silently collapses the set; two boxes holding the same consensus key is
/// accidental-equivocation material; and two boxes with the same candidate
/// would both keep the pinned `root_key`. Either way the cohort is not the N
/// distinct founders being pinned: burn.
pub fn assert_unique_keys(quotes: &BTreeMap<String, Quote>) -> anyhow::Result<()> {
    for (field, key_of) in [
        (
            "node_public_key",
            (|q: &Quote| q.node_public_key.as_str()) as fn(&Quote) -> &str,
        ),
        ("consensus_public_key", |q: &Quote| {
            q.consensus_public_key.as_str()
        }),
        ("candidate_tx_io_public_key", |q: &Quote| {
            q.candidate_tx_io_public_key.as_str()
        }),
    ] {
        let mut seen: BTreeMap<&str, &str> = BTreeMap::new();
        for (name, quote) in quotes {
            let key = key_of(quote);
            if let Some(first) = seen.get(key) {
                bail!(
                    "{first} and {name} served the same {field} ({key}); the cohort is not the \
                     distinct founder set being pinned. The harvest is burned: re-found."
                );
            }
            seen.insert(key, name);
        }
    }
    Ok(())
}

/// One box's harvest record: the nonce this run minted, the keys its harvest
/// endpoint served, and the evidence whose `report_data` binds all four.
///
/// The verifier's input. The archive it renders carries these same five
/// fields beside the verdict's provenance, so the document a later reader
/// re-verifies is the one the verifier passed.
pub fn build_record(target: &HarvestTarget, quote: &Quote) -> Value {
    json!({
        "harvest_nonce": target.nonce_hex(),
        "node_public_key": quote.node_public_key,
        "consensus_public_key": quote.consensus_public_key,
        "candidate_tx_io_public_key": quote.candidate_tx_io_public_key,
        "evidence": quote.evidence,
    })
}

/// DCAP-verify one harvest record, live, against `policy`. Returns the
/// founding archive document the verifier rendered for it: the record, the
/// bundle the verdict depended on, and the verifier's report. A failure burns
/// the harvest: a founding key whose quote doesn't verify must never reach
/// `assemble`.
pub async fn verify_record(
    name: &str,
    record: &Value,
    policy: &SeismicMeasurementPolicy,
    pccs_url: Option<&str>,
) -> anyhow::Result<String> {
    verify_quote(record, policy, pccs_url).await.map_err(|error| {
        anyhow::anyhow!(
            "{name}: quote verification failed:\n{error:?}\nThe harvest is burned: re-found rather \
             than retrying around it."
        )
    })
}

/// [`verify_record`]'s check, with the verifier's own error: `configure`
/// re-runs it on the pinned box before founding from it.
pub async fn verify_quote(
    record: &Value,
    policy: &SeismicMeasurementPolicy,
    pccs_url: Option<&str>,
) -> anyhow::Result<String> {
    let record: HarvestRecord =
        serde_json::from_value(record.clone()).context("the harvest record does not parse")?;
    let verified = verify_harvest(record, policy.clone(), pccs_url.map(str::to_string)).await?;
    // The verifier is the only component that knows which bundle it used; it
    // renders the archive document and reads it back before handing it over,
    // so a document that cannot be replayed fails here.
    verified.archive_document()
}

/// Refuse to clobber an existing harvest unless `--force`.
///
/// The archive is founding provenance — the nonces it holds are what make the
/// archived quotes re-verifiable — so replacing it is a deliberate re-harvest,
/// not a default.
pub fn check_overwrite(dir: &NetworkDir, names: &[String], force: bool) -> anyhow::Result<()> {
    let existing: Vec<&str> = names
        .iter()
        .filter(|name| dir.harvest_record(name).exists())
        .map(String::as_str)
        .collect();
    if !existing.is_empty() && !force {
        bail!(
            "refusing to overwrite existing harvest file(s) in {}: {} — pass --force for a fresh \
             harvest (new nonces; the archived provenance is replaced)",
            dir.harvest().display(),
            existing.join(", ")
        );
    }
    Ok(())
}

/// Write the archive, one document per box, verbatim as the verifier rendered
/// it: what is archived is what was verified. Returns the paths written.
///
/// Written only after every box passed, so a burned harvest leaves nothing
/// behind.
pub fn save_harvest(
    dir: &NetworkDir,
    archives: &BTreeMap<String, String>,
) -> anyhow::Result<Vec<PathBuf>> {
    std::fs::create_dir_all(dir.harvest())
        .with_context(|| format!("creating {}", dir.harvest().display()))?;
    let mut written = Vec::with_capacity(archives.len());
    for (name, document) in archives {
        let path = dir.harvest_record(name);
        std::fs::write(&path, document).with_context(|| format!("writing {}", path.display()))?;
        written.push(path);
    }
    Ok(written)
}

/// The cohort as harvest targets, one per descriptor, in node-name order.
pub fn targets(descriptors: &Descriptors) -> Vec<HarvestTarget> {
    descriptors
        .iter()
        .map(|(name, descriptor)| HarvestTarget::new(name, descriptor))
        .collect()
}

/// Count the authored credentials against the live cohort, before any quote
/// is fetched, so the fix costs nothing: `assemble` pairs the i-th address
/// with the i-th box in node-name order, so a mismatch would leave a box
/// unpinnable or pin a set other than the one the founders authored for.
pub fn check_founders(dir: &NetworkDir, cohort: &[String]) -> anyhow::Result<()> {
    let founders = load_founder_credentials(&dir.founders())?;
    if founders.len() != cohort.len() {
        bail!(
            "{} carries {} withdrawal credential(s) but the cohort has {} box(es) ({}) — author \
             one address per founding node",
            dir.founders().display(),
            founders.len(),
            cohort.len(),
            cohort.join(", ")
        );
    }
    Ok(())
}

#[derive(Debug, Args)]
pub struct HarvestArgs {
    /// Network directory (from `init`): reads the authored
    /// inputs/founder-withdrawal-credentials.json and
    /// inputs/measurements.json, and writes the harvested facts to
    /// inputs/harvest/. Omit it to use the current context's network.
    #[command(flatten)]
    pub dir: DirArgs,

    /// Cohort's node table: `pulumi stack output nodes --json`, i.e.
    /// {<name>: {public_ip, fqdn}, …} — every node in it is harvested. Omit
    /// it to use the current context's network.
    #[arg(long, value_name = "FILE")]
    pub node: Option<PathBuf>,

    /// Platform of inputs/measurements.json when it is a raw measurements
    /// file stamped with none. The policy `init` writes is a record list
    /// naming its platform per record, and passes through unchanged.
    #[arg(long, value_name = "TYPE", default_value = DEFAULT_ATTESTATION_TYPE)]
    pub attestation_type: String,

    /// PCCS URL for DCAP collateral, instead of the verifier's default
    /// provider.
    #[arg(long, value_name = "URL")]
    pub pccs_url: Option<String>,

    /// Overwrite existing harvest file(s) — a fresh harvest with new nonces,
    /// replacing the archived provenance.
    #[arg(long)]
    pub force: bool,
}

pub async fn run(args: HarvestArgs, config: Option<&Path>) -> anyhow::Result<ExitCode> {
    let root = args.dir.load(config)?;
    if !root.is_dir() {
        bail!("network directory not found: {}", root.display());
    }
    let root =
        std::path::absolute(&root).with_context(|| format!("resolving {}", root.display()))?;
    let dir = NetworkDir::new(root);
    let measurements = dir.input_measurements();
    if !measurements.is_file() {
        bail!(
            "{} not found — authored inputs live under {INPUTS_DIRNAME}/; scaffold them with `init`",
            measurements.display()
        );
    }
    if !dir.founders().is_file() {
        bail!(
            "{} not found — author it as a JSON array of the founders' withdrawal credentials \
             (0x-prefixed addresses), one per founding node",
            dir.founders().display()
        );
    }
    // The cohort is the node table, whole: its keys are the harvest's node
    // names (the inputs/harvest/ filenames, and the order the authored
    // withdrawal credentials pair against), unique by construction.
    let descriptors = load_nodes(args.node.as_deref(), &args.dir.context, config, "--node")?;
    let targets = targets(&descriptors);
    let names: Vec<String> = targets.iter().map(|t| t.name.clone()).collect();
    check_founders(&dir, &names)?;
    check_overwrite(&dir, &names, args.force)?;

    // Promote the policy before touching the cohort: a rejected measurements
    // file must fail while the fix still costs nothing.
    let raw = std::fs::read(&measurements)
        .with_context(|| format!("reading {}", measurements.display()))?;
    let policy_bytes = promote_measurements(&raw, None, Some(&args.attestation_type))
        .with_context(|| format!("{}", measurements.display()))?;
    let policy = SeismicMeasurementPolicy::from_json_bytes(&policy_bytes)
        .context("loading the promoted measurement policy")?;

    println!("Harvesting founding keys from {} box(es)...", targets.len());
    let client = http::client()?;
    let quotes = collect_quotes(&client, &targets, HARVEST_TIMEOUT, POLL_INTERVAL).await?;
    assert_unique_keys(&quotes)?;

    // Collateral fetches go over TLS; see `node verify` for why the provider
    // is chosen here.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let mut archives = BTreeMap::new();
    for target in &targets {
        let record = build_record(target, &quotes[&target.name]);
        let document =
            verify_record(&target.name, &record, &policy, args.pccs_url.as_deref()).await?;
        println!(
            "  ✓ {}: quote DCAP-verified against the policy",
            target.name
        );
        archives.insert(target.name.clone(), document);
    }

    for path in save_harvest(&dir, &archives)? {
        println!("wrote {}", path.display());
    }
    println!(
        "Harvest complete: {} founding box(es) verified and archived under {}",
        archives.len(),
        dir.harvest().display()
    );
    next_step::print(
        "",
        &[format!(
            "seismic-tee network assemble{}",
            args.dir.as_args()
        )],
    );
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use seismic_tee_common::test_support::{
        FIXTURE_FOUNDING_TX_IO_PK, FakeServer, azure_evidence, no_attestation_evidence, refused_url,
    };

    use super::*;

    const NODE_KEY: &str = "abababababababababababababababababababababababababababababababab";
    /// A real encapsulation key: the candidate is held to that width.
    const CANDIDATE_TX_IO_PUBLIC_KEY: &str = FIXTURE_FOUNDING_TX_IO_PK;
    /// A policy the verifier parses: the committed fixture devnet's.
    const FIXTURE_POLICY: &[u8] =
        include_bytes!("../../../networks/fixture-devnet/measurement-policy-bootstrap.json");

    fn consensus_key() -> String {
        "cd".repeat(48)
    }

    fn quote_body(node_key: &str, consensus_key: &str) -> String {
        json!({
            "node_public_key": node_key,
            "consensus_public_key": consensus_key,
            "candidate_tx_io_public_key": CANDIDATE_TX_IO_PUBLIC_KEY,
            "evidence": azure_evidence(),
        })
        .to_string()
    }

    fn target(name: &str, harvest_url: &str) -> HarvestTarget {
        HarvestTarget {
            name: name.to_string(),
            harvest_url: harvest_url.to_string(),
            nonce: [0x11; 32],
        }
    }

    fn quote() -> Quote {
        Quote {
            node_public_key: NODE_KEY.to_string(),
            consensus_public_key: consensus_key(),
            candidate_tx_io_public_key: CANDIDATE_TX_IO_PUBLIC_KEY.to_string(),
            evidence: azure_evidence(),
        }
    }

    /// The request carries this run's nonce; the answer is the four fields.
    #[tokio::test]
    async fn fetch_quote_passes_the_nonce_and_reads_the_quote() {
        let server = FakeServer::serve(vec![(200, quote_body(NODE_KEY, &consensus_key()))]);
        let client = http::client().unwrap();
        let fetched = fetch_quote(&client, &target("node-1", &server.url))
            .await
            .unwrap();
        assert_eq!(fetched, quote());

        let requests = server.requests();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].method, "GET");
        assert_eq!(
            requests[0].path,
            format!("/v1/quote?nonce={}", "11".repeat(32))
        );
    }

    /// 410 is a closed window and burns; another 4xx is a rejection and burns;
    /// a 5xx, a dropped connection and no connection are retried; a malformed
    /// body burns.
    #[tokio::test]
    async fn fetch_quote_sorts_failures_by_what_waiting_could_fix() {
        let client = http::client().unwrap();

        let server = FakeServer::serve(vec![(410, "gone".to_string())]);
        assert!(matches!(
            fetch_quote(&client, &target("n", &server.url)).await,
            Err(FetchError::WindowClosed(_))
        ));

        let server = FakeServer::serve(vec![(400, "bad nonce".to_string())]);
        assert!(matches!(
            fetch_quote(&client, &target("n", &server.url)).await,
            Err(FetchError::Rejected(400, _))
        ));

        let server = FakeServer::serve(vec![(503, "not yet".to_string())]);
        assert!(matches!(
            fetch_quote(&client, &target("n", &server.url)).await,
            Err(FetchError::NotReady(_))
        ));
        assert!(matches!(
            fetch_quote(&client, &target("n", &refused_url())).await,
            Err(FetchError::Unreachable(_))
        ));

        // A box that took the connection is up, whatever became of the
        // request: a quote timing out behind another lands here too.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || drop(listener.accept()));
        assert!(matches!(
            fetch_quote(&client, &target("n", &url)).await,
            Err(FetchError::NotReady(_))
        ));

        for body in [
            quote_body(&NODE_KEY.to_uppercase(), &consensus_key()),
            quote_body(NODE_KEY, "cd"),
            json!({"node_public_key": NODE_KEY, "consensus_public_key": consensus_key()})
                .to_string(),
            // An image older than the binding this CLI verifies serves no
            // candidate.
            json!({
                "node_public_key": NODE_KEY,
                "consensus_public_key": consensus_key(),
                "evidence": azure_evidence(),
            })
            .to_string(),
            "[]".to_string(),
        ] {
            let server = FakeServer::serve(vec![(200, body.clone())]);
            assert!(
                matches!(
                    fetch_quote(&client, &target("n", &server.url)).await,
                    Err(FetchError::Malformed(_))
                ),
                "{body}"
            );
        }
    }

    /// The candidate is an encapsulation key or the answer is malformed: a
    /// pre-KEM compressed point, a stub and an off-by-one width are all
    /// refused at the door, so nothing downstream meets a key of another
    /// width.
    #[tokio::test]
    async fn fetch_quote_holds_the_candidate_to_the_kem_key_width() {
        let client = http::client().unwrap();
        let width = TxKem::ENCAPSULATION_KEY_LEN;
        assert_eq!(CANDIDATE_TX_IO_PUBLIC_KEY.len(), 2 * width);

        for candidate in [
            "ab".to_string(),
            format!("02{}", "ef".repeat(32)),
            "ef".repeat(width - 1),
            "ef".repeat(width + 1),
            String::new(),
        ] {
            let body = json!({
                "node_public_key": NODE_KEY,
                "consensus_public_key": consensus_key(),
                "candidate_tx_io_public_key": candidate,
                "evidence": azure_evidence(),
            })
            .to_string();
            let server = FakeServer::serve(vec![(200, body)]);
            let err = match fetch_quote(&client, &target("n", &server.url)).await {
                Err(FetchError::Malformed(message)) => message,
                other => panic!("a {}-char candidate: {other:?}", candidate.len()),
            };
            assert!(err.contains("candidate_tx_io_public_key"), "{err}");
            assert!(
                err.contains(&format!(
                    "not {} lowercase hex chars: a string of {}",
                    2 * width,
                    candidate.len()
                )),
                "{err}"
            );
        }
    }

    /// A still-booting box is retried until it answers; a box that never does
    /// is listed at the deadline, and only it.
    #[tokio::test]
    async fn collect_quotes_retries_the_boot_tail_and_lists_the_stuck() {
        let client = http::client().unwrap();
        let late = FakeServer::serve_after(
            Duration::from_millis(200),
            vec![(200, quote_body(NODE_KEY, &consensus_key()))],
        );
        let quotes = collect_quotes(
            &client,
            &[target("node-1", &late.url)],
            Duration::from_secs(10),
            Duration::from_millis(20),
        )
        .await
        .unwrap();
        assert_eq!(quotes["node-1"], quote());

        let up = FakeServer::serve(vec![(200, quote_body(NODE_KEY, &consensus_key()))]);
        let err = collect_quotes(
            &client,
            &[target("node-1", &up.url), target("node-2", &refused_url())],
            Duration::from_millis(100),
            Duration::from_millis(20),
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(
            err.contains("1 box(es) never served a founding quote"),
            "{err}"
        );
        assert!(err.contains("✗ node-2"), "{err}");
        assert!(!err.contains("✗ node-1"), "{err}");
    }

    #[tokio::test]
    async fn a_closed_window_or_a_rejection_burns_the_harvest_at_once() {
        let client = http::client().unwrap();
        let server = FakeServer::serve(vec![(410, "gone".to_string())]);
        let err = collect_quotes(
            &client,
            &[target("node-1", &server.url)],
            Duration::from_secs(10),
            Duration::from_millis(20),
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(err.contains("node-1: quote window closed"), "{err}");
        assert!(err.contains("burned"), "{err}");

        let server = FakeServer::serve(vec![(404, "no".to_string())]);
        let err = collect_quotes(
            &client,
            &[target("node-1", &server.url)],
            Duration::from_secs(10),
            Duration::from_millis(20),
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(
            err.contains("harvest endpoint rejected the quote request"),
            "{err}"
        );
        assert!(err.contains("HTTP 404"), "{err}");
    }

    #[test]
    fn repeated_keys_burn() {
        let mut quotes = BTreeMap::new();
        quotes.insert("node-1".to_string(), quote());
        quotes.insert(
            "node-2".to_string(),
            Quote {
                node_public_key: "ef".repeat(32),
                consensus_public_key: "12".repeat(48),
                candidate_tx_io_public_key: format!("03{}", "56".repeat(32)),
                ..quote()
            },
        );
        assert_unique_keys(&quotes).unwrap();

        quotes.insert("node-3".to_string(), quote());
        let err = assert_unique_keys(&quotes).unwrap_err().to_string();
        assert!(err.contains("node-1 and node-3"), "{err}");
        assert!(err.contains("node_public_key"), "{err}");

        quotes.insert(
            "node-3".to_string(),
            Quote {
                node_public_key: "34".repeat(32),
                ..quote()
            },
        );
        let err = assert_unique_keys(&quotes).unwrap_err().to_string();
        assert!(err.contains("consensus_public_key"), "{err}");

        quotes.insert(
            "node-3".to_string(),
            Quote {
                node_public_key: "34".repeat(32),
                consensus_public_key: "78".repeat(48),
                ..quote()
            },
        );
        let err = assert_unique_keys(&quotes).unwrap_err().to_string();
        assert!(err.contains("candidate_tx_io_public_key"), "{err}");
    }

    /// The record is the verifier's input, in the frozen shape: the five
    /// fields, the nonce as hex, the evidence verbatim.
    #[test]
    fn the_record_is_the_verifiers_input() {
        let record = build_record(&target("node-1", "http://h:7879"), &quote());
        assert_eq!(
            record,
            json!({
                "harvest_nonce": "11".repeat(32),
                "node_public_key": NODE_KEY,
                "consensus_public_key": consensus_key(),
                "candidate_tx_io_public_key": CANDIDATE_TX_IO_PUBLIC_KEY,
                "evidence": azure_evidence(),
            })
        );
        let parsed: HarvestRecord = serde_json::from_value(record).unwrap();
        assert_eq!(parsed.harvest_nonce, "11".repeat(32));
    }

    /// A record whose evidence carries no attestation fails verification
    /// before any collateral is fetched, and the failure burns by name.
    #[tokio::test]
    async fn a_failed_verification_burns_by_name() {
        let policy = SeismicMeasurementPolicy::from_json_bytes(FIXTURE_POLICY).unwrap();
        let record = build_record(
            &target("node-1", "http://h:7879"),
            &Quote {
                evidence: no_attestation_evidence(),
                ..quote()
            },
        );
        let err = format!(
            "{:?}",
            verify_record("node-1", &record, &policy, None)
                .await
                .unwrap_err()
        );
        assert!(
            err.starts_with("node-1: quote verification failed"),
            "{err}"
        );
        assert!(err.contains("burned"), "{err}");
    }

    /// One document per box, in the frozen layout, verbatim.
    #[test]
    fn save_writes_one_document_per_box() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = NetworkDir::new(tmp.path());
        let mut archives = BTreeMap::new();
        archives.insert("node-1".to_string(), "{\n  \"version\": 1\n}\n".to_string());

        let written = save_harvest(&dir, &archives).unwrap();
        assert_eq!(written, [dir.harvest_record("node-1")]);
        assert_eq!(
            std::fs::read_to_string(dir.harvest_record("node-1")).unwrap(),
            archives["node-1"]
        );
    }

    /// An existing archive refuses without --force; fresh dirs and --force
    /// pass.
    #[test]
    fn check_overwrite_guards_the_archive() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = NetworkDir::new(tmp.path());
        let names = vec!["node-1".to_string(), "node-2".to_string()];
        check_overwrite(&dir, &names, false).unwrap();

        std::fs::create_dir_all(dir.harvest()).unwrap();
        std::fs::write(dir.harvest_record("node-2"), "{}").unwrap();
        let err = check_overwrite(&dir, &names, false)
            .unwrap_err()
            .to_string();
        assert!(err.contains("refusing to overwrite"), "{err}");
        assert!(err.contains("node-2"), "{err}");
        assert!(!err.contains("node-1"), "{err}");
        check_overwrite(&dir, &names, true).unwrap();

        std::fs::write(dir.harvest_record("node-1"), "{}").unwrap();
        let err = check_overwrite(&dir, &names, false)
            .unwrap_err()
            .to_string();
        assert!(err.contains("node-1, node-2"), "{err}");
    }

    #[test]
    fn the_cohort_is_the_descriptor_map_in_name_order_with_fresh_nonces() {
        let descriptors: Descriptors = serde_json::from_str::<serde_json::Map<String, Value>>(
            r#"{"node-2": {"public_ip": "203.0.113.8", "fqdn": "n2"},
                "node-1": {"public_ip": "203.0.113.7", "fqdn": "n1"}}"#,
        )
        .unwrap()
        .into_iter()
        .map(|(name, entry)| {
            (
                name,
                NodeDescriptor {
                    public_ip: entry["public_ip"].as_str().unwrap().parse().unwrap(),
                    fqdn: entry["fqdn"].as_str().unwrap().parse().unwrap(),
                },
            )
        })
        .collect();
        let targets = targets(&descriptors);
        assert_eq!(
            targets.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(),
            ["node-1", "node-2"]
        );
        assert_eq!(targets[0].harvest_url, "http://203.0.113.7:7879");
        assert_ne!(targets[0].nonce, targets[1].nonce);
        assert_ne!(targets[0].nonce, [0; 32]);
    }

    #[test]
    fn check_founders_counts_the_cohort() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = NetworkDir::new(tmp.path());
        std::fs::create_dir_all(dir.inputs()).unwrap();
        std::fs::write(
            dir.founders(),
            format!(r#"["0x{}", "0x{}"]"#, "01".repeat(20), "02".repeat(20)),
        )
        .unwrap();
        check_founders(&dir, &["a".to_string(), "b".to_string()]).unwrap();
        let err = check_founders(&dir, &["a".to_string()])
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("2 withdrawal credential(s) but the cohort has 1 box(es) (a)"),
            "{err}"
        );
    }
}
