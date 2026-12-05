---
description: Select native funds or a registered token for each Seismic transaction
icon: gas-pump
---

# Gas Payment

`gasPayment` is an optional **top-level request option**. Omission resolves to Auto before signing; the signed Seismic wire field is always present.

```typescript
import type { GasPayment } from 'seismic-viem';
import type { Address } from 'viem';

const gasTokenAddress: Address = '0xYourGasTokenAddress';
const payment: GasPayment = { type: 'token', token: gasTokenAddress };

await client.sendShieldedTransaction({
  to: '0xYourContractAddress',
  data: calldata,
  gasPayment: payment,
});

await token.swrite.transfer(
  ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 1000n],
  { gasPayment: payment },
);
```

Replace placeholder addresses with valid 20-byte addresses.

| Choice                              | Meaning                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------- |
| Omitted or `{ type: 'auto' }`       | Native funds first, then eligible active registry tokens in insertion order |
| `{ type: 'native' }`                | Native funds only; no token fallback                                        |
| `{ type: 'token', token: address }` | Exactly this registered token; no fallback                                  |

Token addresses must be nonzero. Auto/Native cannot carry a token, and unknown tags or extra properties are rejected. The fee token need not be the contract being called; for proxies, select the registered proxy address, not its implementation.

## Supported paths

The option is forwarded by `sendShieldedTransaction`, `shieldedWriteContract`, `shieldedWriteContractDebug`, wallet `swriteContract`/`dwriteContract`, contract `.swrite`/`.dwrite`, `signedCall`, `signedReadContract`, and contract `.sread`. Separately signed gas-estimation transactions use the same choice. Debug transaction views include the resolved choice.

Smart `.write`/`.read` routing remains based on the ABI. If it chooses the transparent path, only Auto is accepted: standard Ethereum envelopes cannot authenticate Native or Token selection. Use `.swrite`/`.sread` or the corresponding explicit shielded wallet helpers when you need a non-Auto selector. Non-Auto requests are rejected rather than silently dropped or routed differently.

React's `useShieldedWriteContract` and `useSignedReadContract` accept the same `gasPayment` option.

## Transaction lookup responses

Existing `getTransaction` hash and block/index lookups, plus `getBlock({ includeTransactions: true })`, expose typed Seismic responses when the client uses an exported Seismic chain or chain factory. This includes ordinary Viem public clients and Seismic shielded public/wallet clients, for local and remote chains. Keep the chain's inferred type rather than widening it to generic `Chain`.

```typescript
import { createShieldedPublicClient, seismicTestnet } from 'seismic-viem';
import type { GasPayment } from 'seismic-viem';
import { http } from 'viem';

const client = createShieldedPublicClient({
  chain: seismicTestnet,
  transport: http(),
});
const tx = await client.getTransaction({ hash: txHash });
if (tx.type === 'seismic') {
  const payment: GasPayment = tx.gasPayment;
  if (payment.type === 'token') console.log(payment.token);
}
const block = await client.getBlock({
  blockNumber: 1n,
  includeTransactions: true,
});
for (const transaction of block.transactions) {
  if (transaction.type === 'seismic') console.log(transaction.gasPayment);
}
```

`SeismicTransaction` describes the Seismic branch; `SeismicTransactionResponse` is the union with ordinary Ethereum transactions. `RpcSeismicTransaction` and `RpcSeismicTransactionResponse` describe the unformatted RPC shapes.

| Seismic response field                 | Formatted type                                                   |
| -------------------------------------- | ---------------------------------------------------------------- |
| `type` / `typeHex`                     | `'seismic'` / the original `'0x4a'` or `'0x4A'`                  |
| `gasPayment`                           | Tagged `GasPayment`; Token addresses normalized to checksum form |
| `encapsulatedKey` / `recentBlockHash`  | Hex strings                                                      |
| `encryptionNonce` / `expiresAtBlock`   | `bigint`                                                         |
| `messageVersion`                       | `number`                                                         |
| `signedRead`                           | `boolean`                                                        |
| `signatureScheme` / `publicKey` / `signature` (optional) | Present on ML-DSA-65 txs when `includePqSignatures: true` is passed (via `getTransactionWithPqSignature` / `getBlockWithPqSignatures`); omitted by default with `r`/`s`/`v`/`yParity` set to zero sentinels for Ethereum compatibility |

Standard quantities, pending/null fields, and authorization entries follow Viem formatting. Ordinary Ethereum responses retain stock formatting and have no Seismic selector. Hash-only blocks remain arrays of hashes. A Seismic response missing the mandatory selector is rejected, not silently defaulted to Auto.

The response contains the **signed preference**, not a report of the asset Auto ultimately selected. It remains public metadata and does not reveal decrypted calldata. Formatted lookup responses are not signing inputs; in particular, the response's encryption nonce is a quantity rather than a twelve-byte signing/encryption value.

## Standalone encryption with seismic-encrypt

`seismic-encrypt` 0.2.0 and later encrypts calldata the same way as the shielded client: it encapsulates a fresh secret to the TEE's ML-KEM-768 key and puts the 1088-byte ciphertext in `seismicTx.encapsulatedKey`. Earlier versions sent a 33-byte secp256k1 `encryptionPubkey` (ECDH) and took an `encryptionPrivateKey` option; both are removed, and a post-quantum node rejects the old key.

If you use `seismic-encrypt` with an ordinary Viem client instead of a shielded client, pass the same tagged choice **inside `tx`**:

```typescript
import { encryptSeismicTx, serializeSeismicTx } from 'seismic-encrypt';
import type { GasPayment, SeismicTxSerializer } from 'seismic-encrypt';
import type { Address } from 'viem';

const gasTokenAddress: Address = '0xYourGasTokenAddress';
const payment: GasPayment = { type: 'token', token: gasTokenAddress };
const { seismicTx } = await encryptSeismicTx({
  tx: { ...tx, gasPayment: payment },
  sender: account.address,
  rpcUrl,
});
const signed = await account.signTransaction<SeismicTxSerializer>(seismicTx, {
  serializer: serializeSeismicTx,
});
```

Replace the placeholder address with a valid registered token address. Omission resolves to Auto; `seismicTx.gasPayment` is always present. Both `unsignedSerializedTx` and the `serialize(signature)` result include the mandatory selector immediately after gas. The lower-level `serializeSeismicTx` follows the same rules. Invalid selectors are rejected, and the selector does not alter encryption AAD.

The exported `SeismicTxSerializer` type lets Viem accept the custom transaction format without unsafe casts. Signatures may supply either `v` or `yParity`; the returned `serialize()` helper also supports the unsigned signing-hash pass. ESM and CommonJS consumers use the same public package API.

The standalone helper requires an explicit `tx.gas` and preserves it; it does **not** estimate gas or apply the automatic ciphertext-gas bound described below. The caller remains responsible for supplying enough gas for encrypted-input admission and execution, including `TX_SIGNATURE_GAS` (84,176) when the transaction is signed by a post-quantum account.

## Automatic gas limits

When `gas` is omitted on a shielded write, the SDK signs a separate read-only estimation twin, asks the node for its `estimate`, then sets the final transaction's gas limit to:

```text
max(estimate + max(0, wire.intrinsic − plain.intrinsic), max(wire.intrinsic, wire.floor))
```

- `plain.intrinsic` is the intrinsic gas of the **plaintext calldata**.
- `wire.intrinsic` and `wire.floor` are the intrinsic gas and the calldata gas floor of the **final write ciphertext**, not of the separately encrypted estimation request.

The first term tops the estimate up by the extra intrinsic gas the ciphertext costs over the plaintext (it is 16 bytes longer and almost all nonzero), so the execution gas is still there after the wire bytes are charged. The second term is the encrypted-input admission minimum.

Intrinsic gas is `21,000` (`53,000` plus `2` per 32-byte initcode word for a contract creation) plus `4` per calldata token plus `25,000` per authorization; the floor is `21,000` plus `10` per token. A zero byte is one token, a nonzero byte four. This mirrors the current Seismic pool, which uses Prague intrinsic gas and the calldata gas floor; Seismic ignores access-list charges. For post-quantum (ML-DSA-65) accounts, both also include `TX_SIGNATURE_GAS` (84,176 gas, at 16 gas per byte of the public key and signature); classical ECDSA accounts pay `0` extra signature gas. This bound is conservative on pre-Prague nodes. It prevents cheap plaintext executions from being rejected because their encrypted input has a higher admission minimum.

An explicit `gas` value is preserved, even if the node will reject it as too low. Raising the automatically selected limit can increase the upfront fee reserve, but does not itself charge the full limit. Signed calls and transparent transaction paths are unchanged.

## Public signed metadata

The selector is public, authenticated metadata, **not encrypted**. It does not belong in `securityParams`, `SeismicElements`, or AEAD/AAD. Selecting a different fee asset does not change the native-wei meaning of `value`, `gasPrice`, or receipt gas fields.

The registry's token decimals determine fee conversion. At the fixed protocol rate, token fees are rounded up: `ceil(native_wei_fee / 10^(18 - decimals))`. Registration does not mint tokens or ensure that the sender has an eligible balance.

Signed calls and gas estimates carry this field but do not charge canonical state or consume a transaction nonce.

## Node compatibility

This SDK format requires a node that supports the mandatory selector. Upgrading the SDK allows existing application calls to omit the option and get Auto; it does **not** make old, already-signed raw/EIP-712 messages valid on new-format nodes. Standard Ethereum transaction encoding is unchanged. No custom raw decoder or old-wire compatibility mode is added.
