/**
 * Post-quantum schemes of the Seismic chain. This is the only module that
 * names a concrete scheme or knows a key, signature or ciphertext length;
 * everything else uses `txSignatureScheme` / `txKem` and opaque bytes. It
 * mirrors the node's `seismic_crypto::pq` (`TxSignatureScheme`, `TxKem`), so
 * swapping a scheme is a change to this file only.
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
