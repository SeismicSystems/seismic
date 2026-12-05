# SDK test genesis

`reth.json` is the shared execution-layer genesis for the Python and TypeScript
SDK integration tests. It is **not** a network founding template.

It is an unmodified copy of [seismic-reth's dev genesis at
`5bb81d89992634aa5c123f7ed4fa33b2b392b568`](https://github.com/SeismicSystems/seismic-reth/blob/5bb81d89992634aa5c123f7ed4fa33b2b392b568/crates/seismic/chainspec/res/genesis/dev.json).
From that revision on, the dev genesis itself funds every account the SDK tests
sign with, each with 1,000,000 native tokens (`0xD3C21BCECCEDA1000000` wei):

- the ten standard Anvil ECDSA accounts of the test mnemonic, including account
  zero, `0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266`;
- the ML-DSA-65 accounts of the same mnemonic at `m/44'/5124'/0'/0'/i'` for
  `i` in 0..19, including account zero,
  `0xdac2eeA5223bdBAF674052f58B48504D8b4fdC03`. Account 6,
  `0x477Ab7fF4f9935aF0eFB95ed25DDB0Fdc8227D2D`, is the exception: the dev
  genesis lists it with no native balance.

It also funds both governance addresses:
`0xbe4e8867456df63a917746fa59246636095791ff`, which owns the registries, and
`0xd412c5ecd343e264381ff15afc0ad78a67b79f35`, which owned them before it. So
the fixture adds no allocation of its own. All allocations, predeploy code,
storage, and chain settings are the production ones, and so is the genesis
hash.

The fixture is still passed explicitly, as `--dev --chain <this file>`, so that
the funding does not depend on the binary under test: a seismic-reth built
before that revision (the nightly CI runs, until it catches up) has a built-in
`--chain dev` that funds none of these keys. `--dev` only enables auto-mining.
No Summit process or consensus-genesis hash pin is used by these SDK tests.

## Consumers

- Python's `tests/integration/conftest.py` resolves this file relative to itself,
  independently of the working directory.
- The root `pitchfork.toml` passes this file to `sreth::start-local` for the
  TypeScript `test::integration::sreth` task. Direct `sreth::start-local` keeps
  its production `--chain dev` default.
- Sanvil and tests against externally managed nodes are unchanged. An external
  node must fund the test signers explicitly.

## Refreshing

When adopting a new reth genesis/predeploy revision, copy its `dev.json` here
unchanged. Do not add allocations here or change the production genesis to
accommodate tests. Update the pinned source link and the canonical production
digest in `clients/py/tests/test_reth_genesis.py` together, then run both SDK
integration suites against the intended reth binary.

The regression test checks the digest of the entire genesis, so no change to
funding, contracts, storage, or network settings can silently enter the test
fixture, and checks that both account zeros are funded. Its digest is SHA-256
of the source parsed and serialized with Python's
`json.dumps(genesis, sort_keys=True, separators=(",", ":"))`.
