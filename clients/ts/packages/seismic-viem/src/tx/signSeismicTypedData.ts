/**
 * EIP-712 typed-data signing path for Seismic transactions.
 *
 * The default local and JSON-RPC account paths both build this typed message.
 * Private-key accounts sign locally; wallet accounts sign via
 * eth_signTypedData_v4. The signature must be post-quantum
 * (`public_key ‖ signature`), so ECDSA-only wallets (MetaMask, WalletConnect,
 * Ledger, Trezor, etc.) cannot use this path. The caller forwards
 * `{ typedData, signature }` to eth_sendRawTransaction / eth_call.
 *
 * Raw-signing fallbacks use the serializer instead. See tx/sendShielded.ts
 * and tx/signedCall.ts for the existing signing-mode branches; gas-payment
 * selection does not change those defaults.
 */
import {
  Account,
  Chain,
  Client,
  Hex,
  Transport,
  TypedData,
  keccak256,
} from 'viem'
import { SignTypedDataParameters, signTypedData } from 'viem/actions'

import { splitPqSignature } from '@sviem/accounts/pqAccount.ts'
import { txKem } from '@sviem/crypto/pq.ts'
import {
  gasPaymentTypedData,
  normalizeGasPayment,
} from '@sviem/tx/gasPayment.ts'
import {
  type TransactionSerializableSeismic,
  type TxSeismic,
  encodeAuthorizationList,
  seismicTypedData,
} from '@sviem/tx/seismicTx.ts'

/**
 * Seismic `messageVersion` selector embedded in the tx.
 *
 *  - `0` — raw serialized Seismic tx signed by a local account
 *  - `1` — reserved for personal_sign (ledger/trezor friendly)
 *  - `2` — EIP-712 typed-data signing (this module's path)
 */
export const TYPED_DATA_MESSAGE_VERSION: number = 2

const seismicTxTypedData = <
  typedData extends TypedData | Record<string, unknown>,
  primaryType extends keyof typedData | 'EIP712Domain',
  account extends Account | undefined,
>(
  tx: TransactionSerializableSeismic
): SignTypedDataParameters<typedData, primaryType, account> => {
  if (tx.chainId === undefined) {
    throw new Error('Seismic transactions require chainId argument')
  }
  if (tx.encapsulatedKey === undefined) {
    throw new Error('Seismic transactions require encapsulatedKey argument')
  }
  if (tx.encapsulatedKey.length !== 2 + 2 * txKem.lengths.cipherText!) {
    throw new Error('Invalid encapsulated key width')
  }
  if (tx.authorizationList?.length)
    throw new Error('Authorization lists cannot be post-quantum signed')
  if (tx.encryptionNonce === undefined) {
    throw new Error('Seismic transactions require encryptionNonce argument')
  }
  if (tx.recentBlockHash === undefined) {
    throw new Error('Seismic transactions require recentBlockHash')
  }
  if (tx.expiresAtBlock === undefined) {
    throw new Error('Seismic transactions require expiresAtBlock')
  }
  if (tx.signedRead === undefined) {
    throw new Error('Seismic transactions require signedRead')
  }
  const isCreate = tx.to === undefined || tx.to === null
  const message: TxSeismic = {
    chainId: tx.chainId,
    nonce: tx.nonce !== undefined ? BigInt(tx.nonce) : undefined,
    gasPrice: tx.gasPrice && BigInt(tx.gasPrice),
    gasLimit: tx.gas && BigInt(tx.gas),
    gasPayment: gasPaymentTypedData(normalizeGasPayment(tx.gasPayment)),
    to: isCreate ? '0x0000000000000000000000000000000000000000' : tx.to,
    isCreate,
    value: tx.value ? BigInt(tx.value) : 0n,
    input: tx.data ?? '0x',
    encapsulatedKey: tx.encapsulatedKey,
    encryptionNonce: tx.encryptionNonce,
    messageVersion:
      (tx.messageVersion ?? 0) >= 2
        ? tx.messageVersion!
        : TYPED_DATA_MESSAGE_VERSION,
    recentBlockHash: tx.recentBlockHash,
    expiresAtBlock: tx.expiresAtBlock,
    signedRead: tx.signedRead,
    authorizationListHash: keccak256(
      encodeAuthorizationList(
        tx.authorizationList as TxSeismic['authorizationList']
      )
    ),
  }

  // The wallet action exposes the caller's generic typed-data parameters.
  // @ts-ignore
  return seismicTypedData(message)
}

type PqSignature = {
  publicKey: Hex
  signature: Hex
}

/**
 * Builds the EIP-712 typed-data envelope for a Seismic tx and asks the
 * wallet to sign it via `eth_signTypedData_v4`.
 *
 * Returns both the typed-data payload and the split signature (`publicKey`,
 * `signature`). Callers forward the pair to the node as the tx's
 * `serializedTransaction` — the node reconstructs the Seismic tx from the
 * typed data and verifies the signature.
 *
 * Throws if the tx is missing any field required by the EIP-712 schema
 * (`chainId`, `encapsulatedKey`, `encryptionNonce`, `recentBlockHash`,
 * `expiresAtBlock`, `signedRead`) — `buildTxSeismicMetadata` fills these.
 */
export const signSeismicTxTypedData = async <
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
  typedData extends TypedData | Record<string, unknown>,
  primaryType extends keyof typedData | 'EIP712Domain',
>(
  client: Client<TTransport, TChain, TAccount>,
  tx: TransactionSerializableSeismic
): Promise<{
  typedData: SignTypedDataParameters<typedData, primaryType, TAccount>
  signature: PqSignature
}> => {
  const typedData = seismicTxTypedData(tx)
  const encodedSignature = await signTypedData(client, typedData)
  return {
    // @ts-ignore
    typedData,
    signature: splitPqSignature(encodedSignature),
  }
}
