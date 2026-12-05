import { Hex, toHex, toRlp } from 'viem'

import { TxSeismicMetadata } from '@sviem/tx/metadata.ts'
import { nonceRlp } from '@sviem/tx/seismicTx.ts'

/**
 * Encodes transaction metadata as Additional Authenticated Data (AAD) for AEAD encryption
 * Encodes all fields as a single RLP list for easy decoding
 * This matches the Rust implementation in TxSeismicMetadata::encode_as_aad
 */
export const encodeSeismicMetadataAsAAD = ({
  sender,
  legacyFields: { chainId, nonce, to, value },
  seismicElements: {
    encapsulatedKey,
    encryptionNonce,
    messageVersion = 0,
    recentBlockHash,
    expiresAtBlock,
    signedRead,
  },
}: TxSeismicMetadata): Uint8Array => {
  // Encode all 11 fields as a single RLP list
  const fields: Hex[] = [
    sender,
    chainId ? toHex(chainId) : '0x',
    nonce === 0 ? '0x' : toHex(nonce),
    to ?? '0x',
    value === 0n ? '0x' : toHex(value),
    encapsulatedKey,
    nonceRlp(encryptionNonce),
    messageVersion === 0 ? '0x' : toHex(messageVersion),
    recentBlockHash,
    expiresAtBlock ? toHex(expiresAtBlock) : '0x',
    signedRead ? '0x01' : '0x',
  ]
  return toRlp(fields as any, 'bytes')
}

/**
 * Encodes the response AAD: the request AAD with the response format version appended.
 * Mirrors TxSeismicMetadata::encode_response_aad in seismic-alloy.
 */
export const encodeSeismicResponseAAD = (
  metadata: TxSeismicMetadata,
  version: number
): Uint8Array => {
  const base = encodeSeismicMetadataAsAAD(metadata)
  const out = new Uint8Array(base.length + 1)
  out.set(base)
  out[base.length] = version
  return out
}
