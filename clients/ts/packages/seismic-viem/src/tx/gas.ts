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
 * A transaction as the pool and the EVM meter it: the input bytes it carries
 * on the wire and who signs it.
 */
export type WireGasParameters = {
  /**
   * The `input` exactly as signed: the ciphertext of a Seismic (`0x4a`)
   * transaction, the calldata of any other type.
   */
  data: Hex
  /** Whether the transaction creates a contract (no `to`). */
  create: boolean
  /** Number of EIP-7702 authorization tuples the transaction carries. */
  authorizations: number
  /**
   * Gas of the scheme that signs this transaction: `TX_SIGNATURE_GAS` for a
   * post-quantum (ML-DSA-65) account, `0n` for a classical ECDSA account.
   * There is no default: a wrong value is off by 84,176 gas.
   */
  signatureGas: bigint
}

/**
 * Prague intrinsic gas (including CREATE/initcode and EIP-7702 charges) and
 * EIP-7623 calldata floor of a transaction's wire input, both plus
 * `signatureGas`. Seismic ignores access lists.
 */
function wireGas({
  data,
  create,
  authorizations,
  signatureGas,
}: WireGasParameters) {
  const bytes = hexToBytes(data)
  let tokens = 0n
  for (const byte of bytes) tokens += byte === 0 ? 1n : 4n

  const intrinsic =
    (create ? 53_000n + 2n * ((BigInt(bytes.length) + 31n) / 32n) : 21_000n) +
    4n * tokens +
    25_000n * BigInt(authorizations)
  const floor = 21_000n + 10n * tokens
  return {
    intrinsic: intrinsic + signatureGas,
    floor: floor + signatureGas,
  }
}

const max = (a: bigint, b: bigint) => (a > b ? a : b)

/**
 * Minimum gas limit the Seismic pool and EVM accept for a transaction that
 * carries `data` on the wire: `max(intrinsic, floor)` under the Prague rules,
 * both including `signatureGas` (`TX_SIGNATURE_GAS` when a post-quantum
 * ML-DSA-65 account signs, `0n` for ECDSA; always passed explicitly).
 * The Prague bound is conservative on older nodes. This is not an execution
 * estimate and must be calculated from the final write ciphertext, not its
 * separately encrypted signed-read estimation twin.
 */
export function seismicPoolGasMinimum(
  data: Hex,
  create: boolean,
  authorizations: number,
  signatureGas: bigint
): bigint {
  const { intrinsic, floor } = wireGas({
    data,
    create,
    authorizations,
    signatureGas,
  })
  return max(intrinsic, floor)
}

/**
 * Gas limit for a transaction from the node's `eth_estimateGas` of its
 * signed-read twin.
 *
 * The node meters the twin's signed input exactly as block execution would,
 * so `estimate` already pays for the twin's bytes and signature. The
 * transaction that is sent carries different bytes: a shielded write its own
 * ciphertext (same length, another nonce and AAD), a transparent write its
 * calldata. The limit is
 *
 *   max(estimate + max(0, intrinsic(actual) - intrinsic(twin)),
 *       max(intrinsic(actual), floor(actual)))
 *
 * The estimate is raised by whatever the actual transaction costs beyond the
 * twin before execution starts, never lowered, and the result is never below
 * what the pool and the EVM require of the actual transaction.
 *
 * Requires a node whose signed estimates meter the signed input (the
 * ciphertext). An estimate metered on the decrypted plaintext is too low for
 * this formula.
 */
export function gasLimitFromTwinEstimate({
  estimate,
  twin,
  actual,
}: {
  /** `eth_estimateGas` result for the twin. */
  estimate: bigint
  /** The signed-read twin that was estimated. */
  twin: WireGasParameters
  /** The transaction that will be sent. */
  actual: WireGasParameters
}): bigint {
  const twinGas = wireGas(twin)
  const actualGas = wireGas(actual)
  const adjusted =
    estimate +
    (actualGas.intrinsic > twinGas.intrinsic
      ? actualGas.intrinsic - twinGas.intrinsic
      : 0n)
  return max(adjusted, max(actualGas.intrinsic, actualGas.floor))
}
