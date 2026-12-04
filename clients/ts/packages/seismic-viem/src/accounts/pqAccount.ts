/**
 * Post-quantum accounts. A signed transaction of every accepted type is
 *
 *   type_byte ‖ rlp([tx fields…, public_key, signature])
 *
 * signed over the typed envelope digest (EIP-712 for Seismic version 2 and later).
 * The sender is `keccak256(public_key)[12..]`. Messages and typed data are
 * signed over their usual digests and return `public_key ‖ signature`.
 */
import type { Hex, LocalAccount } from 'viem'
import {
  bytesToHex,
  concatHex,
  fromRlp,
  hashMessage,
  hashTypedData,
  hexToBytes,
  keccak256,
  serializeTransaction,
  sliceHex,
  toRlp,
  zeroAddress,
} from 'viem'
import { HDKey, toAccount } from 'viem/accounts'

import { mnemonicToSeedSync } from '@scure/bip39'
import {
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  addressFromPublicKey,
  txKem,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'
import { seismicTypedData } from '@sviem/tx/seismicTx.ts'

/** Typed envelopes the chain accepts: EIP-2930, EIP-1559 and Seismic. */
const PQ_TX_TYPES: Hex[] = ['0x01', '0x02', '0x4a']

/** BIP-32 path of a signing seed. Every level is hardened. */
export const pqHdPath = (addressIndex: number): string =>
  `m/44'/5124'/0'/0'/${addressIndex}'`

type RlpItem = Hex | readonly RlpItem[]

const splitTyped = (serialized: Hex) => {
  const type = sliceHex(serialized, 0, 1)
  if (!PQ_TX_TYPES.includes(type)) {
    throw new Error(`Transaction type ${type} cannot be post-quantum signed`)
  }
  const fields = fromRlp(sliceHex(serialized, 1), 'hex') as RlpItem[]
  if (
    !Array.isArray(fields) ||
    toRlp(fields) !== sliceHex(serialized, 1).toLowerCase()
  ) {
    throw new Error('Expected a canonical RLP transaction list')
  }
  return { type, fields }
}

function bytes(item: RlpItem, length?: number): Hex {
  if (
    typeof item !== 'string' ||
    (length !== undefined && item.length !== 2 + 2 * length)
  ) {
    throw new Error('Invalid transaction field width')
  }
  return item
}

function uint(item: RlpItem, width: number): bigint {
  const hex = bytes(item)
  if (hex.startsWith('0x00') || hex.length > 2 + 2 * width)
    throw new Error('Invalid transaction integer')
  return hex === '0x' ? 0n : BigInt(hex)
}

function signingDigest(unsigned: Hex): Hex {
  const { type, fields } = splitTyped(unsigned)
  if (type !== '0x4a') {
    const dynamic = type === '0x02'
    if (fields.length !== (dynamic ? 9 : 8))
      throw new Error('Invalid transaction field count')
    // chainId, nonce, fees, gas limit, recipient, value, data, access list.
    const feeEnd = dynamic ? 4 : 3
    uint(fields[0], 8)
    uint(fields[1], 8)
    for (const fee of fields.slice(2, feeEnd)) uint(fee, 16)
    uint(fields[feeEnd], 8)
    if (fields[feeEnd + 1] !== '0x') bytes(fields[feeEnd + 1], 20)
    uint(fields[feeEnd + 2], 32)
    bytes(fields[feeEnd + 3])
    const access = fields[feeEnd + 4]
    if (!Array.isArray(access)) throw new Error('Invalid access list')
    for (const entry of access) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        !Array.isArray(entry[1])
      )
        throw new Error('Invalid access list entry')
      bytes(entry[0], 20)
      for (const key of entry[1]) bytes(key, 32)
    }
    return keccak256(unsigned)
  }
  if (fields.length !== 15)
    throw new Error('Invalid Seismic transaction field count')
  const [
    chain,
    nonce,
    price,
    gas,
    payment,
    recipient,
    value,
    key,
    iv,
    version,
    recent,
    expiry,
    read,
    data,
    auth,
  ] = fields
  if (!Array.isArray(auth) || auth.length)
    throw new Error('Unsupported authorization list')
  if (!Array.isArray(payment) || payment.length !== 2)
    throw new Error('Invalid gas payment')
  const kind = Number(uint(payment[0], 1))
  const token = kind === 2 ? bytes(payment[1], 20) : zeroAddress
  if (kind > 2 || (kind === 2 ? token === zeroAddress : payment[1] !== '0x'))
    throw new Error('Invalid gas payment')
  if (read !== '0x' && read !== '0x01')
    throw new Error('Invalid signed read flag')
  const messageVersion = Number(uint(version, 1))
  const message = {
    chainId: uint(chain, 8),
    nonce: uint(nonce, 8),
    gasPrice: uint(price, 16),
    gasLimit: uint(gas, 8),
    gasPayment: { kind, token },
    to: recipient === '0x' ? zeroAddress : bytes(recipient, 20),
    isCreate: recipient === '0x',
    value: uint(value, 32),
    input: bytes(data),
    encapsulatedKey: bytes(key, txKem.lengths.cipherText),
    encryptionNonce: uint(iv, 12),
    messageVersion,
    recentBlockHash: bytes(recent, 32),
    expiresAtBlock: uint(expiry, 8),
    signedRead: read === '0x01',
    authorizationListHash: keccak256(toRlp([])),
  }
  if (messageVersion < 2) return keccak256(unsigned)
  const typed = seismicTypedData(message)
  return hashTypedData({
    ...typed,
    domain: { ...typed.domain, chainId: message.chainId },
  })
}

/** Appends `public_key` and `signature` to an unsigned typed transaction. */
export const appendPqSignature = (
  unsigned: Hex,
  publicKey: Hex,
  signature: Hex
): Hex => {
  bytes(publicKey, TX_PUBLIC_KEY_LENGTH)
  bytes(signature, TX_SIGNATURE_LENGTH)
  const { type, fields } = splitTyped(unsigned)
  return concatHex([type, toRlp([...fields, publicKey, signature])])
}

/** Splits a signed transaction and verifies its signature. */
export const parsePqSignedTransaction = (raw: Hex) => {
  const { type, fields } = splitTyped(raw)
  const publicKey = bytes(fields[fields.length - 2], TX_PUBLIC_KEY_LENGTH)
  const signature = bytes(fields[fields.length - 1], TX_SIGNATURE_LENGTH)
  const unsigned = concatHex([type, toRlp(fields.slice(0, -2))])
  const key = hexToBytes(publicKey)
  const valid = txSignatureScheme.verify(
    hexToBytes(signature),
    hexToBytes(signingDigest(unsigned)),
    key
  )
  return {
    unsigned,
    publicKey,
    signature,
    valid,
    from: valid ? addressFromPublicKey(key) : undefined,
  }
}

/**
 * What an external signer (e.g. a wallet keyring) provides: its public key and
 * a signature over a 32-byte digest.
 */
export type PqSigner = {
  publicKey: Hex
  sign: (digest: Hex) => Hex | Promise<Hex>
}

/** A post-quantum account backed by any `PqSigner`. */
export const toPqAccount = ({ publicKey, sign }: PqSigner): LocalAccount => {
  bytes(publicKey, TX_PUBLIC_KEY_LENGTH)
  const signed = async (digest: Hex): Promise<Hex> =>
    concatHex([publicKey, bytes(await sign(digest), TX_SIGNATURE_LENGTH)])
  const account = toAccount({
    address: addressFromPublicKey(hexToBytes(publicKey)),
    signMessage: ({ message }) => signed(hashMessage(message)),
    signTypedData: (typedData) => signed(hashTypedData(typedData)),
    signTransaction: async (transaction, options) => {
      if (transaction.authorizationList?.length) {
        throw new Error('Authorization lists cannot be post-quantum signed')
      }
      const serializer = options?.serializer ?? serializeTransaction
      const unsigned = await serializer(transaction)
      const signature = await sign(signingDigest(unsigned))
      return appendPqSignature(unsigned, publicKey, signature)
    },
  })
  return { ...account, publicKey }
}

/** A post-quantum account from its 32-byte signing seed. */
export const privateKeyToPqAccount = (seed: Hex): LocalAccount => {
  const keys = txSignatureScheme.keygen(hexToBytes(seed))
  return toPqAccount({
    publicKey: bytesToHex(keys.publicKey),
    sign: (digest) =>
      bytesToHex(txSignatureScheme.sign(hexToBytes(digest), keys.secretKey)),
  })
}

/** The post-quantum account at `pqHdPath(addressIndex)` of a BIP-39 mnemonic. */
export const mnemonicToPqAccount = (
  mnemonic: string,
  { addressIndex = 0 }: { addressIndex?: number } = {}
): LocalAccount => {
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic))
  return privateKeyToPqAccount(
    bytesToHex(root.derive(pqHdPath(addressIndex)).privateKey!)
  )
}

/** Splits a message or typed-data signature into `public_key` and `signature`. */
export const splitPqSignature = (
  signature: Hex
): { publicKey: Hex; signature: Hex } => {
  bytes(signature, TX_PUBLIC_KEY_LENGTH + TX_SIGNATURE_LENGTH)
  return {
    publicKey: sliceHex(signature, 0, TX_PUBLIC_KEY_LENGTH),
    signature: sliceHex(signature, TX_PUBLIC_KEY_LENGTH),
  }
}
