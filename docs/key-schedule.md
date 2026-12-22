# Key Schedule

Every key derivation in the Seismic protocol, in one place. Security reviews
of domain separation start here: within each layer, no two rows may share an
HKDF info label unless a compatibility reason is documented.

This file owns how each key's bytes are derived. Which process holds a key on
a TEE node, where it lives, and how `root_key` moves between nodes is
[tee/key-custody.md](tee/key-custody.md).

Two derived keys are independent unless **both** the input keying material
(IKM) and the label match. Labels therefore only need to be unique within a
layer — cross-layer label reuse is harmless because the IKM classes never
overlap. Within a layer, distinct labels make key independence a structural
property of the protocol rather than an assumption about which keypairs are
(re)used where.

## Layer 1 — Root key

The network root key (32 bytes from the OS CSPRNG, minted as a candidate by
every founding box's custodian, kept by the box the network manifest pins, and
distributed to every other node via the root-key-wrap handshake) is the IKM for
every long-lived node secret.

- **Code**: `enclave/crates/custodian/src/custodian.rs` (`KeyPurpose`)
- **KDF**: HKDF-SHA256, salt `"seismic-purpose-derive-salt"`,
  info `"seismic-purpose-{label}" || epoch_be64`, 32-byte output
  (64 for `RngPrecompile` and `TxIo`)

| Purpose | Label | Output | Consumers |
| --- | --- | --- | --- |
| `TxIo` | `tx-io-kem-v1` | 64-byte ML-KEM-768 key-generation seed | block executor, RPC signed reads |
| `RngPrecompile` | `rng-precompile` | 64 bytes of IKM for the RNG precompile | RNG precompile (0x64) |
| `Snapshot` | `snapshot` | AES-256-GCM key for state snapshots | snapshot encrypt/decrypt |
| `Storage` | `storage` | LUKS volume unlock key (epoch 0 only) | persistent-luks-setup |
| `LuksHeaderMac` | `luks-header-mac` | HMAC key for LUKS2 header verification (epoch 0 only) | persistent-luks-setup |

<a id="layer-2--ecdh-shared-secrets"></a>

## Layer 2 — Shared secrets

The root-key join and transaction I/O each derive an AES key from their own
ML-KEM-768 shared secret. The ECDH precompile takes the SHA-256 digest of
the compressed secp256k1 shared point. All use HKDF-SHA256 with no salt and
the domain's UTF-8 label as info. The labels are defined by
`seismic_crypto::AesKeyDomain`. The precompile's original label is frozen
because contracts can observe its output.

| Domain | Label | Output | Consumers |
| --- | --- | --- | --- |
| `TxRequest` | `aes-gcm key` (original label) | AES-256-GCM request traffic key | clients encrypt calldata / signed-read requests; TEE decrypts |
| `TxResponse` | `seismic/response/aes-256-gcm/v1` | AES-256-GCM response traffic key | TEE encrypts signed-read results; clients decrypt |
| `EcdhPrecompile` | `aes-gcm key` | AES-256 key returned on-chain — **consensus-frozen** | ECDH precompile (0x65) |

`TxRequest` and `TxResponse` are distinct because a signed read carries one
public nonce that was originally used in both directions. Independent keys
stop a request and its response from sharing a `(key, nonce)` pair, but they
do not make repeated responses unique: one signed read can be executed any
number of times. Responses therefore carry a TEE-generated IV of their own
(see `encrypt_response`), and the client's `encryption_nonce` is the IV for
the request direction only. The response AAD is the request AAD with the
one-byte response format version appended, so the two directions never share
an AAD either. Request nonces must still be unique per
request when a client reuses its KEM shared secret.

`TxRequest` keeps `aes-gcm key`, the original label every ECDH-derived key used
before they were split by domain. The request path is decrypted in the block
executor, so changing its label is a consensus break; the nonce-reuse fix only
needs the response key to differ, so only `TxResponse` took a fresh label.
`EcdhPrecompile` stays on the same original label (consensus-frozen).

### Root-key bootstrap

The v2 enclave join derives `RootKeyWrap` from the fresh ML-KEM-768 shared
secret using HKDF-SHA256 with no salt and the UTF-8 info string
`seismic/root-key-wrap/ml-kem-768/aes-256-gcm/v2`. The 32-byte output
encrypts one root using AES-256-GCM. The [custodians](tee/key-custody.md#the-root-key-handshake)
discard the exchange secrets after the attempt.

## Layer 3 — On-chain precompile KDFs (consensus-frozen)

Self-contained derivations inside seismic-revm whose inputs come from
contracts. No off-chain implementation exists or needs to match them, so
their labels live with the precompile code, not in a shared library.

| Precompile | KDF | Notes |
| --- | --- | --- |
| HKDF (0x68) | HKDF-SHA256, info `"seismic_hkdf_105"`, IKM = caller input | `crates/seismic/src/precompiles/hkdf_derive_sym_key.rs` |
| RNG (0x64) | HKDF-SHA256, salt `"seismic rng context"`, IKM = the `RngPrecompile` 64 bytes, info = per-call domain data (block hash, tx hash, gas) ‖ `"pers"` ‖ personalization | `crates/seismic/src/precompiles/rng/domain_sep_rng.rs`; fresh derivation per call, no state |

## Changing an existing label

A label change re-derives the key, so what a label pins down is whatever its
key protects. Labels fall into four classes, from most to least frozen:

1. **Contract-data-pinned** — `EcdhPrecompile`, HKDF precompile. Outputs are
   observable by contracts and may be persisted in contract state (encrypted
   blobs, derived identifiers). A hardfork can change *future* outputs at a
   consensus-agreed block, but can never make data derived under the old
   label reachable again. Treat these as frozen forever.
2. **Consensus-replay-pinned** — `TxIo` and `RngPrecompile` (root-key layer),
   and the `TxRequest`/`TxResponse` labels. Historical blocks embed
   ciphertexts and RNG outputs produced under the old derivation; a node
   syncing from genesis re-executes them. Changing these on a live chain
   requires either a chain reset (new genesis) or a fork gate that selects
   the derivation by block timestamp or message version, so old blocks
   replay with the old derivation.
3. **Persisted-secret-pinned** — `Storage` and `LuksHeaderMac` (existing LUKS
   volumes stop unlocking; nodes need re-provisioning) and `Snapshot`
   (existing snapshots become undecryptable until regenerated).
4. **Unpinned** — `RootKeyWrap`. One ephemeral handshake message, nothing
   persisted; rotatable with a coordinated custodian release (all peers must
   run the same release for a joining node to bootstrap).

## Adding a new key

1. Pick the layer by IKM: root key → `KeyPurpose`; KEM or ECDH shared
   secret → `AesKeyDomain`; anything else → document it here as a new layer.
2. Add an enum variant with a fresh, versioned, self-describing label
   (`seismic/<context>/<algorithm>/v1`). Never reuse an existing label.
3. Mirror the variant in the TS/Python registries only if clients
   participate in the protocol, and extend the cross-language known-answer
   tests.
4. Add the row to this file.
