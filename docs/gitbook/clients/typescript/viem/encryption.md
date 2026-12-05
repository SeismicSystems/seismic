---
description: ML-KEM key encapsulation, AES-GCM calldata encryption, and the Seismic encryption pipeline
icon: lock
---

# Encryption

seismic-viem handles encryption transparently when you call `writeContract()` or `signedCall()` on a `ShieldedWalletClient`. The client derives a shared AES key during construction and encrypts calldata on every shielded operation automatically. This page documents the underlying encryption pipeline for advanced use cases where you need direct access to the cryptographic primitives.

The wallet client obtains the TEE key from its configured RPC endpoint. Use a trusted endpoint for confidential transactions. The client keeps the resulting shared secret for its lifetime. Recreate the client after the network rotates its TEE key so new requests use the current key.

ML-KEM-768 calldata encryption is always used for Seismic `0x4A` transactions regardless of whether the account signs with post-quantum ML-DSA-65 (recommended) or classical ECDSA (e.g., MetaMask, Ledger, Privy, Foundry, or viem `privateKeyToAccount`).

## Encryption Flow

Every shielded transaction follows this pipeline:

```
1. Client fetches the TEE's ML-KEM-768 encapsulation key from the node via seismic_getTeePublicKey
2. ML-KEM encapsulate(tee_ek) → 1,088-byte ciphertext (encapsulatedKey) + 32-byte shared secret
3. Shared secret → AES-256 key (via key derivation)
4. For each transaction:
   a. Generate a random 12-byte nonce
   b. Encode TxSeismicMetadata as Additional Authenticated Data (AAD)
   c. AES-GCM encrypt(plaintext_calldata, nonce, aad) → ciphertext
   d. Include encapsulatedKey + nonce in the transaction's SeismicTxExtras fields
```

{% hint style="info" %}
You don't need to call `getEncryption()` manually -- `createShieldedWalletClient` handles key exchange automatically. The functions on this page are for advanced use cases like offline encryption, custom key management, or debugging.
{% endhint %}

## `getEncryption(networkPk)`

Standalone function that encapsulates a fresh secret to the TEE's ML-KEM encapsulation key and derives AES-256 keys from it. Each call is randomized.

### Import

```typescript
import { getEncryption } from "seismic-viem";
```

### Parameters

| Parameter   | Type     | Required | Description                                                                 |
| ----------- | -------- | -------- | --------------------------------------------------------------------------- |
| `networkPk` | `string` | Yes      | TEE's ML-KEM-768 encapsulation key (fetched via `client.getTeePublicKey()`) |

### Returns

| Property          | Type  | Description                                                     |
| ----------------- | ----- | --------------------------------------------------------------- |
| `aesKey`          | `Hex` | Derived AES-256 key for encrypting calldata                     |
| `responseAesKey`  | `Hex` | Derived AES-256 key for decrypting signed-read responses        |
| `encapsulatedKey` | `Hex` | 1,088-byte ML-KEM ciphertext the TEE decapsulates to the secret |

### Throws

`EncryptionUnavailableError` if `networkPk` is not a 1,184-byte ML-KEM-768 encapsulation key, for example the 33-byte secp256k1 key of a node that predates ML-KEM.

### Example

```typescript
import { createShieldedPublicClient, getEncryption } from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

// Fetch the TEE public key from the node
const publicClient = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});

const teePublicKey = await publicClient.getTeePublicKey();

// Derive encryption keys without constructing a full wallet client
const encryption = getEncryption(teePublicKey);
console.log("AES key:", encryption.aesKey);
console.log("Encapsulated key:", encryption.encapsulatedKey);
```

## Encryption Actions

The `ShieldedWalletClient` exposes encryption operations as client methods. These use the AES key that was derived during client construction.

| Action                          | Return Type    | Description                                                     |
| ------------------------------- | -------------- | --------------------------------------------------------------- |
| `getEncryption()`               | `Hex`          | Returns the AES-256 key used for shielded operations            |
| `getEncapsulatedKey()`          | `Hex`          | Returns the client's ML-KEM ciphertext (encapsulated key)       |
| `encrypt(plaintext, metadata)`  | `Promise<Hex>` | AES-GCM encrypt plaintext calldata with metadata as AAD         |
| `decrypt(ciphertext, metadata)` | `Promise<Hex>` | AES-GCM decrypt ciphertext using metadata as AAD                |

If the node did not serve an ML-KEM-768 key when the client was created, all four throw `EncryptionUnavailableError` (the client itself is still created and usable for transparent operations). `isEncryptionAvailable(walletClient)` reports this without throwing. See [Nodes without an ML-KEM-768 key](shielded-wallet-client.md#nodes-without-an-ml-kem-768-key).

### Example

```typescript
import { createShieldedWalletClient, privateKeyToPqAccount } from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

const walletClient = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToPqAccount("0xYour32ByteSeed"),
});

// Access the derived AES key
const aesKey = walletClient.getEncryption();
console.log("AES key:", aesKey);

// Access the encapsulated key
const encapsulatedKey = walletClient.getEncapsulatedKey();
console.log("Encapsulated key:", encapsulatedKey);
```

## SeismicTxExtras

Every Seismic transaction includes additional fields that carry encryption metadata alongside the standard Ethereum transaction fields.

| Field              | Type      | Description                                               |
| ------------------ | --------- | --------------------------------------------------------- |
| `encapsulatedKey`  | `Hex`     | Client's ML-KEM ciphertext (1,088 bytes)                  |
| `encryptionNonce`  | `Hex`     | Random 12-byte AES-GCM nonce                              |
| `messageVersion`   | `number`  | `0` for normal transactions, `2` for EIP-712 signed       |
| `recentBlockHash`  | `Hex`     | Recent block hash used for replay protection              |
| `expiresAtBlock`   | `bigint`  | Block number after which the transaction expires          |
| `signedRead`       | `boolean` | `true` for signed reads, `false` for standard writes      |

These fields are populated automatically by `writeContract()` and `signedCall()`. The node decapsulates the `encapsulatedKey` to recover the shared secret and decrypt the calldata inside the TEE.

## AES-GCM with AEAD

Seismic uses AES-GCM with Additional Authenticated Data (AEAD) to bind encrypted calldata to the transaction context. The `TxSeismicMetadata` is encoded and passed as AAD during encryption, which means:

- The ciphertext can only be decrypted when presented alongside the correct metadata.
- Any modification to the transaction's metadata (account, nonce, recipient, value, or SeismicTxExtras) causes decryption to fail.
- This prevents replay attacks and ensures calldata cannot be reattached to a different transaction context.

`TxSeismicMetadata` includes the following fields as AAD:

- `account` -- sender address
- `nonce` -- transaction nonce
- `to` -- recipient address
- `value` -- ETH value
- `seismicElements` -- the `encapsulatedKey`, `encryptionNonce`, `messageVersion`, `recentBlockHash`, `expiresAtBlock`, and `signedRead` fields

For EIP-712 signing, the `TxSeismic` typed-data message also includes
`authorizationListHash = keccak256(rlp(authorizationList))`. This binds the
EIP-7702 authorization list carried on the transaction wire format into the
signature. The hash for an empty authorization list is
`0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347`.

## Crypto Dependencies

seismic-viem uses the following `@noble` libraries for client-side cryptography. These are bundled as direct dependencies and do not need to be installed separately.

| Package          | Purpose                                 |
| ---------------- | --------------------------------------- |
| `@noble/post-quantum` | ML-KEM-768 encapsulation and ML-DSA-65 signing |
| `@noble/curves`  | secp256k1 helpers (`sharedSecretPoint`, `compressPublicKey`) |
| `@noble/ciphers` | AES-GCM encryption and decryption       |
| `@noble/hashes`  | SHA-256, HKDF, and other hash functions |

{% hint style="info" %}
All cryptographic operations happen client-side before the transaction is submitted. The plaintext calldata never leaves the client -- only the AES-GCM ciphertext is sent to the node, where it is decrypted inside the TEE for execution.
{% endhint %}

## See Also

- [Shielded Wallet Client](shielded-wallet-client.md) -- Client that performs encryption automatically
- [Shielded Writes](shielded-writes.md) -- How encrypted transactions are built and sent
- [Signed Reads](signed-reads.md) -- Authenticated reads that prove caller identity
- [Precompiles](precompiles.md) -- On-chain cryptographic operations via precompiled contracts
- [Installation](installation.md) -- Bundled crypto dependencies
