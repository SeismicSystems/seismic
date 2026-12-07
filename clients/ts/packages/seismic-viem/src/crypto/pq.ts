/**
 * Cryptographic primitives and their widths for Seismic's ML-DSA-65 and
 * ML-KEM-768 implementations. The transaction scheme ID, RPC and wallet
 * discriminators, gas schedule and 0x6B ABI also identify ML-DSA-65.
 */
import { type Address, getAddress, keccak256 } from 'viem'

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import type { KEM, Signer } from '@noble/post-quantum/utils.js'

/** Wire RLP scheme identifier for ML-DSA-65 signatures (`[0x01, pk, sig]`). */
export const ML_DSA_65_SCHEME_ID = '0x01' as const

/**
 * Transaction and message signatures: ML-DSA-65 (FIPS 204), pure signing with
 * an empty context over a 32-byte digest, keys expanded from a 32-byte seed.
 * Signing is hedged (randomized).
 */
export const txSignatureScheme: Signer = ml_dsa65
/** Calldata encryption: ML-KEM-768 (FIPS 203) to the TEE's encapsulation key. */
export const txKem: KEM = ml_kem768

/** Byte length of the TEE's `txKem` encapsulation key (`getTeePublicKey`). */
export const TX_ENCAPSULATION_KEY_LENGTH = txKem.lengths.publicKey!

export const TX_PUBLIC_KEY_LENGTH = txSignatureScheme.lengths.publicKey!
export const TX_SIGNATURE_LENGTH = txSignatureScheme.lengths.signature!

/** `keccak256(publicKey)[12..]`: the account address of a signing public key. */
export const addressFromPublicKey = (publicKey: Uint8Array): Address =>
  getAddress(`0x${keccak256(publicKey).slice(-40)}`)
