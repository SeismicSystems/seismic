/**
 * Post-quantum accounts and dual-scheme (ML-DSA-65 + ECDSA) transaction codecs.
 *
 * A post-quantum signed transaction of every accepted type (`0x01`, `0x02`, `0x4a`) is
 *
 *   type_byte ‖ rlp([tx fields…, [0x01, public_key, signature]])
 *
 * signed over the typed envelope digest (EIP-712 for Seismic version 2 and later).
 * The sender is `keccak256(public_key)[12..]`. Messages and typed data are
 * signed over their usual digests and return `public_key ‖ signature`.
 *
 * Classical ECDSA transactions use standard Ethereum RLP (`v / yParity, r, s`)
 * across all transaction types (Legacy, EIP-2930, EIP-1559, EIP-4844, EIP-7702,
 * and KEM-encrypted Seismic `0x4a`).
 */
import type { Account, Address, Hex, LocalAccount } from 'viem'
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
  toHex,
  toRlp,
  zeroAddress,
} from 'viem'
import { HDKey, toAccount } from 'viem/accounts'

import { secp256k1 } from '@noble/curves/secp256k1'
import { mnemonicToSeedSync } from '@scure/bip39'
import {
  ML_DSA_65_SCHEME_ID,
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  addressFromPublicKey,
  txKem,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'
import { seismicTypedData } from '@sviem/tx/seismicTx.ts'

export { ML_DSA_65_SCHEME_ID }

/** Typed envelopes that accept post-quantum signatures: EIP-2930, EIP-1559 and Seismic. */
const PQ_TX_TYPES: readonly Hex[] = ['0x01', '0x02', '0x4a']

/** Typed envelopes that accept ECDSA signatures: EIP-2930, EIP-1559, EIP-4844, EIP-7702 and Seismic. */
const ECDSA_TYPED_TX_TYPES: readonly Hex[] = [
  '0x01',
  '0x02',
  '0x03',
  '0x04',
  '0x4a',
]

/** BIP-32 path of a signing seed. Every level is hardened. */
export const pqHdPath = (addressIndex: number): string =>
  `m/44'/5124'/0'/0'/${addressIndex}'`

/** A local account backed by an ML-DSA-65 post-quantum signer. */
export type PqLocalAccount = LocalAccount & {
  publicKey: Hex
  readonly signatureScheme: 'ml-dsa-65'
}

/** Returns true if `account` is tagged as an ML-DSA-65 post-quantum account. */
export const isPqAccount = (
  account: Account | Address | { signatureScheme?: unknown } | null | undefined
): account is PqLocalAccount =>
  typeof account === 'object' &&
  account !== null &&
  'signatureScheme' in account &&
  account.signatureScheme === 'ml-dsa-65'

type RlpItem = Hex | readonly RlpItem[]

const splitTyped = (
  serialized: Hex,
  allowedTypes: readonly Hex[] = PQ_TX_TYPES
) => {
  if (serialized.length < 6) {
    throw new Error('Expected a canonical RLP transaction list')
  }
  const type = sliceHex(serialized, 0, 1)
  if (!allowedTypes.includes(type)) {
    throw new Error(
      allowedTypes === PQ_TX_TYPES
        ? `Transaction type ${type} cannot be post-quantum signed`
        : `Unsupported transaction type ${type}`
    )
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

function validateAccessList(access: RlpItem): void {
  if (!Array.isArray(access)) throw new Error('Invalid access list')
  for (const entry of access) {
    if (!Array.isArray(entry) || entry.length !== 2 || !Array.isArray(entry[1]))
      throw new Error('Invalid access list entry')
    bytes(entry[0], 20)
    for (const key of entry[1]) bytes(key, 32)
  }
}

function validateAuthorizationList(auth: RlpItem): void {
  if (!Array.isArray(auth)) throw new Error('Invalid authorization list')
  for (const entry of auth) {
    if (!Array.isArray(entry) || entry.length !== 6) {
      throw new Error('Invalid authorization list entry')
    }
    uint(entry[0], 32)
    bytes(entry[1], 20)
    uint(entry[2], 8)
    uint(entry[3], 1)
    uint(entry[4], 32)
    uint(entry[5], 32)
  }
}

function signingDigest(
  unsigned: Hex,
  {
    allowAuthorizationList = false,
    allowedTypes = PQ_TX_TYPES,
  }: {
    allowAuthorizationList?: boolean
    allowedTypes?: readonly Hex[]
  } = {}
): Hex {
  const { type, fields } = splitTyped(unsigned, allowedTypes)
  if (type === '0x01' || type === '0x02') {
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
    validateAccessList(fields[feeEnd + 4])
    return keccak256(unsigned)
  }
  if (type === '0x03') {
    if (fields.length !== 11)
      throw new Error('Invalid EIP-4844 transaction field count')
    uint(fields[0], 8)
    uint(fields[1], 8)
    uint(fields[2], 16)
    uint(fields[3], 16)
    uint(fields[4], 8)
    bytes(fields[5], 20)
    uint(fields[6], 32)
    bytes(fields[7])
    validateAccessList(fields[8])
    uint(fields[9], 16)
    const hashes = fields[10]
    if (!Array.isArray(hashes)) throw new Error('Invalid blob versioned hashes')
    for (const hash of hashes) bytes(hash, 32)
    return keccak256(unsigned)
  }
  if (type === '0x04') {
    if (fields.length !== 10)
      throw new Error('Invalid EIP-7702 transaction field count')
    uint(fields[0], 8)
    uint(fields[1], 8)
    uint(fields[2], 16)
    uint(fields[3], 16)
    uint(fields[4], 8)
    bytes(fields[5], 20)
    uint(fields[6], 32)
    bytes(fields[7])
    validateAccessList(fields[8])
    validateAuthorizationList(fields[9])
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
  if (!Array.isArray(auth)) throw new Error('Unsupported authorization list')
  if (auth.length > 0) {
    if (!allowAuthorizationList) {
      throw new Error('Unsupported authorization list')
    }
    validateAuthorizationList(auth)
  }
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
    authorizationListHash: keccak256(toRlp(auth)),
  }
  if (messageVersion < 2) return keccak256(unsigned)
  const typed = seismicTypedData(message)
  return hashTypedData({
    ...typed,
    domain: { ...typed.domain, chainId: message.chainId },
  })
}

/**
 * Appends `[ML_DSA_65_SCHEME_ID, publicKey, signature]` to an unsigned typed
 * transaction (`0x01`, `0x02`, or `0x4a`).
 */
export const appendPqSignature = (
  unsigned: Hex,
  publicKey: Hex,
  signature: Hex
): Hex => {
  bytes(publicKey, TX_PUBLIC_KEY_LENGTH)
  bytes(signature, TX_SIGNATURE_LENGTH)
  const { type, fields } = splitTyped(unsigned)
  if (fields.length !== (type === '0x4a' ? 15 : type === '0x02' ? 9 : 8)) {
    throw new Error('Invalid transaction field count')
  }
  if (type === '0x4a' && Array.isArray(fields[14]) && fields[14].length > 0) {
    throw new Error('Unsupported authorization list')
  }
  return concatHex([
    type,
    toRlp([...fields, [ML_DSA_65_SCHEME_ID, publicKey, signature]]),
  ])
}

export type ParsedPqSignedTransaction = {
  signatureScheme: 'ml-dsa-65'
  unsigned: Hex
  publicKey: Hex
  signature: Hex
  valid: boolean
  from: Address | undefined
}

export type ParsedEcdsaSignedTransaction = {
  signatureScheme: 'ecdsa'
  unsigned: Hex
  r: Hex
  s: Hex
  yParity: 0 | 1
  v: bigint
  valid: boolean
  from: Address | undefined
}

export type ParsedSeismicSignedTransaction =
  | ParsedPqSignedTransaction
  | ParsedEcdsaSignedTransaction

/** Splits a post-quantum signed transaction (`[0x01, pk, sig]`) and verifies its signature. */
export const parsePqSignedTransaction = (
  raw: Hex
): ParsedPqSignedTransaction => {
  const { type, fields } = splitTyped(raw)
  const sigList = fields[fields.length - 1]
  if (!Array.isArray(sigList) || sigList.length !== 3) {
    throw new Error(
      'Expected post-quantum signature list [schemeId, publicKey, signature]'
    )
  }
  const [schemeId, pkItem, sigItem] = sigList
  if (schemeId !== ML_DSA_65_SCHEME_ID) {
    throw new Error('Unsupported post-quantum signature scheme')
  }
  const publicKey = bytes(pkItem, TX_PUBLIC_KEY_LENGTH)
  const signature = bytes(sigItem, TX_SIGNATURE_LENGTH)
  const unsigned = concatHex([type, toRlp(fields.slice(0, -1))])
  const key = hexToBytes(publicKey)
  const valid = txSignatureScheme.verify(
    hexToBytes(signature),
    hexToBytes(signingDigest(unsigned)),
    key
  )
  return {
    signatureScheme: 'ml-dsa-65',
    unsigned,
    publicKey,
    signature,
    valid,
    from: valid ? addressFromPublicKey(key) : undefined,
  }
}

function recoverEcdsaSigner(
  digest: Hex,
  r: bigint,
  s: bigint,
  yParity: 0 | 1
): Address | undefined {
  // EIP-2: only the low-S form (`s <= n / 2`) is valid, as the node enforces.
  if (
    r === 0n ||
    r >= secp256k1.CURVE.n ||
    s === 0n ||
    s > secp256k1.CURVE.n / 2n
  ) {
    return undefined
  }
  try {
    const sig = new secp256k1.Signature(r, s).addRecoveryBit(yParity)
    const uncompressed = sig
      .recoverPublicKey(hexToBytes(digest))
      .toRawBytes(false)
    return addressFromPublicKey(uncompressed.subarray(1))
  } catch {
    return undefined
  }
}

/** Return the signed payload of the EIP-4844 pooled-network encoding. */
function blobTransactionFields(wrapper: RlpItem[]): readonly RlpItem[] {
  const [payload, blobs, commitments, proofs] = wrapper
  if (
    !Array.isArray(payload) ||
    payload.length !== 14 ||
    !Array.isArray(payload[10]) ||
    !payload[10].length ||
    !Array.isArray(blobs) ||
    !Array.isArray(commitments) ||
    !Array.isArray(proofs) ||
    [blobs, commitments, proofs].some(
      (items) => items.length !== payload[10].length
    )
  )
    throw new Error('Invalid EIP-4844 network wrapper')
  for (const blob of blobs) bytes(blob, 131072)
  for (const commitment of commitments) bytes(commitment, 48)
  for (const proof of proofs) bytes(proof, 48)
  return payload
}

/**
 * Splits and verifies any Seismic-compatible signed transaction:
 * - If the trailing RLP element is a list `[schemeId, publicKey, signature]`,
 *   verifies ML-DSA-65 (allowed only on `0x01`, `0x02`, and `0x4a` without
 *   authorization lists).
 * - Otherwise parses and recovers classical ECDSA `(v / yParity, r, s)` across
 *   all transaction types (Legacy, `0x01`, `0x02`, `0x03`, `0x04`, and `0x4a`).
 */
export const parseSeismicSignedTransaction = (
  raw: Hex
): ParsedSeismicSignedTransaction => {
  if (raw.length < 4) {
    throw new Error('Expected a canonical RLP transaction list')
  }
  const firstByte = Number(sliceHex(raw, 0, 1))
  if (firstByte >= 0xc0) {
    // Legacy transaction: ECDSA only.
    const fields = fromRlp(raw, 'hex') as RlpItem[]
    if (!Array.isArray(fields) || toRlp(fields) !== raw.toLowerCase()) {
      throw new Error('Expected a canonical RLP transaction list')
    }
    if (fields.length > 0 && Array.isArray(fields[fields.length - 1])) {
      throw new Error(
        'Post-quantum signature not supported for this transaction type'
      )
    }
    if (fields.length !== 9) {
      throw new Error('Invalid legacy transaction field count')
    }
    uint(fields[0], 8)
    uint(fields[1], 16)
    uint(fields[2], 8)
    if (fields[3] !== '0x') bytes(fields[3], 20)
    uint(fields[4], 32)
    bytes(fields[5])
    const v = uint(fields[6], 8)
    const rVal = uint(fields[7], 32)
    const sVal = uint(fields[8], 32)
    let yParity: 0 | 1
    let unsigned: Hex
    if (v === 27n || v === 28n) {
      yParity = Number(v - 27n) as 0 | 1
      unsigned = toRlp(fields.slice(0, 6))
    } else if (v >= 35n) {
      const chainId = (v - 35n) / 2n
      yParity = Number((v - 35n) % 2n) as 0 | 1
      unsigned = toRlp([
        ...fields.slice(0, 6),
        chainId ? toHex(chainId) : '0x',
        '0x',
        '0x',
      ])
    } else {
      throw new Error('Invalid legacy transaction v value')
    }
    const from = recoverEcdsaSigner(keccak256(unsigned), rVal, sVal, yParity)
    return {
      signatureScheme: 'ecdsa',
      unsigned,
      r: toHex(rVal, { size: 32 }),
      s: toHex(sVal, { size: 32 }),
      yParity,
      v,
      valid: from !== undefined,
      from,
    }
  }

  if (firstByte >= 0x80) {
    throw new Error('Expected a canonical RLP transaction list')
  }

  const { type, fields: envelope } = splitTyped(raw, ECDSA_TYPED_TX_TYPES)
  const fields =
    type === '0x03' && envelope.length === 4
      ? blobTransactionFields(envelope)
      : envelope
  if (fields.length > 0 && Array.isArray(fields[fields.length - 1])) {
    if (!PQ_TX_TYPES.includes(type)) {
      throw new Error(
        'Post-quantum signature not supported for this transaction type'
      )
    }
    return parsePqSignedTransaction(raw)
  }

  if (fields.length < 4) {
    throw new Error('Invalid transaction field count')
  }
  const yParityVal = uint(fields[fields.length - 3], 1)
  if (yParityVal !== 0n && yParityVal !== 1n) {
    throw new Error('Invalid ECDSA yParity')
  }
  const rVal = uint(fields[fields.length - 2], 32)
  const sVal = uint(fields[fields.length - 1], 32)
  const unsigned = concatHex([type, toRlp(fields.slice(0, -3))])
  const digest = signingDigest(unsigned, {
    allowAuthorizationList: true,
    allowedTypes: ECDSA_TYPED_TX_TYPES,
  })
  const yParity = Number(yParityVal) as 0 | 1
  const from = recoverEcdsaSigner(digest, rVal, sVal, yParity)
  return {
    signatureScheme: 'ecdsa',
    unsigned,
    r: toHex(rVal, { size: 32 }),
    s: toHex(sVal, { size: 32 }),
    yParity,
    v: 27n + yParityVal,
    valid: from !== undefined,
    from,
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
export const toPqAccount = ({ publicKey, sign }: PqSigner): PqLocalAccount => {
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
  return { ...account, publicKey, signatureScheme: 'ml-dsa-65' as const }
}

/** A post-quantum account from its 32-byte signing seed. */
export const privateKeyToPqAccount = (seed: Hex): PqLocalAccount => {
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
): PqLocalAccount => {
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
