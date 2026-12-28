---
description: Install seismic-viem and configure viem peer dependency
icon: download
---

# Installation

## Prerequisites

| Requirement | Version | Notes                                                                                                  |
| ----------- | ------- | ------------------------------------------------------------------------------------------------------ |
| Node.js     | 20.19+  | LTS recommended; install via [nvm](https://github.com/nvm-sh/nvm) or [nodejs.org](https://nodejs.org/) |
| viem        | 2.x     | Peer dependency -- installed alongside seismic-viem                                                    |

Use viem `~2.23.12` with this SDK. This range includes the [EIP-7702 RPC quantity fix](https://github.com/wevm/viem/pull/3455) and retains the `contractAddress` authorization field that Seismic uses. Newer minor versions changed the authorization API.

## Install

Install `seismic-viem` alongside its `viem` peer dependency using your preferred package manager:

{% tabs %}
{% tab title="npm" %}

```bash
npm install seismic-viem viem@~2.23.12
```

{% endtab %}

{% tab title="yarn" %}

```bash
yarn add seismic-viem viem@~2.23.12
```

{% endtab %}

{% tab title="pnpm" %}

```bash
pnpm add seismic-viem viem@~2.23.12
```

{% endtab %}

{% tab title="bun" %}

```bash
bun add seismic-viem viem@~2.23.12
```

{% endtab %}
{% endtabs %}

## Dependencies

`seismic-viem` has a single peer dependency:

| Package | Version | Role                                                    |
| ------- | ------- | ------------------------------------------------------- |
| `viem`  | `~2.23.12` | Core Ethereum client library (transports, chains, ABIs) |

The following cryptographic libraries are bundled internally and do **not** need to be installed separately:

| Package               | Purpose                                        |
| --------------------- | ---------------------------------------------- |
| `@noble/hashes`       | SHA-256, HKDF, and other hash functions        |
| `@noble/curves`       | Elliptic curve operations (secp256k1, ECDH)    |
| `@noble/ciphers`      | AES-GCM encryption and decryption              |
| `@noble/post-quantum` | ML-KEM-768 encapsulation and ML-DSA-65 signing |
| `@scure/bip39`        | Mnemonic-to-seed for `mnemonicToPqAccount`     |

{% hint style="info" %}
The `@noble/*` and `@scure/*` packages handle all client-side cryptographic operations including ML-KEM key encapsulation with the TEE and AES-GCM calldata encryption. They are bundled as direct dependencies of seismic-viem, so you never need to install or import them yourself.
{% endhint %}

## Module Format

`seismic-viem` ships as both ESM and CJS with a single export entry point. TypeScript type declarations (`.d.ts`) are included -- no separate `@types/` package is needed.

```typescript
// ESM (recommended)
import { createShieldedWalletClient, seismicTestnet } from "seismic-viem";

// CJS
const { createShieldedWalletClient, seismicTestnet } = require("seismic-viem");
```

## Minimal Working Example

Create a new project and verify the installation:

```bash
mkdir my-seismic-app && cd my-seismic-app
npm init -y
npm install seismic-viem viem@~2.23.12
```

Create `index.ts`:

```typescript
import { http } from "viem";
import { createShieldedWalletClient, privateKeyToPqAccount, seismicTestnet } from "seismic-viem";

const client = await createShieldedWalletClient({
  chain: seismicTestnet,
  transport: http(),
  // A fresh 32-byte seed, never a key that was used for ECDSA.
  account: privateKeyToPqAccount("0xYour32ByteSeed"),
});

const blockNumber = await client.getBlockNumber();
console.log("Connected! Block:", blockNumber);
```

`privateKeyToPqAccount` takes a new 32-byte seed, not an existing Ethereum private key. See [Post-quantum account seeds](shielded-wallet-client.md#post-quantum-account-seeds).

Run it:

```bash
npx tsx index.ts
```

If you see a block number printed, the installation is working correctly.

## TypeScript

`seismic-viem` is written in TypeScript and ships its own type declarations. No additional configuration is required beyond a standard `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true
  }
}
```

{% hint style="info" %}
All exported types, interfaces, and function signatures are fully typed. Your editor will provide autocompletion and type checking for all seismic-viem APIs out of the box.
{% endhint %}

## Troubleshooting

### Peer Dependency Warning

If you see a peer dependency warning for `viem`, ensure you have a compatible 2.23.x patch installed:

```bash
npm ls viem
# Should show viem@2.23.12 or a later 2.23.x patch
```

### Node.js Version

`seismic-viem` requires Node.js 20.19 or newer. Its post-quantum dependency `@noble/post-quantum` (ML-DSA-65 and ML-KEM-768) declares `node >= 20.19.0` and needs the global Web Crypto API (`globalThis.crypto.getRandomValues`):

```bash
node --version
# Should be >= v20.19.0
```

### ESM/CJS Interop

If you encounter module resolution issues, ensure your `tsconfig.json` uses `"moduleResolution": "bundler"` or `"node16"`, and that your `package.json` has `"type": "module"` if using ESM.

## See Also

- [Chains](chains.md) -- Configure network connections
- [Seismic Viem Overview](./) -- Full SDK overview and architecture
- [seismic-react](../react/README.md) -- React hooks layer built on seismic-viem
