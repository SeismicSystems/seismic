//! HTTP/1.1 servers small enough to live in the tests: canned responses,
//! a directory of files, recorded requests, and a way to get a refused port.
//! Beside them, the founding inputs a network directory holds, as fixtures.
//!
//! Every network interaction the CLI has is a request to a node and a
//! read of the reply, so a test needs no more than this to exercise the real
//! client code path — including what happens when the far end is not there
//! yet. Shared by the node and network crates' tests through the
//! `test-support` feature; nothing here is compiled into a release binary.

use std::collections::BTreeMap;
use std::io::{Read as _, Write as _};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};

use crate::{Descriptors, NetworkDir, NodeDescriptor};

/// [`FIXTURE_MANIFEST`]'s `founding_tx_io_pk`, bare hex: an ML-KEM-768
/// encapsulation key, as a tx-io key is. A macro so the manifest and
/// [`FIXTURE_FOUNDING_TX_IO_PK`] are spelled from the one literal.
macro_rules! fixture_founding_tx_io_pk {
    () => {
        "6a511b09276d0284c1869c04fb390a0f23202870921447037e639cdac6577a950188743034071664412eaaba7d19d678b2e9656704166ff9906097c22750b53df0a482f5c3d2fa30c805c17fcb595c4b41f4b43dc6392633ea26891a6431fc8b93bc34881b9f62056a815b521d2209725c00bf9378cafb6ccd21045bec9a80e7c7088558b73781a9f4cfe53475e2e18975e2cb82e56a38954b130b3027335186235ebcac41728613ef828a72bc15e5519abe27c124831d64b2a70a66253faa175ec428a695bc65e515929b907a79b80cab385246930f5c9c39b69c758b85f1f586a494af562b3965e732e44942d2a5b48a866d2cac49ddf1bb42520362911ebf2928e4c9222bf36e270c6840f32d89529db1e694362097a36a602f1a7e8e59ad0009881f7c33cd092bbe792dbfca92a3ba60a0bc8367f60f85763a693a54b5a09985834fe7e8bdb7c6324ef052474a1574540fc2805584e676e2e61819a93570c765fc17b7c188338d7089db3c9723d50fe248552cb47373512201a68667b67cae51118483cbe7f80a47d824084384806765a010028d7b52d041a959f112f3871d6b8b60f7b435eef4191853018e228b0b5180f6e510bb920d7c6188f67c19d016bafdccbf8068782cdb6496cb9a66b2b49552665269c6782524e0f1ced0520c87db9f4e0601dfc86f08342f9e645a5a0195de16b1c923c8440c95939bc41137af9a24cb31837518655f66b61289d2bb390b55d47c5b56b1cddb64ccfc3279e9057df3dcbc7ae05005771f0fe184314c4a1c6546bd91a013bb550b8bab79b3693144be6460587a2195fecc10c1b9c3155661dcc844a57313bf29149df2a26fe3cb2b551e4ef440a4c795b1e357fca11698a82585accd76a20c9cb54a2c43465f9689db95313d28878ff45ce4507e6f07509cd737fd0c51d6b71f89b72e14563e4e8334f80788b72c1cdcb743b9000338fa605de6a1604039e995c29ea35edb5a1005383d59cb13982a4329d20f184362ba54217928353e0917391c9151d6b8f5643f2b8c70fc8b1fef089d123ac2bd8a0bf62bb7be65a99220ca2e2a102af275864601c1d798c0c6aa3807a5e1dccad529ad039b3b992410e00983d4a952413890d1535367dc44dfd76321432e2ad92bbbda24bbd181c2c21934b536c66cbeed37aa8b5197d0a3b33a2687d0d64f09d2cfc6225965d583b6693f2eebc3de87504686c43f94cae014afc5c0c4e1247008d0cf8fd4978d953b62b8aa68396658170be207599f458697e8b755d33d8ad79173002021425212dba1687294517cb546b399a0622d6ac02f0dc9bd38a95aab37835390467dd59d7dfa100413c7e354bc3da62da1e9385a60a278e30678756c26f952ee554a78fbb82b06202d634b3b25314228ce857b6f852c1c6b3cbb36a79283799a463c22fbf2cd9a5a97b23070bb746906e728501899c2c96e7e0a32fe9337ca3a1038553b3c12b0f8b20fc5e10aa9196f640c6c540bb9e00594465c7bc7f50c9c888552f3afa685935272a5583a32c8f63b9c3378b6d1264193aa1103a5de8a52a858a4cda8bb48794446b99eaffb37f0161d4c088e2c2622a8e2be3a93c0e8b5928fd585ada530c8134e622859c583f240485b30abfe845b86df9971bdfac64ffb8bae588bb91297a41670c4ca"
    };
}

/// The enclave schema crate's `fixtures/network-manifest-v1.json`, byte for
/// byte: a valid v1 manifest (chain 5124, namespace `seismic-devnet-3`) for
/// the gates and consumers here to read.
pub const FIXTURE_MANIFEST: &[u8] = concat!(
    r#"{
  "eth": {
    "chain_id": 5124,
    "genesis_hash": "0x78ab9057bb67f95a6182969c5d755ac02802c98c0d2f0d8daeb52f4bddc60be5"
  },
  "founding_tx_io_pk": "0x"#,
    fixture_founding_tx_io_pk!(),
    r#"",
  "manifest_version": 1,
  "measurements": {
    "bootstrap_policy_hash": "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "registry": "0x1000000000000000000000000000000000000001"
  },
  "name": "seismic-devnet-3",
  "summit": {
    "genesis_config_digest": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "namespace": "seismic-devnet-3"
  }
}
"#,
)
.as_bytes();

/// [`FIXTURE_MANIFEST`]'s `founding_tx_io_pk`, bare hex.
pub const FIXTURE_FOUNDING_TX_IO_PK: &str = fixture_founding_tx_io_pk!();

/// A valid manifest whose `bootstrap_policy_hash` commits to `policy` — an
/// artifact set as `assemble` writes it.
pub fn manifest_pinning(policy: &[u8]) -> Vec<u8> {
    let digest: [u8; 32] = Sha256::digest(policy).into();
    String::from_utf8_lossy(FIXTURE_MANIFEST)
        .replace(&"cc".repeat(32), &hex::encode(digest))
        .into_bytes()
}

pub fn write_file(dir: &tempfile::TempDir, name: &str, contents: &[u8]) -> PathBuf {
    let path = dir.path().join(name);
    std::fs::write(&path, contents).expect("writing test input");
    path
}

/// One request as the server saw it.
#[derive(Debug, Clone)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub content_type: Option<String>,
    pub body: Vec<u8>,
}

/// A server that answers each connection with the next canned response, in
/// order, and then goes away — so the connection after the last response is
/// refused, which is how a one-shot listener like tdx-init behaves.
///
/// A canned JSON-RPC response answers with the request's own `id`, as any
/// server does (the client checks it), so a fixture can spell any `id` and
/// still match whichever request it ends up answering.
pub struct FakeServer {
    /// `http://127.0.0.1:<port>`, with no trailing slash.
    pub url: String,
    requests: Arc<Mutex<Vec<Request>>>,
    handle: Option<JoinHandle<()>>,
}

impl FakeServer {
    pub fn serve(responses: Vec<(u16, String)>) -> Self {
        let listener = bind_loopback();
        let addr = listener.local_addr().unwrap();
        Self::on(addr, move || listener, responses)
    }

    /// [`Self::serve`], bound to a caller-chosen loopback port rather than an
    /// ephemeral one — for a client whose URL is not a parameter, like
    /// [`crate::NodeDescriptor::attestation_rpc_url`]'s fixed `:7878`.
    pub fn serve_at(port: u16, responses: Vec<(u16, String)>) -> Self {
        let addr: SocketAddr = ([127, 0, 0, 1], port).into();
        let listener = TcpListener::bind(addr).expect("bind the requested loopback port");
        Self::on(addr, move || listener, responses)
    }

    /// A server whose port is known now but that only starts listening after
    /// `delay` — a tdx-init still behind its LUKS setup. Connections before
    /// then are refused.
    pub fn serve_after(delay: Duration, responses: Vec<(u16, String)>) -> Self {
        let listener = bind_loopback();
        let addr = listener.local_addr().unwrap();
        // Unbound *before* this returns, on this thread. Were the drop left to
        // the server thread, a request racing it could land while the port is
        // still bound: accepted into the backlog, then reset when the listener
        // goes — "connection reset", not "refused", and a client is right not
        // to retry a request that may have been received.
        drop(listener);
        Self::on(
            addr,
            move || {
                std::thread::sleep(delay);
                TcpListener::bind(addr).expect("rebind the same loopback port")
            },
            responses,
        )
    }

    /// Serve `responses` on the listener `listen` yields, which is `addr`.
    fn on(
        addr: SocketAddr,
        listen: impl FnOnce() -> TcpListener + Send + 'static,
        responses: Vec<(u16, String)>,
    ) -> Self {
        let url = format!("http://{addr}");
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&requests);
        let handle = std::thread::spawn(move || {
            let listener = listen();
            for (status, body) in responses {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let request = read_request(&mut stream);
                let body = echo_request_id(&body, &request.body);
                recorded.lock().unwrap().push(request);
                let response = format!(
                    "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\n\
                     Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    reason(status),
                    body.len(),
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
            // Dropping the listener here is what makes the next connection
            // refused.
        });
        Self {
            url,
            requests,
            handle: Some(handle),
        }
    }

    pub fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }
}

impl Drop for FakeServer {
    fn drop(&mut self) {
        // The thread ends on its own once its responses are consumed, or when
        // the process exits; never block a test on it.
        drop(self.handle.take());
    }
}

/// A server that answers `GET <path>` with the bytes filed under `path`, as
/// many times as asked, and 404s any other path — a release's asset
/// directory, for the code that fetches an image's founding inputs. Serves
/// until dropped.
pub struct FileServer {
    /// `http://127.0.0.1:<port>`, with no trailing slash.
    pub url: String,
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    requests: Arc<Mutex<Vec<String>>>,
    handle: Option<JoinHandle<()>>,
}

impl FileServer {
    pub fn serve(files: BTreeMap<String, Vec<u8>>) -> Self {
        let listener = bind_loopback();
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (stopped, recorded) = (Arc::clone(&stop), Arc::clone(&requests));
        let handle = std::thread::spawn(move || {
            while let Ok((mut stream, _)) = listener.accept() {
                if stopped.load(Ordering::SeqCst) {
                    return;
                }
                let request = read_request(&mut stream);
                recorded.lock().unwrap().push(request.path.clone());
                let response = match files.get(&request.path) {
                    Some(body) => {
                        let mut response = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n\
                             Content-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .into_bytes();
                        response.extend_from_slice(body);
                        response
                    }
                    None => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: \
                              close\r\n\r\n"
                        .to_vec(),
                };
                let _ = stream.write_all(&response);
                let _ = stream.flush();
            }
        });
        Self {
            url: format!("http://{addr}"),
            addr,
            stop,
            requests,
            handle: Some(handle),
        }
    }

    /// The paths requested so far, in order.
    pub fn requests(&self) -> Vec<String> {
        self.requests.lock().unwrap().clone()
    }
}

impl Drop for FileServer {
    fn drop(&mut self) {
        // `accept` blocks; one connection of our own wakes it to see the flag.
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.addr);
        drop(self.handle.take());
    }
}

/// `response` with its `id` replaced by the request's, when both are JSON-RPC
/// envelopes; anything else (a TOML POST, a plain-text body) passes through.
fn echo_request_id(response: &str, request: &[u8]) -> String {
    let Ok(Value::Object(request)) = serde_json::from_slice::<Value>(request) else {
        return response.to_string();
    };
    let Ok(Value::Object(mut envelope)) = serde_json::from_str::<Value>(response) else {
        return response.to_string();
    };
    match (request.get("id"), envelope.get("id")) {
        (Some(id), Some(_)) => {
            envelope.insert("id".to_string(), id.clone());
            Value::Object(envelope).to_string()
        }
        _ => response.to_string(),
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        409 => "Conflict",
        500 => "Internal Server Error",
        _ => "Status",
    }
}

fn read_request(stream: &mut TcpStream) -> Request {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut chunk).expect("read request");
        if n == 0 {
            break buffer.len();
        }
        buffer.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let head = String::from_utf8_lossy(&buffer[..header_end]).to_string();
    let mut lines = head.lines();
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let path = parts.next().unwrap_or_default().to_string();

    let mut content_length = 0usize;
    let mut content_type = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        match name.to_ascii_lowercase().as_str() {
            "content-length" => content_length = value.trim().parse().unwrap_or(0),
            "content-type" => content_type = Some(value.trim().to_string()),
            _ => {}
        }
    }

    let mut body = buffer[header_end..].to_vec();
    while body.len() < content_length {
        let n = stream.read(&mut chunk).expect("read body");
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    Request {
        method,
        path,
        content_type,
        body,
    }
}

fn bind_loopback() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").expect("bind a loopback port")
}

/// A loopback URL nothing listens on.
pub fn refused_url() -> String {
    let listener = bind_loopback();
    let url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    url
}

/// A JSON-RPC 2.0 success envelope around `result`. The `id` is a
/// placeholder: [`FakeServer`] answers with the request's.
pub fn rpc_result(result: Value) -> String {
    json!({"jsonrpc": "2.0", "id": 1, "result": result}).to_string()
}

// The founding inputs a network directory holds (see [`crate::founding`]),
// shared by every crate whose commands read them.

pub const NODE_KEY_1: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
pub const NODE_KEY_2: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

pub fn consensus_key(byte: &str) -> String {
    byte.repeat(48)
}

/// A candidate `tx_io_pk@0` as the harvest endpoint spells one: `byte`
/// repeated to the width of an encapsulation key, [`FIXTURE_FOUNDING_TX_IO_PK`]'s.
pub fn candidate_tx_io_public_key(byte: &str) -> String {
    byte.repeat(FIXTURE_FOUNDING_TX_IO_PK.len() / 2)
}

/// Evidence in the backend's own serialization, claiming Azure TDX: a
/// stand-in quote (`[1, 2, 3]` as base64) under the platform metadata
/// the harvest endpoint serves. Parses as an `AttestationExchangeMessage`; never
/// verifies.
pub fn azure_evidence() -> serde_json::Value {
    json!({
        "attestation_evidence": {
            "quote": "AQID",
            "platform": {
                "attestation_type": "azure-tdx",
                "ram_bytes": 0,
                "num_disks": 0,
                "acpi": null,
            },
        },
    })
}

/// Evidence declaring no attestation, in the backend's serialization.
pub fn no_attestation_evidence() -> serde_json::Value {
    json!({"attestation_evidence": null})
}

/// A harvest record as `harvest` builds it from the endpoint's answer. The
/// candidate repeats `consensus_byte` too, so records distinct in one are
/// distinct in both.
pub fn record(node_key: &str, consensus_byte: &str) -> serde_json::Value {
    json!({
        "harvest_nonce": "11".repeat(32),
        "node_public_key": node_key,
        "consensus_public_key": consensus_key(consensus_byte),
        "candidate_tx_io_public_key": candidate_tx_io_public_key(consensus_byte),
        "evidence": azure_evidence(),
    })
}

pub fn write(dir: &NetworkDir, relative: &Path, contents: &str) {
    let path = dir.root().join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, contents).unwrap();
}

pub fn write_harvest(dir: &NetworkDir, name: &str, record: &serde_json::Value) {
    write(
        dir,
        &Path::new("inputs/harvest").join(format!("{name}.json")),
        &record.to_string(),
    );
}

pub fn network_dir() -> (tempfile::TempDir, NetworkDir) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = NetworkDir::new(tmp.path());
    (tmp, dir)
}

/// A cohort's node table, built in memory: a command resolves this from the
/// context or a descriptor file before the founding inputs are read, so tests
/// build it directly rather than through a file.
pub fn descriptors_of(nodes: &[(&str, &str, &str)]) -> Descriptors {
    nodes
        .iter()
        .map(|(name, ip, fqdn)| {
            (
                name.to_string(),
                NodeDescriptor {
                    public_ip: ip.parse().unwrap(),
                    fqdn: fqdn.parse().unwrap(),
                },
            )
        })
        .collect()
}
