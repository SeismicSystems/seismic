---
description: >-
  TypeScript client library for Seismic, composing with viem to add shielded
  transactions, encrypted calldata, and signed reads.
icon: plug
---

# Seismic Viem

Low-level TypeScript SDK for [Seismic](https://seismic.systems), built on [viem](https://viem.sh/) 2.x. Provides shielded public and wallet clients, encrypted contract interactions, signed reads, chain configs, and precompile access. This is the foundation that [seismic-react](../react/README.md) builds upon.

```bash
npm install seismic-viem viem@~2.23.12
```

`parseSeismicSignedTransaction(raw)` verifies the transaction signature and returns its sender. For a pooled EIP-4844 transaction it reads the signed payload inside the network wrapper and checks the sidecar lengths. Nodes verify blob commitments and KZG proofs separately.

## Quick Example

```typescript
import { http } from "viem";
import { createShieldedWalletClient, privateKeyToPqAccount, seismicTestnet } from "seismic-viem";

// Post-quantum (ML-DSA-65) accounts are recommended by default.
// Standard viem ECDSA accounts (privateKeyToAccount, MetaMask, Ledger, Privy, Foundry) are also supported.
const client = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  // A fresh 32-byte seed, never a key that was used for ECDSA.
  account: privateKeyToPqAccount("0xYour32ByteSeed"),
});

// Smart write — auto-detects shielded params, encrypts only when needed
const hash = await client.writeContract({
  address: "0x...",
  abi: myContractAbi,
  functionName: "transfer", // has suint256/saddress params → encrypted automatically
  args: ["0x...", 100n],
});

// Smart read — auto-detects shielded params, uses signed read only when needed
const balance = await client.readContract({
  address: "0x...",
  abi: myContractAbi,
  functionName: "balanceOf", // has saddress param → signed read automatically
  args: ["0x..."],
});
```

{% hint style="warning" %}
The argument of `privateKeyToPqAccount` is a new 32-byte seed, not an existing Ethereum private key. See [Post-quantum account seeds](shielded-wallet-client.md#post-quantum-account-seeds).
{% endhint %}

## Architecture

```
seismic-viem
├── Client Layer
│   ├── createShieldedPublicClient  — read-only, TEE key, precompiles
│   └── createShieldedWalletClient  — full capabilities, encryption pipeline
├── Contract Layer
│   ├── getShieldedContract          — .read / .write (smart) / .sread / .swrite (force shielded) / .tread / .twrite (force transparent) / .dwrite
│   ├── shieldedWriteContract        — standalone encrypted write
│   └── signedReadContract           — standalone signed read
├── Chain Configs
│   ├── seismicTestnet               — public testnet (chain ID 5124)
│   ├── sanvil                       — local dev (chain ID 31337)
│   └── createSeismicDevnet          — custom chain factory
├── Encryption
│   ├── getEncryption                — ML-KEM encapsulation → AES key
│   └── AesGcmCrypto                 — encrypt/decrypt calldata
└── Precompiles
    ├── rng                          — random number generation
    ├── ecdh                         — key exchange
    ├── aesGcmEncrypt / Decrypt      — on-chain encryption
    ├── hkdf                         — key derivation
    └── secp256k1Sig                 — signature generation
```

## Documentation Navigation

### Getting Started

| Section                             | Description                                           |
| ----------------------------------- | ----------------------------------------------------- |
| **[Installation](installation.md)** | Install seismic-viem, configure viem peer dependency  |
| **[Chains](chains.md)**             | Pre-configured chain definitions for Seismic networks |

### Client Reference

| Section                    | Description                                                           |
| -------------------------- | --------------------------------------------------------------------- |
| **Shielded Public Client** | Read-only client with TEE key exchange and precompile access          |
| **Shielded Wallet Client** | Full-featured client with encryption pipeline and transaction signing |

### Contract Interaction

| Section               | Description                                                                 |
| --------------------- | --------------------------------------------------------------------------- |
| **Contract Instance** | `getShieldedContract` for `.read`, `.write` (smart), `.sread`, `.swrite` (force shielded), `.tread`, `.twrite` (force transparent), `.dwrite` |
| **Shielded Writes**   | Encrypt calldata and send Seismic transactions (type 0x4A)                  |
| **Signed Reads**      | Prove caller identity in `eth_call` via `seismic_call`                      |

### Infrastructure

| Section                 | Description                                                     |
| ----------------------- | --------------------------------------------------------------- |
| **[Chains](chains.md)** | `seismicTestnet`, `sanvil`, `createSeismicDevnet` chain configs |
| **Encryption**          | ML-KEM key encapsulation, AES-GCM calldata encryption           |
| **Precompiles**         | RNG, ECDH, AES-GCM, HKDF, secp256k1 signing precompile bindings |

## Features

- **Shielded Transactions** -- Encrypt calldata with the TEE's ML-KEM-768 encapsulation key and AES-GCM before sending (applies to both post-quantum and ECDSA accounts)
- **Post-Quantum Default with ECDSA Compatibility** -- Recommended ML-DSA-65 accounts (`privateKeyToPqAccount`, `mnemonicToPqAccount`) alongside full compatibility with existing Ethereum ECDSA wallets (MetaMask, Ledger, Privy, Foundry, viem `privateKeyToAccount`)
- **Signed Reads** -- Prove identity in `eth_call` with signed read requests
- **Two Client Types** -- `createShieldedPublicClient` (read-only) and `createShieldedWalletClient` (full capabilities)
- **Smart Routing** -- `.read` and `.write` auto-detect shielded parameters and route to the correct path
- **Contract Abstraction** -- `getShieldedContract` provides `.read`, `.write` (smart), `.sread`, `.swrite` (force shielded), `.tread`, `.twrite` (force transparent), and `.dwrite` methods
- **Automatic Encryption Pipeline** -- Calldata encryption handled transparently in the client layer
- **Type 0x4A Transactions** -- Native support for Seismic transaction type with custom chain formatters
- **Precompile Bindings** -- TypeScript wrappers for all Seismic precompiles (RNG, ECDH, AES-GCM, HKDF, secp256k1, ML-DSA-65 verification)
- **Chain Configs** -- Pre-configured chain definitions for testnet, local dev, and custom devnets
- **Full viem Compatibility** -- All standard viem client methods work unchanged

## Quick Links

### By Task

- **Create a wallet client** -> Shielded Wallet Client
- **Create a read-only client** -> Shielded Public Client
- **Interact with a contract** -> Contract Instance
- **Send an encrypted transaction** -> Shielded Writes
- **Read with identity proof** -> Signed Reads
- **Connect to a network** -> [Chains](chains.md)
- **Understand calldata encryption** -> Encryption
- **Install the package** -> [Installation](installation.md)

### By Component

- **Client types** -> Shielded Public Client, Shielded Wallet Client
- **Contract interaction** -> Contract Instance, Shielded Writes, Signed Reads
- **Chains** -> [Chains](chains.md) (`seismicTestnet`, `sanvil`, `createSeismicDevnet`)
- **Encryption** -> Encryption (`getEncryption`, `AesGcmCrypto`)
- **Precompiles** -> Precompiles (`rng`, `ecdh`, `aesGcmEncrypt`, `hkdf`, `secp256k1Sig`)

## Comparison with seismic-react

| Aspect               | seismic-viem                          | seismic-react                                 |
| -------------------- | ------------------------------------- | --------------------------------------------- |
| **Level**            | Low-level SDK                         | React hooks layer                             |
| **Framework**        | Framework-agnostic TypeScript         | React 18+                                     |
| **Foundation**       | Built directly on viem 2.x            | Built on seismic-viem + wagmi                 |
| **Client creation**  | Manual (`createShieldedWalletClient`) | Automatic via `ShieldedWalletProvider`        |
| **State management** | Manual                                | React hooks (`useShieldedWallet`, etc.)       |
| **Use when**         | Server-side, scripts, non-React apps  | React applications                            |

{% hint style="info" %}
If you are building a React application, consider using [seismic-react](../react/README.md) which provides React hooks on top of seismic-viem. For Node.js scripts, server-side code, or non-React frontends, use seismic-viem directly.
{% endhint %}

## Next Steps

1. **[Install seismic-viem](installation.md)** -- Add the package to your project
2. **[Configure a chain](chains.md)** -- Connect to testnet or local dev
3. **Create a shielded wallet client** -- Connect with full capabilities
4. **Understand encryption** -- Learn how calldata encryption works
5. **Interact with contracts** -- Use `getShieldedContract` for reads and writes
6. **Explore precompiles** -- Access on-chain RNG, ECDH, and AES-GCM
