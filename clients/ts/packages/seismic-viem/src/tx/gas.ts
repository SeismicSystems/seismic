import type { Hex } from 'viem'
import { hexToBytes } from 'viem'

import { TX_PUBLIC_KEY_LENGTH, TX_SIGNATURE_LENGTH } from '@sviem/crypto/pq.ts'

/**
 * Gas every transaction pays for carrying its public key and signature: 16 per
 * byte, added to the intrinsic gas and to the EIP-7623 floor.
 */
export const TX_SIGNATURE_GAS =
  16n * BigInt(TX_PUBLIC_KEY_LENGTH + TX_SIGNATURE_LENGTH)

/**
 * Minimum gas limit accepted by the current Seismic pool for encrypted input.
 * Mirrors the Prague rules: intrinsic gas (including CREATE/initcode and
 * EIP-7702 charges) and the EIP-7623 calldata floor, both plus
 * `TX_SIGNATURE_GAS`. Seismic ignores access lists.
 * The Prague bound is conservative on older nodes. This is not an execution
 * estimate and must be calculated from the final write ciphertext, not its
 * separately encrypted signed-read estimation twin.
 */
function calldataGas(
  encryptedData: Hex,
  isCreate = false,
  authorizationCount = 0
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
    intrinsic: intrinsic + TX_SIGNATURE_GAS,
    floor: floor + TX_SIGNATURE_GAS,
  }
}

export function seismicPoolGasMinimum(
  data: Hex,
  create = false,
  authorizations = 0
): bigint {
  const { intrinsic, floor } = calldataGas(data, create, authorizations)
  return intrinsic > floor ? intrinsic : floor
}

/** The signed-read estimate uses plaintext. Reserve execution gas after charging wire bytes. */
export function shieldedWriteGas(
  estimate: bigint,
  plaintext: Hex,
  ciphertext: Hex,
  create: boolean
): bigint {
  const plain = calldataGas(plaintext, create)
  const wire = calldataGas(ciphertext, create)
  const execution =
    estimate +
    (wire.intrinsic > plain.intrinsic ? wire.intrinsic - plain.intrinsic : 0n)
  return execution > wire.floor ? execution : wire.floor
}
