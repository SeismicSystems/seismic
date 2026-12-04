/**
 * Post-quantum accounts. A signed transaction of every accepted type is
 *
 *   type_byte ‖ rlp([tx fields…, public_key, signature])
 *
 * signed over the usual signing hash `keccak256(type_byte ‖ rlp([tx fields…]))`.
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
} from 'viem'
import { HDKey, toAccount } from 'viem/accounts'

import { mnemonicToSeedSync } from '@scure/bip39'
import {
  TX_PUBLIC_KEY_LENGTH,
  addressFromPublicKey,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'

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
  return { type, fields }
}

/** Appends `public_key` and `signature` to an unsigned typed transaction. */
export const appendPqSignature = (
  unsigned: Hex,
  publicKey: Hex,
  signature: Hex
): Hex => {
  const { type, fields } = splitTyped(unsigned)
  return concatHex([type, toRlp([...fields, publicKey, signature])])
}

/** Splits a signed transaction and verifies its signature. */
export const parsePqSignedTransaction = (raw: Hex) => {
  const { type, fields } = splitTyped(raw)
  const [publicKey, signature] = fields.slice(-2) as Hex[]
  const unsigned = concatHex([type, toRlp(fields.slice(0, -2))])
  return {
    unsigned,
    publicKey,
    signature,
    from: addressFromPublicKey(hexToBytes(publicKey)),
    valid: txSignatureScheme.verify(
      hexToBytes(signature),
      keccak256(unsigned, 'bytes'),
      hexToBytes(publicKey)
    ),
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
  const signed = async (digest: Hex): Promise<Hex> =>
    concatHex([publicKey, await sign(digest)])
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
      const signature = await sign(keccak256(unsigned))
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
): { publicKey: Hex; signature: Hex } => ({
  publicKey: sliceHex(signature, 0, TX_PUBLIC_KEY_LENGTH),
  signature: sliceHex(signature, TX_PUBLIC_KEY_LENGTH),
})
