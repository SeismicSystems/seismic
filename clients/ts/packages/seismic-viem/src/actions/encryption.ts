import { Hex } from 'viem'

import {
  encodeSeismicMetadataAsAAD,
  encodeSeismicResponseAAD,
} from '@sviem/crypto/aead.ts'
import { AesGcmCrypto, splitResponseIv } from '@sviem/crypto/aes.ts'
import { EncryptionUnavailableError } from '@sviem/error/encryption.ts'
import type { TxSeismicMetadata } from '@sviem/tx/metadata.ts'

/**
 * The client's encryption context. Against a node that does not serve an
 * ML-KEM-768 encapsulation key every member throws (or rejects with)
 * {@link EncryptionUnavailableError}; see {@link isEncryptionAvailable}.
 */
export type EncryptionActions = {
  getEncryption: () => Hex
  getResponseEncryption: () => Hex
  getEncapsulatedKey: () => Hex
  encrypt: (
    plaintext: Hex | undefined,
    metadata: TxSeismicMetadata
  ) => Promise<Hex>
  decrypt: (
    ciphertext: Hex | undefined,
    metadata: TxSeismicMetadata
  ) => Promise<Hex>
}

export const encryptionActions = (
  requestEncryption: Hex,
  responseEncryption: Hex,
  encapsulatedKey: Hex
): EncryptionActions => {
  return {
    getEncryption: () => requestEncryption,
    getResponseEncryption: () => responseEncryption,
    getEncapsulatedKey: () => encapsulatedKey,
    encrypt: async (
      plaintext: Hex | undefined,
      metadata: TxSeismicMetadata
    ) => {
      const aesCipher = new AesGcmCrypto(requestEncryption)
      const aad = encodeSeismicMetadataAsAAD(metadata)
      const ciphertext = await aesCipher.encrypt(
        plaintext,
        metadata.seismicElements.encryptionNonce,
        aad
      )
      return ciphertext
    },
    decrypt: async (
      ciphertext: Hex | undefined,
      metadata: TxSeismicMetadata
    ) => {
      const { version, iv, body } = splitResponseIv(ciphertext ?? '0x')
      const aesCipher = new AesGcmCrypto(responseEncryption)
      const aad = encodeSeismicResponseAAD(metadata, version)
      return await aesCipher.decrypt(body, iv, aad)
    },
  }
}

/**
 * Encryption actions for a client whose node did not serve an ML-KEM-768
 * encapsulation key. Every member throws `reason` at the point of use, so the
 * client can still be created and used for transparent operations. There is
 * deliberately no fallback to another key exchange.
 */
export const unavailableEncryptionActions = (
  reason: EncryptionUnavailableError
): EncryptionActions => {
  const fail = (): never => {
    throw new EncryptionUnavailableError(reason.message)
  }
  return {
    getEncryption: fail,
    getResponseEncryption: fail,
    getEncapsulatedKey: fail,
    encrypt: async () => fail(),
    decrypt: async () => fail(),
  }
}

/**
 * Whether `client` can encrypt calldata, i.e. whether its node served an
 * ML-KEM-768 encapsulation key when the client was created.
 */
export const isEncryptionAvailable = (
  client: Pick<EncryptionActions, 'getEncapsulatedKey'>
): boolean => {
  try {
    client.getEncapsulatedKey()
    return true
  } catch (err) {
    if (err instanceof EncryptionUnavailableError) return false
    throw err
  }
}
