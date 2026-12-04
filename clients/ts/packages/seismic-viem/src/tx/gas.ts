import type { Hex } from 'viem'
import { hexToBytes } from 'viem'

import { TX_PUBLIC_KEY_LENGTH, TX_SIGNATURE_LENGTH } from '@sviem/crypto/pq.ts'

/**
 * Gas a post-quantum (ML-DSA-65) transaction pays for carrying its public key
 * and signature: 16 per byte, added to intrinsic gas and the EIP-7623 floor.
 * Classical ECDSA transactions pay `0n`.
 */
export const ML_DSA_65_SIGNATURE_GAS =
  16n * BigInt(TX_PUBLIC_KEY_LENGTH + TX_SIGNATURE_LENGTH)

/** Alias for `ML_DSA_65_SIGNATURE_GAS` (84,176 gas). */
export const TX_SIGNATURE_GAS = ML_DSA_65_SIGNATURE_GAS

/**
 * Minimum gas limit accepted by the current Seismic pool for encrypted input.
 * Mirrors the Prague rules: intrinsic gas (including CREATE/initcode and
 * EIP-7702 charges) and the EIP-7623 calldata floor, both plus `signatureGas`
 * (`TX_SIGNATURE_GAS` for post-quantum ML-DSA-65 accounts, `0n` for ECDSA).
 * Seismic ignores access lists.
 * The Prague bound is conservative on older nodes. This is not an execution
 * estimate and must be calculated from the final write ciphertext, not its
 * separately encrypted signed-read estimation twin.
 */
function calldataGas(
  encryptedData: Hex,
  isCreate = false,
  authorizationCount = 0,
  signatureGas: bigint = TX_SIGNATURE_GAS
) {
  const bytes = hexToBytes(encryptedData)
  let tokens = 0n
  for (const byte of bytes) tokens += byte === 0 ? 1n : 4n

  const intrinsic =
    (isCreate ? 53_000n + 2n * ((BigInt(bytes.length) + 31n) / 32n) : 21_000n) +
    4n * tokens +
    25_000n * BigInt(authorizationCount)
  const floor = 21_000n + 10n * tokens
  return {
    intrinsic: intrinsic + signatureGas,
    floor: floor + signatureGas,
  }
}

export function seismicPoolGasMinimum(
  data: Hex,
  create = false,
  authorizations = 0,
  signatureGas: bigint = TX_SIGNATURE_GAS
): bigint {
  const { intrinsic, floor } = calldataGas(
    data,
    create,
    authorizations,
    signatureGas
  )
  return intrinsic > floor ? intrinsic : floor
}

/** The signed-read estimate uses plaintext. Reserve execution gas after charging wire bytes. */
export function shieldedWriteGas(
  estimate: bigint,
  plaintext: Hex,
  ciphertext: Hex,
  create: boolean,
  authorizations = 0,
  signatureGas: bigint = TX_SIGNATURE_GAS
): bigint {
  const plain = calldataGas(plaintext, create, 0, signatureGas)
  const wire = calldataGas(ciphertext, create, authorizations, signatureGas)
  const execution =
    estimate +
    (wire.intrinsic > plain.intrinsic ? wire.intrinsic - plain.intrinsic : 0n)
  const minimum = wire.intrinsic > wire.floor ? wire.intrinsic : wire.floor
  return execution > minimum ? execution : minimum
}
