# Seismic Client

Bun monorepo containing TypeScript client libraries for the [Seismic blockchain](https://seismic.systems) — a privacy-focused EVM chain that encrypts transaction calldata using AEAD (AES-GCM). The two published npm packages are **seismic-viem** (viem extensions) and **seismic-react** (wagmi-compatible React hooks).

## Build

### Mise

If you use mise, all you need is `mise install` which will install all the dependencies. cd'ing into this directory will automatically build the packages as well. You can also run `mise run build` to explicitly trigger a build.

### No Mise

Requires **Bun >=1.2.5**.

```bash
# If bun is not installed already:
curl -fsSL https://bun.sh/install | bash

bun install         # install dependencies
bun run build       # builds seismic-viem, seismic-encrypt, seismic-react, seismic-viem-tests
```

### Verify

```bash
ls packages/seismic-viem/dist/_cjs/index.js packages/seismic-react/dist/_esm/index.js
# Both files should exist
```

### Individual package builds

```bash
bun run viem:build       # packages/seismic-viem  (CJS + ESM + types)
bun run react:build      # packages/seismic-react (CJS + ESM + types)
bun run tests:build      # packages/seismic-viem-tests (ESM + types)
```

## Checks

```bash
bun run check            # typecheck + lint (runs everything below)
bun run typecheck        # tsc --noEmit on seismic-viem then seismic-react
bun run lint:check       # eslint + prettier (no auto-fix)
bun run lint             # eslint + prettier (with auto-fix)
```

Note: `react:typecheck` rebuilds seismic-viem first (it depends on the built types).

## Tests

### Integration tests (require a running node)

Tests live in `tests/seismic-viem/` and connect to an already-running node. The test runner auto-detects the chain from `eth_chainId`.

**Quick start** (mise starts the node for you):

```bash
mise run test::unit    # fast unit tests, no node required
mise run test::integration::sanvil  # starts sanvil, runs tests, stops sanvil
mise run test::integration::sreth   # starts reth, runs tests, stops reth
```

**Manual** (start a node yourself, then run tests):

```bash
# Terminal 1: start a node
sanvil                    # or: mise run sanvil::start (from seismic/ root)

# Terminal 2: run tests
bun run viem:test         # connects to http://127.0.0.1:8545 by default
```

**Environment variables**:
- `RPC_URL` — HTTP RPC URL (default: `http://127.0.0.1:8545`)
- `WS_URL` — WebSocket URL (default: derived from `RPC_URL` by replacing `http` with `ws`)

**Suites.** The live tests are written once, in `tests/seismic-viem/src/live-suite.ts`, and run per signing method by two files:

- `live-classic.test.ts` — every classic (secp256k1 ECDSA) signing method: a private key, the test mnemonic, an external signer (`toAccount`) and a node-managed JSON-RPC account. It also holds the `No signer` tests (precompiles, WebSocket, pure helpers).
- `live-pq.test.ts` — every post-quantum (ML-DSA-65) signing method: a seed (`privateKeyToPqAccount`), the test mnemonic (`mnemonicToPqAccount`), an external signer (`toPqAccount`) and a node-managed JSON-RPC account. These methods also run the tests only an ML-DSA-65 transaction can show (the `includePqSignatures` lookups). The file also holds the post-quantum node features (the `0x6B` precompile).

Under each signing method the tests are split by what they need from the node: `transparent` (no encrypted calldata) and `shielded (needs ML-KEM)` (shielded writes, signed reads, signed gas estimates). Every local signing method runs the complete body for its scheme. JSON-RPC accounts run the wallet actions that request node-side signing. The `test-sreth` CI matrix runs the two files on separate nodes within the ten-minute job limit.

Against a node that predates ML-KEM and ML-DSA (33-byte TEE key), `live-classic.test.ts` passes except for its `shielded (needs ML-KEM)` groups, and `live-pq.test.ts` fails. To check that, run without `--bail`:

```bash
RPC_URL=http://127.0.0.1:8545 bun run --cwd tests/seismic-viem test src/live-classic.test.ts
```

**Anvil tests** require `sanvil` on PATH (install via `sfoundryup`).

**Reth tests** run the binary at `SRETH_BIN` if set (CI sets it to a prebuilt nightly via the monorepo's [setup-sreth action](../../.github/actions/setup-sreth/action.yml)); otherwise the mise task builds and runs the sibling [seismic-reth](https://github.com/SeismicSystems/seismic-reth) checkout at `../../seismic-reth`.

The managed reth test daemon uses `clients/test-genesis/reth.json`, shared with the Python harness: a pinned copy of the seismic-reth dev genesis, which funds the test signers (the Anvil ECDSA accounts and the ML-DSA-65 accounts of the test mnemonic) from block 0. A reth binary built before that genesis does not fund them under `--chain dev`. Direct `sreth::start-local` retains its production default; pass `--chain` with the test genesis for manual SDK testing. See [`../test-genesis/README.md`](../test-genesis/README.md) before refreshing the fixture.

> **Note**: The `seismic-viem-tests` package still exports process management functions (`setupNode`, `buildNode`, etc.) for backward compatibility with seismic-reth and seismic-foundry. These are deprecated and will be removed in a future version.

### Docs

User-facing docs for seismic-viem and seismic-react live in the Seismic monorepo gitbook at [`seismic/docs/gitbook/clients/typescript/`](../../docs/gitbook/clients/typescript/). Edit those `.md` files directly -- there is no local dev server; GitBook publishes from the repo.

## Project Layout

Packages in this monorepo:

- **seismic-viem** (npm) — viem extensions for the Seismic blockchain. See [`packages/seismic-viem/ARCHITECTURE.md`](packages/seismic-viem/ARCHITECTURE.md) for the src/ layout, the 3-layer split (core / tx / extensions), and the transaction flow diagram.
- **seismic-react** (npm) — wagmi-compatible React hooks: `ShieldedWalletProvider`, `useShieldedWriteContract`, `useSignedReadContract`, `useShieldedContract`, RainbowKit integration.
- **seismic-viem-tests** (npm) — shared test utilities: node process management (`process/`) and reusable test functions (`tests/`).
- **seismic-bot** (internal) — Slack bot for faucet management.
- **seismic-spammer** (internal) — transaction load-testing tool.

Integration tests for seismic-viem live in `tests/seismic-viem/`.

## Code Style

**Prettier** (`.prettierrc.json`): 2-space indent, single quotes, no semicolons, 80-char width, trailing commas (ES5). Import sorting via `@trivago/prettier-plugin-sort-imports` with groups: types → external → relative (separated by blank lines).

**ESLint** (`eslint.config.cjs`): No relative import paths (`no-relative-import-paths` plugin), no unused imports. TypeScript-aware via `@typescript-eslint` with project service.

**TypeScript** (`tsconfig.base.json`, `tsconfig.json`): Shared base config with strict mode, NodeNext module resolution, ES2021 target. Each package extends the base and defines its own path aliases.

**TypeScript path aliases** — each package uses aliases instead of relative imports:

- `@sviem/*` → `seismic-viem/src/*`
- `@sreact/*` → `seismic-react/src/*`
- `@sviem-tests/*` → `seismic-viem-tests/src/*`

These are resolved at build time by `tsc-alias`.

**No `as any` casts.** Use concrete types instead. When bridging between viem's deeply generic types and runtime-dispatched implementations, use named concrete type aliases (e.g., `ConcreteWriteContractParameters`) with generics erased to their widest bounds, `Record<string, unknown>` for spreading untyped option bags, or `Parameters<typeof fn>[N]` to extract the expected parameter type from the target function. Reserve `@ts-expect-error` with a comment for the rare cases where TypeScript genuinely cannot follow the type narrowing.

## CI

GitHub Actions (monorepo [client-ts.yml](../../.github/workflows/client-ts.yml)), all jobs in parallel on hosted runners:

- **check**: lint + typecheck + build + unit tests
- **test-sanvil**: integration tests against sanvil (nightly binary via the setup-sfoundry action)
- **test-sreth**: integration tests against seismic-reth (prebuilt nightly binary via the setup-sreth action, passed to the mise task as `SRETH_BIN`)

## Key Concepts

- **Seismic TX type** (`0x4a` / 74): Custom transaction type with encryption fields (pubkey, nonce, messageVersion, recentBlockHash, expiresAtBlock, signedRead)
- **Shielded clients**: Wrappers around viem clients that handle ECDH key exchange with the node and AES-GCM encryption of calldata
- **SRC20**: Seismic's shielded ERC20 variant with encrypted transfer logs
- **Precompiles**: On-chain crypto primitives at addresses `0x64`–`0x69` (RNG, ECDH, HKDF, AES-GCM encrypt/decrypt, secp256k1)
- **Chain ID**: 5124 (testnet), 31337 (local anvil)

## Troubleshooting

| Problem                                                     | Fix                                                                                                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SRETH_ROOT env variable must be set to build reth`         | Set `SRETH_ROOT` to your seismic-reth repo path (with Rust/Cargo installed)                                                                                                                             |
| `react:typecheck` fails with missing types                  | Run `bun run viem:build` first — react typecheck depends on built viem types                                                                                                                            |
