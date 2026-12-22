# Gas-payment wire/signing vectors

`gas-payment.json` is a frozen, Rust-generated fixture read by the TypeScript unit suites. It contains 36 cases: Auto/Native/Token × raw/EIP-712 × zero/leading-zero/max U96 encryption nonce × call/signed-read or create/authorization-list. Input bytes are opaque codec fixtures, not real encrypted application calls, and `encapsulatedKey` is a deterministic 1088-byte pattern of the ML-KEM-768 ciphertext width, not a real ciphertext: nothing here is decapsulated or decrypted. Authorization signatures are synthetic; this is encoding/signing coverage, not execution or broadcast eligibility.

The expected unsigned/signed bytes, signing hashes, signatures, and transaction hashes come from `seismic-alloy-consensus::TxSeismic` and secp256k1, not from either SDK. Unsigned fixture bytes include `0x4a`. Signed fixture bytes and the SDKs' signed serialization include `0x4a`.

The signatures in the fixture are ECDSA (deterministic, RFC 6979). `signingHash` is scheme-independent, so it is also the digest an ML-DSA-65 signature is made over; ML-DSA-65 signatures themselves are randomized and are not part of the fixture. SDK tests sign with ML-DSA-65 and verify the result over `signingHash`.

## Legacy pre-PQ fixture

`gas-payment-legacy-ecdh.json` is the previous, pre-PQ fixture, byte for byte: a 33-byte compressed secp256k1 `encryptionPubkey` and the EIP-712 schema that names it. Current nodes reject that format. It is kept only for the Python client (`clients/py`), which has not been ported to ML-KEM yet and whose unit tests (`tests/test_gas_payment.py`, `tests/test_transaction_response.py`) still check that encoding. It cannot be regenerated with the generator in this directory. Delete it when the Python client is ported and reads `gas-payment.json`.

## Provenance

The original fixture was generated with `seismic-alloy` at `1cba9e5ed3195e3b4dd40551c22004ddd8f1fbff`. The generator now reproduces all 36 cases byte-for-byte with the revision pinned in `generator.Cargo.toml`, `46eceabdd942a5c0153e38369e26bddd23a178cc`, and that revision’s `Cargo.lock`.

| File | SHA-256 |
| --- | --- |
| `gas-payment-generator.rs` | `2059d2bbabd80698413ff9cf3e697c2d73934cdb0acd61dcd63e514654ecb2da` |
| `generator.Cargo.toml` | `2891513d928263f55a11830a2b2048deb99b5d34118d336bff1eb7f30a932b57` |
| `gas-payment.json` | `946e552865ce90e21658c67a8134aa6d840667aa1db10a10530df25d3d09df17` |
| `gas-payment-legacy-ecdh.json` | `18e369680d0fe65733605200519237d02f9dcd6a9d42ca6a59ca992a9916ae77` |

The generator also verifies Rust signed-RLP round trips, rejects an encapsulated key of any other width (including the pre-PQ 33 bytes), rejects missing raw/JSON/typed selectors and malformed typed selectors, and checks typed-data decoding and that the EIP-712 digest is the signing hash. Typed data carries only the authorization-list **hash**, not its tuples, so decoding refuses a typed message whose list is nonempty (the rebuilt transaction does not match the committed hash); a client sends such a transaction as signed EIP-2718 bytes instead. The fixture checks the hash commitment and raw tuples, not live typed-envelope authorization transport.

## Regeneration

Do not regenerate automatically during SDK tests. All inputs are fixed, so the output is reproducible byte for byte. Use an isolated Cargo package **outside any Cargo workspace or directory with a `.cargo/config.toml`** (so no local path patches apply), with `gas-payment-generator.rs` copied to `src/main.rs` and `generator.Cargo.toml` copied to `Cargo.toml`. To build with the dependency versions the pinned revision was tested with, also copy that revision's `Cargo.lock` next to the manifest; Cargo prunes it to what the generator needs. To move to another seismic-alloy revision, change `rev` in `generator.Cargo.toml` and bring its `[patch.crates-io]` entries in line with that revision's workspace manifest. The manifest is a local test tool, not a release dependency pin.

```sh
mkdir -p /tmp/gas-sdk-vectors/src
cp gas-payment-generator.rs /tmp/gas-sdk-vectors/src/main.rs
cp generator.Cargo.toml /tmp/gas-sdk-vectors/Cargo.toml
cargo run --manifest-path /tmp/gas-sdk-vectors/Cargo.toml --quiet > /tmp/gas-payment.json
```

Compare all expected outputs, then deliberately replace the frozen JSON and update provenance. Never bless SDK output as the Rust authority.

## Verification

From `clients/ts`: `bun run viem:unit:test` and `bun run encrypt:test`. From `clients/py` (legacy fixture): `uv run pytest tests/test_gas_payment.py tests/test_transaction_response.py`.

Tests compare canonical bytes, hashes, and signatures; tampered selectors recover a different signer. Signature JSON hex is quantity-form in Rust and fixed-width in viem, so compare numeric values/padded signatures rather than requiring their original hex spelling to match. Encryption/AAD retain the fixed-width nonce; only transaction RLP encodes its minimal integer.
