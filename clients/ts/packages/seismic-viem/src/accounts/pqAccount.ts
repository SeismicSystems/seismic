/**
 * Post-quantum (ML-DSA-65) accounts and signers.
 *
 * The sender address is `keccak256(public_key)[12..]`. Messages and typed data
 * are signed over their usual digests and return `public_key ‖ signature`.
 * Transactions are signed using the dual-scheme codec in `@sviem/tx/pqCodec.ts`.
 */
import type { Account, Address, Hex, LocalAccount } from 'viem'
import {
  bytesToHex,
  concatHex,
  hashMessage,
  hashTypedData,
  hexToBytes,
  serializeTransaction,
  sliceHex,
} from 'viem'
import { HDKey, toAccount } from 'viem/accounts'

import { mnemonicToSeedSync } from '@scure/bip39'
import {
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  addressFromPublicKey,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'
import { appendPqSignature, bytes, signingDigest } from '@sviem/tx/pqCodec.ts'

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
