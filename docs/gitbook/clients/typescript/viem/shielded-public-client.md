---
description: Read-only client with TEE key access and precompile support
icon: globe
---

# Shielded Public Client

Read-only client for interacting with a Seismic node. Extends viem's `PublicClient` with TEE public key retrieval, precompile access, block explorer URL helpers, SRC20 event watching, and deposit contract queries. Does **not** require a private key.

## Import

```typescript
import { createShieldedPublicClient } from "seismic-viem";
```

## Constructor

```typescript
const publicClient = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});
```

### Parameters

| Parameter   | Type        | Required | Description                                  |
| ----------- | ----------- | -------- | -------------------------------------------- |
| `chain`     | `Chain`     | Yes      | Chain configuration (e.g., `seismicTestnet`) |
| `transport` | `Transport` | Yes      | viem transport (e.g., `http()`)              |

### Return Type

`ShieldedPublicClient`

A viem `PublicClient` extended with `ShieldedPublicActions`, `DepositContractPublicActions`, and `SRC20PublicActions`.

## Usage

```typescript
import { createShieldedPublicClient } from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

const publicClient = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});

const blockNumber = await publicClient.getBlockNumber();
// Actual native funds, not the default eth_getBalance placeholder.
const balance = await publicClient.getNativeBalance({
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
});
```

## Native Balance

`getNativeBalance({ address, blockNumber?, blockTag? })` returns `Promise<bigint>` in native base units. Choose either `blockNumber` or `blockTag`; the default is `"latest"`, and `blockNumber: 0n` explicitly selects genesis.

Available on both shielded public and wallet clients. It uses the native `balance` field of `eth_getAccountInfo(address, block)` with exactly two arguments, which works on updated reth and Sanvil without relying on reth's third `eth_getBalance` argument. It also fetches the account's nonce and code, though the helper returns only the balance. Unsupported-method and block errors propagate; there is no fallback to a placeholder.

For an ordinary viem client, use the standalone helper:

```typescript
import { getNativeBalance } from "seismic-viem";

const nativeBalance = await getNativeBalance(publicClient, {
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  blockTag: "latest",
});
```

Ordinary `getBalance()` remains unchanged and returns a compatibility placeholder on reth with PR #502, **not real native or sUSDC funds**. Use `getNativeBalance()` for native transfers, native-wallet funding thresholds, and native balance-change assertions. See [Balance RPCs](../../../reference/balance-rpcs.md) for server migration and parameter rules.

## Actions

### Shielded Public Actions

| Action                        | Return Type      | Description                                                            |
| ----------------------------- | ---------------- | ---------------------------------------------------------------------- |
| `getNativeBalance(params)` | `Promise<bigint>` | Actual public native balance via `eth_getAccountInfo` |
| `getTeePublicKey()`           | `Promise<Hex>`   | Fetch the TEE's ML-KEM-768 encapsulation key (1,184 bytes) via `seismic_getTeePublicKey` RPC |
| `getStorageAt()`              | --               | Throws error (not supported on Seismic)                                |
| `publicRequest()`             | `Promise<any>`   | Raw RPC request to the node                                            |
| `explorerUrl(opts)`           | `string \| null` | Generate a block explorer URL                                          |
| `addressExplorerUrl(address)` | `string \| null` | Explorer URL for an address                                            |
| `blockExplorerUrl(block)`     | `string \| null` | Explorer URL for a block                                               |
| `txExplorerUrl(hash)`         | `string \| null` | Explorer URL for a transaction                                         |
| `tokenExplorerUrl(address)`   | `string \| null` | Explorer URL for a token                                               |

### Precompile Actions

| Action                       | Return Type          | Description                                    |
| ---------------------------- | -------------------- | ---------------------------------------------- |
| `rng(params)`                | `Promise<bigint>`    | Generate random numbers via the RNG precompile |
| `ecdh(params)`               | `Promise<Hex>`       | ECDH key exchange via precompile               |
| `aesGcmEncryption(params)`   | `Promise<Hex>`       | AES-GCM encrypt via precompile                 |
| `aesGcmDecryption(params)`   | `Promise<string>`    | AES-GCM decrypt via precompile                 |
| `hdfk(ikm)`                  | `Promise<Hex>`       | HKDF key derivation via precompile             |
| `secp256k1Signature(params)` | `Promise<Signature>` | secp256k1 signing via precompile               |

### SRC20 Actions

| Action                      | Return Type          | Description                                  |
| --------------------------- | -------------------- | -------------------------------------------- |
| `watchSRC20EventsWithKey()` | `Promise<() => void>` | Watch for SRC20 events with a decryption key |

See [SRC20 Event Watching](src20.md) for the full flow, log types, and example usage.

### Deposit Contract Actions

| Action              | Return Type    | Description                   |
| ------------------- | -------------- | ----------------------------- |
| `getDepositRoot()`  | `Promise<Hex>` | Query the deposit merkle root |
| `getDepositCount()` | `Promise<Hex>` | Query the deposit count       |

See [Deposit Contract](deposit-contract.md) for parameters and validator registration via `deposit()`.

### Standard viem Public Actions

All standard viem `PublicActions` are available directly on the client:

- `getBlockNumber()`, `getBlock()`, `getTransaction()`
- `getBalance()`, `getCode()`, `call()`
- `estimateGas()`, `waitForTransactionReceipt()`
- All other viem public client methods

### Post-Quantum Signatures in Transaction & Block Lookups (`includePqSignatures`)

By default, `eth_getBlockByNumber`, `eth_getBlockByHash`, `eth_getTransactionByHash`, `eth_getTransactionByBlockHashAndIndex`, and `eth_getTransactionByBlockNumberAndIndex` remain strictly Ethereum-compatible: for ML-DSA-65 transactions they emit zero sentinel signature fields (`r: "0x0"`, `s: "0x0"`, `v: "0x0"`, `yParity: "0x0"`) and omit `signatureScheme`, `pqPublicKey`, and `pqSignature` (avoiding schema breaks for standard indexers and ~10.5 KB/tx JSON bloat).

To inspect full ML-DSA-65 signatures, pass the optional trailing `includePqSignatures: true` boolean parameter to those RPC methods, or use the typed helpers exported from `seismic-viem`:

```typescript
import {
  getBlockWithPqSignatures,
  getTransactionWithPqSignature,
} from "seismic-viem";

// Calls eth_getTransactionByHash(hash, true)
const tx = await getTransactionWithPqSignature(publicClient, { hash: txHash });
if (tx?.signatureScheme === "ml-dsa-65") {
  console.log(tx.pqPublicKey, tx.pqSignature);
}

// Calls eth_getBlockByNumber(blockNumber, true, true)
const block = await getBlockWithPqSignatures(publicClient, {
  blockNumber: 1n,
  includeTransactions: true,
});
```

When `includePqSignatures: true` is passed, ML-DSA-65 transactions include `{ signatureScheme: "ml-dsa-65", pqPublicKey: "0x...", pqSignature: "0x..." }` alongside the zero `r`/`s`/`v`/`yParity` sentinel fields. Classical ECDSA transactions always return their normal `r`/`s`/`v`/`yParity` fields.

The key and the signature are deliberately not named `publicKey` / `signature`: generic Ethereum tooling (for example ethers v6 `formatTransactionResponse`) parses any `signature` key on a transaction object as a 64/65-byte ECDSA signature and throws on anything else.

## `getStorageAt` Disabled

{% hint style="warning" %}
Seismic does not support `eth_getStorageAt`. Calling `publicClient.getStorageAt()` will throw an error. This is by design -- storage slots on Seismic may contain shielded data and cannot be read directly via RPC.
{% endhint %}

## Examples

### Fetching the TEE Public Key

```typescript
import { createShieldedPublicClient } from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

const publicClient = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});

const teePublicKey = await publicClient.getTeePublicKey();
console.log("TEE public key:", teePublicKey);
```

### Using Precompiles

```typescript
import { createShieldedPublicClient } from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

const publicClient = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});

// Generate a random number
const randomValue = await publicClient.rng({ numBytes: 1 });
console.log("Random value:", randomValue);

// ECDH key exchange
const sharedSecret = await publicClient.ecdh({
  sk: "0x...",
  pk: "0x...",
});

// AES-GCM encryption
const ciphertext = await publicClient.aesGcmEncryption({
  aesKey: "0x...",
  plaintext: "0x...",
  nonce: "0x...",
});

// HKDF key derivation
const derivedKey = await publicClient.hdfk("0x...");
```

### Explorer URL Helpers

Each helper accepts an optional `tab` argument to deep-link into a specific view. The helpers return `string | null` -- `null` when the chain has no configured block explorer.

```typescript
const publicClient = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});

const txUrl = publicClient.txExplorerUrl({ txHash: "0xabc123..." });
const txLogs = publicClient.txExplorerUrl({
  txHash: "0xabc123...",
  tab: "logs",
});
const addrUrl = publicClient.addressExplorerUrl({
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
});
const blockUrl = publicClient.blockExplorerUrl({ blockNumber: 12345 });
const tokenUrl = publicClient.tokenExplorerUrl({
  address: "0xYourTokenAddress",
  tab: "holders",
});
```

#### Tab values by item type

| Helper                | Tab type             | Values                                                                                              |
| --------------------- | -------------------- | --------------------------------------------------------------------------------------------------- |
| `txExplorerUrl`       | `TxExplorerTab`      | `'index'`, `'token_transfers'`, `'internal'`, `'logs'`, `'state'`, `'raw_trace'`                    |
| `addressExplorerUrl`  | `AddressExplorerTab` | `'txs'`, `'token_transfers'`, `'tokens'`, `'internal_txns'`, `'coin_balance_history'`, `'logs'`, `'contract'` |
| `tokenExplorerUrl`    | `TokenExplorerTab`   | `'token_transfers'`, `'holders'`, `'contract'`                                                      |
| `blockExplorerUrl`    | `BlockExplorerTab`   | `'index'`, `'txs'`                                                                                  |

#### Standalone functions

The same helpers are exported as standalone functions that take an explicit `chain` and can be used without a client:

```typescript
import {
  addressExplorerUrl,
  blockExplorerUrl,
  getExplorerUrl,
  tokenExplorerUrl,
  txExplorerUrl,
} from "seismic-viem";

const url = txExplorerUrl({
  chain: seismicTestnet,
  txHash: "0xabc...",
  tab: "logs",
});

// Low-level form used by all helpers internally:
const raw = getExplorerUrl(seismicTestnet, {
  item: "address",
  id: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  tab: "logs",
});
```

## See Also

- [Shielded Wallet Client](shielded-wallet-client.md) -- Full-featured client with encryption and shielded writes
- [Deposit Contract](deposit-contract.md) -- Validator staking read/write actions
- [SRC20 Event Watching](src20.md) -- Watch and decrypt SRC20 token events
- [Chains](chains.md) -- Chain configurations for Seismic networks
- [Precompiles](precompiles.md) -- Precompile details and parameters
- [Encryption](encryption.md) -- Encryption utilities and `getEncryption()`
