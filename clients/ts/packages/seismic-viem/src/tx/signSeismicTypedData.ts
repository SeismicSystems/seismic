/**
 * EIP-712 typed-data signing path for Seismic transactions.
 *
 * The default local and JSON-RPC account paths both build this typed message.
 * Post-quantum accounts (`privateKeyToPqAccount`, `mnemonicToPqAccount`,
 * `toPqAccount`) sign locally and return `{ signatureScheme: 'ml-dsa-65',
 * pqPublicKey, pqSignature }`. Classical ECDSA local accounts and wallet accounts
 * (MetaMask, WalletConnect, Ledger, Trezor, Privy, etc.) sign locally or via
 * `eth_signTypedData_v4` and return `{ r, s, yParity }`. The caller forwards
 * `{ data: typedData, signature }` to `eth_sendRawTransaction` / `eth_call`.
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
  numberToHex,
  parseSignature,
} from 'viem'
import { SignTypedDataParameters, signTypedData } from 'viem/actions'

import {
  type PqLocalAccount,
  isPqAccount,
  splitPqSignature,
} from '@sviem/accounts/pqAccount.ts'
import {
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  txKem,
} from '@sviem/crypto/pq.ts'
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

const PQ_COMBINED_HEX_LENGTH =
  2 + 2 * (TX_PUBLIC_KEY_LENGTH + TX_SIGNATURE_LENGTH)

const seismicTxTypedData = <
  typedData extends TypedData | Record<string, unknown>,
  primaryType extends keyof typedData | 'EIP712Domain',
  account extends Account | undefined,
>(
  tx: TransactionSerializableSeismic,
  { allowAuthorizationList }: { allowAuthorizationList: boolean }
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
  if (!allowAuthorizationList && tx.authorizationList?.length) {
    throw new Error('Authorization lists cannot be post-quantum signed')
  }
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

export type EcdsaTypedDataSignature = {
  r: Hex
  s: Hex
  yParity: Hex
}

/**
 * The node's JSON form of an ML-DSA-65 signature, as carried in the
 * `signature` field of a typed-data request and on transaction objects.
 */
export type PqTypedDataSignature = {
  signatureScheme: 'ml-dsa-65'
  pqPublicKey: Hex
  pqSignature: Hex
}

export type SeismicTypedDataSignature =
  | PqTypedDataSignature
  | EcdsaTypedDataSignature

type SignatureForAccount<TAccount extends Account> =
  TAccount extends PqLocalAccount
    ? PqTypedDataSignature
    : SeismicTypedDataSignature

/**
 * Builds the EIP-712 typed-data envelope for a Seismic tx and asks the
 * account/wallet to sign it (locally or via `eth_signTypedData_v4`).
 *
 * Returns both the typed-data payload and the parsed signature:
 * - Post-quantum (ML-DSA-65): `{ signatureScheme: 'ml-dsa-65', pqPublicKey, pqSignature }`
 * - Classical ECDSA: `{ r, s, yParity }`
 *
 * Callers forward `{ data: typedData, signature }` to the node — the node
 * reconstructs the Seismic tx from the typed data and verifies/recovers the sender.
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
  TSigner extends Account = TAccount,
>(
  client: Client<TTransport, TChain, TAccount>,
  tx: TransactionSerializableSeismic,
  signingAccount?: TSigner
): Promise<{
  typedData: SignTypedDataParameters<typedData, primaryType, TAccount>
  signature: SignatureForAccount<TSigner>
}> => {
  const account = signingAccount ?? client.account
  const pqAccount = isPqAccount(account)
  const typedData = seismicTxTypedData(tx, {
    allowAuthorizationList: !pqAccount,
  })
  const encodedSignature = await signTypedData(client, {
    ...typedData,
    account,
  })

  if (pqAccount || encodedSignature.length === PQ_COMBINED_HEX_LENGTH) {
    if (tx.authorizationList?.length) {
      throw new Error('Authorization lists cannot be post-quantum signed')
    }
    const { publicKey, signature } = splitPqSignature(encodedSignature)
    const pqSig: PqTypedDataSignature = {
      signatureScheme: 'ml-dsa-65',
      pqPublicKey: publicKey,
      pqSignature: signature,
    }
    return {
      // @ts-ignore
      typedData,
      signature: pqSig as SignatureForAccount<TSigner>,
    }
  }

  const { r, s, yParity } = parseSignature(encodedSignature)
  const ecdsaSig: EcdsaTypedDataSignature = {
    r,
    s,
    yParity: numberToHex(yParity),
  }
  return {
    // @ts-ignore
    typedData,
    signature: ecdsaSig as SignatureForAccount<TSigner>,
  }
}
