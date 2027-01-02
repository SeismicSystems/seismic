import { Hex, concatHex, hexToBigInt } from 'viem'

import {
  CallClient,
  Precompile,
  callPrecompile,
} from '@sviem/precompiles/precompile.ts'

export const ML_DSA_65_VERIFY_ADDRESS =
  '0x000000000000000000000000000000000000006b'
/** Execution cost per call. Transaction calldata is metered separately. */
export const ML_DSA_65_VERIFY_GAS = 12_000n

/**
 * @property {Hex} signature - `public_key ‖ signature`, as returned by an
 * ML-DSA-65 account's `signMessage` / `signTypedData`
 * @property {Hex} digest - The signed 32-byte digest
 */
export type MlDsa65VerifyParams = { signature: Hex; digest: Hex }

/** Precompile configuration for ML-DSA-65 signature verification. */
export const mlDsa65VerifyPrecompile: Precompile<MlDsa65VerifyParams, boolean> =
  {
    address: ML_DSA_65_VERIFY_ADDRESS,
    gasCost: () => ML_DSA_65_VERIFY_GAS,
    encodeParams: ({ signature, digest }) => concatHex([signature, digest]),
    decodeResult: (result) => hexToBigInt(result) === 1n,
  }

/** Verifies an ML-DSA-65 signature on-chain. Malformed lengths return false. */
export const mlDsa65Verify = async (
  client: CallClient,
  args: MlDsa65VerifyParams
): Promise<boolean> =>
  callPrecompile({ client, precompile: mlDsa65VerifyPrecompile, args })
