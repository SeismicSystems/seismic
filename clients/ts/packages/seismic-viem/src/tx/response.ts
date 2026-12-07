// Lookup responses are distinct from signing inputs: quantities are formatted
// like viem quantities, while the signed gas-payment choice remains public.
//
// By default, Ethereum-compatible JSON-RPC lookups (`eth_getTransactionByHash`,
// `eth_getBlockByNumber`, etc.) emit zero sentinel fields (`r: '0x0'`,
// `s: '0x0'`, `v: '0x0'`, `yParity: '0x0'`) for ML-DSA-65 transactions and omit
// `signatureScheme`/`pqPublicKey`/`pqSignature`. Passing the optional trailing
// `includePqSignatures: true` parameter (e.g. via `getTransactionWithPqSignature`
// or `getBlockWithPqSignatures`) includes those post-quantum fields alongside
// the sentinel values.
import type {
  Block,
  Hash,
  Hex,
  RpcBlock,
  RpcTransaction,
  Transaction,
  TransactionBase,
  TransactionEIP7702,
} from 'viem'
import { formatBlock, formatTransaction } from 'viem'

import type { GasPayment } from '@sviem/tx/gasPayment.ts'
import { normalizeGasPayment } from '@sviem/tx/gasPayment.ts'

/**
 * Optional post-quantum signature fields present when `includePqSignatures: true` is requested.
 *
 * The key and signature are named `pqPublicKey` / `pqSignature`, never
 * `publicKey` / `signature`: generic Ethereum tooling (ethers v6
 * `formatTransactionResponse`) parses any `signature` key on a transaction
 * object as a 64/65-byte ECDSA signature and throws on anything else.
 */
export type PqSignatureFields = {
  /** `'ml-dsa-65'` today; schemes this SDK does not know are passed through. */
  signatureScheme?: 'ml-dsa-65' | (string & {})
  pqPublicKey?: Hex
  pqSignature?: Hex
}

/** A formatted Seismic transaction, including its signed payment preference. */
export type SeismicTransaction<
  quantity = bigint,
  index = number,
  isPending extends boolean = boolean,
> = TransactionBase<quantity, index, isPending> &
  PqSignatureFields & {
    type: 'seismic'
    typeHex: '0x4a' | '0x4A'
    chainId: index
    gasPrice: quantity
    gasPayment: GasPayment
    encapsulatedKey: Hex
    encryptionNonce: quantity
    messageVersion: index
    recentBlockHash: Hash
    expiresAtBlock: quantity
    signedRead: boolean
    authorizationList?: TransactionEIP7702['authorizationList']
  }

/** Existing lookup APIs can return either Seismic or ordinary Ethereum txs. */
export type SeismicTransactionResponse =
  | SeismicTransaction
  | (Transaction & PqSignatureFields & { gasPayment?: undefined })

/** JSON-RPC quantities stay hex. */
export type RpcSeismicTransaction = Omit<
  SeismicTransaction<Hex, Hex>,
  'type' | 'typeHex' | 'authorizationList' | 'yParity'
> & {
  type: '0x4a' | '0x4A'
  yParity?: Hex
  authorizationList?: RpcTransaction['authorizationList']
}

export type RpcSeismicTransactionResponse =
  | (RpcTransaction & PqSignatureFields)
  | RpcSeismicTransaction

export type RpcSeismicBlock = Omit<RpcBlock, 'transactions'> & {
  transactions: (Hash | RpcSeismicTransactionResponse)[]
}

export type SeismicBlock = Omit<Block, 'transactions'> & {
  transactions: (Hash | SeismicTransactionResponse)[]
}

const extractPqFields = (transaction: PqSignatureFields): PqSignatureFields => {
  const fields: PqSignatureFields = {}
  if (transaction.signatureScheme !== undefined) {
    fields.signatureScheme = transaction.signatureScheme
  }
  if (transaction.pqPublicKey !== undefined) {
    fields.pqPublicKey = transaction.pqPublicKey
  }
  if (transaction.pqSignature !== undefined) {
    fields.pqSignature = transaction.pqSignature
  }
  return fields
}

export const formatSeismicTransactionResponse = (
  transaction: RpcSeismicTransactionResponse
): SeismicTransactionResponse => {
  // viem handles shared quantities, pending fields, signatures and EIP-7702.
  // Its standard type-name table does not include 0x4a; override that below.
  const pqFields = extractPqFields(transaction)
  const formatted = formatTransaction(transaction as RpcTransaction)
  if (transaction.type !== '0x4a' && transaction.type !== '0x4A') {
    return Object.keys(pqFields).length > 0
      ? { ...formatted, ...pqFields }
      : formatted
  }
  if (transaction.gasPayment === undefined) {
    throw new Error('Missing gasPayment in Seismic transaction response')
  }
  if (formatted.yParity === undefined) {
    throw new Error('Missing signature parity in Seismic transaction response')
  }
  return {
    ...formatted,
    ...pqFields,
    type: 'seismic',
    typeHex: transaction.type,
    chainId: Number(transaction.chainId),
    gasPrice: BigInt(transaction.gasPrice),
    yParity: formatted.yParity,
    gasPayment: normalizeGasPayment(transaction.gasPayment),
    encapsulatedKey: transaction.encapsulatedKey,
    encryptionNonce: BigInt(transaction.encryptionNonce),
    messageVersion: Number(transaction.messageVersion),
    recentBlockHash: transaction.recentBlockHash,
    expiresAtBlock: BigInt(transaction.expiresAtBlock),
    signedRead: transaction.signedRead,
  }
}

export const formatSeismicBlockResponse = (
  block: RpcSeismicBlock
): SeismicBlock => ({
  ...formatBlock({ ...block, transactions: [] }),
  transactions: (block.transactions ?? []).map((transaction) =>
    typeof transaction === 'string'
      ? transaction
      : formatSeismicTransactionResponse(transaction)
  ),
})
