---
description: Full-featured client with encryption, shielded writes, and signed reads
icon: wallet
---

# Shielded Wallet Client

Full-featured client for Seismic that handles encryption, shielded writes, and signed reads. Extends viem's wallet client with an ML-KEM-derived AES encryption pipeline. On construction, it fetches the TEE's encapsulation key from the node, encapsulates a fresh shared secret to it, and derives a shared AES key for encrypting calldata.

## Import

```typescript
import { createShieldedWalletClient } from "seismic-viem";
```

## Constructor

```typescript
const walletClient = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToPqAccount("0xYour32ByteSeed"),
});
```

{% hint style="info" %}
`createShieldedWalletClient` is **async** -- it fetches the TEE public key from the node during construction and derives the AES encryption key. Always `await` the result. Against a node that does not serve an ML-KEM-768 key it still resolves; see [Nodes without an ML-KEM-768 key](#nodes-without-an-ml-kem-768-key).
{% endhint %}

### Parameters

| Parameter      | Type                   | Required | Description                                                                      |
| -------------- | ---------------------- | -------- | -------------------------------------------------------------------------------- |
| `chain`        | `Chain`                | Yes      | Chain configuration (e.g., `seismicTestnet`)                                     |
| `transport`    | `Transport`            | Yes      | viem transport (e.g., `http()`)                                                  |
| `account`      | `Account`              | Yes      | Account for signing — post-quantum accounts (`privateKeyToPqAccount`, `mnemonicToPqAccount`, `toPqAccount`) are recommended; standard viem ECDSA accounts (`privateKeyToAccount`, `mnemonicToAccount`, JSON-RPC wallets like MetaMask/Ledger/Privy) are also supported |
| `publicClient` | `ShieldedPublicClient` | No       | Reuse an existing `ShieldedPublicClient` instead of creating a new one           |

### Return Type

`Promise<ShieldedWalletClient>`

A viem `Client` extended with `PublicActions`, `WalletActions`, `EncryptionActions`, `ShieldedPublicActions`, `ShieldedWalletActions`, `DepositContractPublicActions`, `DepositContractWalletActions`, and `SRC20WalletActions`.

## Usage

```typescript
import { createShieldedWalletClient, privateKeyToPqAccount } from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

const walletClient = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToPqAccount("0xYour32ByteSeed"),
});

// Smart write -- auto-detects shielded params in the ABI
// transfer(saddress, suint256) has shielded params → encrypted seismic tx
const hash = await walletClient.writeContract({
  address: "0xContractAddress",
  abi: contractAbi,
  functionName: "transfer",
  args: ["0xRecipient", 1000n],
});

// Smart read -- auto-detects shielded params in the ABI
// balanceOf(saddress) has shielded params → signed read
const balance = await walletClient.readContract({
  address: "0xContractAddress",
  abi: contractAbi,
  functionName: "balanceOf",
  args: ["0xMyAddress"],
});
```

## Account Types: Post-Quantum (Recommended) & ECDSA

`createShieldedWalletClient` always encrypts Seismic `0x4A` calldata with **ML-KEM-768** regardless of which signature scheme your account uses.

| Feature | Post-Quantum (`privateKeyToPqAccount` / `mnemonicToPqAccount`) — **Recommended** | Classical ECDSA (`privateKeyToAccount`, MetaMask, Ledger, Privy, Foundry) |
| --- | --- | --- |
| Signature scheme | ML-DSA-65 (FIPS 204), wire tail `[0x01, publicKey, signature]` | secp256k1 ECDSA, standard Ethereum `(v / yParity, r, s)` |
| Supported tx types | EIP-2930 (`0x01`), EIP-1559 (`0x02`), Seismic (`0x4A`, no authorization lists) | Legacy (`0x00`), EIP-2930 (`0x01`), EIP-1559 (`0x02`), EIP-4844 (`0x03`), EIP-7702 (`0x04`), Seismic (`0x4A`) |
| Calldata encryption (`0x4A`) | ML-KEM-768 + AES-GCM | ML-KEM-768 + AES-GCM |
| Extra signature gas | `TX_SIGNATURE_GAS` (`84,176` gas) | `0` gas |
| Detection helper | `isPqAccount(account) === true` | `isPqAccount(account) === false` |

Use `privateKeyToPqAccount` or `mnemonicToPqAccount` for new apps and post-quantum security (see [Post-quantum account seeds](#post-quantum-account-seeds) for what to pass). Existing Ethereum wallets and tooling work out of the box with standard viem ECDSA accounts:

```typescript
import { http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createShieldedWalletClient, seismicTestnet } from "seismic-viem";

// ECDSA compatibility example (still uses ML-KEM-768 calldata encryption on 0x4A txs)
const ecdsaClient = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToAccount("0x..."),
});
```

### Post-quantum account seeds

`privateKeyToPqAccount(seed)` takes a **32-byte seed** from which the ML-DSA-65 key pair is generated. Despite the function's name, it is not an Ethereum private key:

- **Generate a fresh seed.** Use 32 bytes from a cryptographically secure random source, or derive one from a mnemonic with `mnemonicToPqAccount`. Store it like any private key.
- **Never pass a key that has been used for ECDSA.** A seed that is also the private key of a published secp256k1 public key has no post-quantum security: whoever recovers that ECDSA private key from its public key also holds the ML-DSA seed.
- **The address is different.** A post-quantum account's address is `keccak256(ml_dsa_public_key)[12..]`. Passing the private key of an existing Ethereum account does not give you that account: you get a new, unfunded address.

```typescript
import { privateKeyToPqAccount } from "seismic-viem";
import { bytesToHex } from "viem";

const seed = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const account = privateKeyToPqAccount(seed);
```

`mnemonicToPqAccount(mnemonic, { addressIndex })` derives the seed from a BIP-39 mnemonic: the mnemonic is expanded to the BIP-39 seed, and the BIP-32 private key at `m/44'/5124'/0'/0'/i'` (`i` is `addressIndex`, default `0`; every level is hardened) is used as the ML-DSA-65 seed. This path differs from Ethereum's `m/44'/60'/0'/0/i`, so the same mnemonic gives a different address than `mnemonicToAccount`. `pqHdPath(i)` returns the path.

```typescript
import { mnemonicToPqAccount } from "seismic-viem";

const first = mnemonicToPqAccount("your twelve or twenty-four word mnemonic");
const second = mnemonicToPqAccount("your twelve or twenty-four word mnemonic", {
  addressIndex: 1,
});
```

## Initialization Lifecycle

When you call `createShieldedWalletClient()`, the following steps happen:

1. **Creates a `ShieldedPublicClient`** (or reuses the one provided via `publicClient`)
2. **Fetches the TEE's ML-KEM-768 encapsulation key** from the node via `seismic_getTeePublicKey` RPC
3. **Encapsulates a fresh shared secret** to that key, producing the ciphertext sent as `encapsulatedKey` (once per wallet client)
4. **Derives an AES-256 key** from the shared secret
5. **Composes all action layers** (`PublicActions`, `WalletActions`, `EncryptionActions`, `ShieldedPublicActions`, `ShieldedWalletActions`, `DepositContractPublicActions`, `DepositContractWalletActions`, `SRC20WalletActions`) onto a single viem client

### Nodes without an ML-KEM-768 key

If the TEE key cannot be fetched (the node is unreachable or does not answer `seismic_getTeePublicKey`), `createShieldedWalletClient()` rejects.

If the node answers with a key that is not an ML-KEM-768 encapsulation key -- a node that predates ML-KEM serves a 33-byte secp256k1 key -- the client is still created, without an encryption context:

- **Transparent operations work.** `sendTransaction`, `twriteContract`, `treadContract`, `deployContract`, and `writeContract` / `readContract` calls that route transparently need no encryption. An ECDSA account can keep using such a node for them.
- **Everything that needs encryption throws `EncryptionUnavailableError`** (`node is not ML-KEM-768 enabled (got 33-byte TEE key, expected 1184)`) when it is used: shielded writes, signed reads, `getEncryption()`, `getEncapsulatedKey()`, `encrypt()` and `decrypt()`. Nothing is sent before the error.
- **There is no fallback to ECDH.** The SDK only ever encrypts calldata with ML-KEM-768.
- **Transparent sends estimate gas unsigned.** With an encryption context, a local account estimates a transparent send through a signed, encrypted simulation, so the node sees the real sender and value. Without one the SDK uses a standard unsigned `eth_estimateGas`, as it does for JSON-RPC accounts. Seismic nodes ignore `from` and `value` there, so pass `gas` explicitly for payable or sender-dependent calls.

Use `isEncryptionAvailable(client)` to check up front:

```typescript
import {
  EncryptionUnavailableError,
  isEncryptionAvailable,
} from "seismic-viem";

if (!isEncryptionAvailable(walletClient)) {
  // transparent operations only
}

try {
  await walletClient.swriteContract({ address, abi, functionName, args });
} catch (err) {
  if (err instanceof EncryptionUnavailableError) {
    // the node does not serve an ML-KEM-768 key
  }
}
```

## Actions

### Shielded Wallet Actions

| Action                            | Description                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `writeContract(params)`           | Smart write -- inspects ABI for shielded params; encrypts if shielded, sends transparent otherwise                 |
| `swriteContract(params)`          | Force shielded write -- always encrypts calldata with the AES key before sending                                   |
| `twriteContract(params)`          | Transparent write -- always sends with plaintext calldata (unencrypted)                                            |
| `dwriteContract(params)`          | Send + inspect write -- broadcasts a real shielded tx and returns the plaintext tx, shielded tx, and `txHash`       |
| `readContract(params)`            | Smart read -- inspects ABI for shielded params; uses signed read if shielded, transparent read otherwise            |
| `sreadContract(params)`           | Force signed read -- always authenticated `eth_call` that proves the caller's identity                             |
| `treadContract(params)`           | Transparent read -- always standard unsigned call. Rejects `account` (Seismic zeroes out `from` on transparent `eth_call`); use `sreadContract` for sender-aware reads |
| `signedCall(params)`              | Low-level signed `eth_call`                                                                                        |
| `sendShieldedTransaction(params)` | Low-level shielded transaction send                                                                                |

### Encryption Actions

| Action                          | Description                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------- |
| `getEncryption()`               | Returns the AES encryption key used for shielded operations                     |
| `getEncapsulatedKey()`          | Returns the client's ML-KEM ciphertext (the `encapsulatedKey` tx field)         |
| `encrypt(plaintext, metadata)`  | Manual AES-GCM encryption using the derived key                                 |
| `decrypt(ciphertext, metadata)` | Manual AES-GCM decryption using the derived key                                 |

### Inherited Actions

The wallet client also includes all actions from `ShieldedPublicClient`:

- **Shielded public actions** -- `getTeePublicKey()`, `explorerUrl()`, etc.
- **Precompile actions** -- `rng()`, `ecdh()`, `aesGcmEncryption()`, `aesGcmDecryption()`, `hdfk()`, `secp256k1Signature()`
- **SRC20 actions** -- `watchSRC20Events()`, `watchSRC20EventsWithKey()`
- **Deposit contract actions** -- `getDepositRoot()`, `getDepositCount()`
- **Standard viem public actions** -- `getBlockNumber()`, `getBalance()`, `getBlock()`, etc.
- **Standard viem wallet actions** -- `sendTransaction()`, `signMessage()`, `signTypedData()`, etc.

{% hint style="info" %}
The wallet client automatically includes all public client actions -- you can call `getBlockNumber()`, `getBalance()`, etc. directly on it.

Use [`getNativeBalance()`](shielded-public-client.md#native-balance) for actual native funds. Ordinary `getBalance()` returns a compatibility placeholder on reth with PR #502; it is not a native or sUSDC funds check. Signing capability does not change ordinary `getBalance()` semantics.
{% endhint %}

## Examples

### Shielded Write

```typescript
import { createShieldedWalletClient, privateKeyToPqAccount } from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

const walletClient = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToPqAccount("0xYour32ByteSeed"),
});

// Shielded write: calldata is encrypted before submission
const hash = await walletClient.writeContract({
  address: "0xContractAddress",
  abi: contractAbi,
  functionName: "transfer",
  args: ["0xRecipient", 1000n],
});

const receipt = await walletClient.waitForTransactionReceipt({ hash });
console.log("Transaction confirmed in block:", receipt.blockNumber);
```

### Signed Read

```typescript
// Signed read: proves caller identity to the node
const balance = await walletClient.readContract({
  address: "0xContractAddress",
  abi: contractAbi,
  functionName: "balanceOf",
  args: ["0xMyAddress"],
});

console.log("Shielded balance:", balance);

// Transparent read: standard unsigned eth_call (no caller proof)
const totalSupply = await walletClient.treadContract({
  address: "0xContractAddress",
  abi: contractAbi,
  functionName: "totalSupply",
});

console.log("Total supply:", totalSupply);
```

### Reusing a Public Client

```typescript
import {
  createShieldedPublicClient,
  createShieldedWalletClient,
  privateKeyToPqAccount,
} from "seismic-viem";
import { seismicTestnet } from "seismic-viem";
import { http } from "viem";

// Create a shared public client
const publicClient = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});

// Reuse it across multiple wallet clients
const walletClient1 = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToPqAccount("0xSeed1"),
  publicClient,
});

const walletClient2 = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToPqAccount("0xSeed2"),
  publicClient,
});
```

### Send + Inspect Write

```typescript
// dwriteContract broadcasts a real shielded tx AND returns the plaintext
// and shielded tx views for inspection. txHash is a real on-chain hash.
const debugResult = await walletClient.dwriteContract({
  address: "0xContractAddress",
  abi: contractAbi,
  functionName: "transfer",
  args: ["0xRecipient", 1000n],
});

console.log("Plaintext tx:", debugResult.plaintextTx);
console.log("Shielded tx:", debugResult.shieldedTx);
console.log("Tx hash:", debugResult.txHash);
```

### Encryption Details

```typescript
const walletClient = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  account: privateKeyToPqAccount("0xYour32ByteSeed"),
});

// Access encryption details
const aesKey = walletClient.getEncryption();
const encapsulatedKey = walletClient.getEncapsulatedKey();
```

## `getEncryption()` Standalone Function

The encryption derivation logic is also available as a standalone function, separate from any client:

```typescript
import { getEncryption } from "seismic-viem";

const encryption = getEncryption(teePublicKey);
// encryption.aesKey           -- the derived AES-256 key
// encryption.responseAesKey   -- the AES-256 key for signed-read responses
// encryption.encapsulatedKey  -- the ML-KEM ciphertext sent to the TEE
```

| Parameter   | Type  | Required | Description                            |
| ----------- | ----- | -------- | -------------------------------------- |
| `networkPk` | `Hex` | Yes      | The TEE's ML-KEM-768 encapsulation key |

Returns `{ aesKey: Hex, responseAesKey: Hex, encapsulatedKey: Hex }`. Each call encapsulates a fresh secret, so the result is randomized.

This is useful when you need the encryption key material without constructing a full wallet client -- for example, to manually encrypt or decrypt data outside of the client's lifecycle.

## See Also

- [Shielded Public Client](shielded-public-client.md) -- Read-only client without private key
- [Deposit Contract](deposit-contract.md) -- Validator staking via `deposit()`
- [SRC20 Event Watching](src20.md) -- Watch and decrypt SRC20 token events
- [Encryption](encryption.md) -- Encryption utilities and `getEncryption()`
- [Chains](chains.md) -- Chain configurations for Seismic networks
- [Precompiles](precompiles.md) -- Precompile details and parameters
- [Contract Instance](contract-instance.md) -- Working with contract wrappers
