import { Hex, concatHex, hexToBigInt } from 'viem'

import {
  CallClient,
  Precompile,
  callPrecompile,
} from '@sviem/precompiles/precompile.ts'

export const PQ_SIG_VERIFY_ADDRESS =
  '0x000000000000000000000000000000000000006b'
export const PQ_SIG_VERIFY_GAS = 12_000n

/**
 * @property {Hex} signature - `public_key ‖ signature`, as returned by a
 * post-quantum account's `signMessage` / `signTypedData`
 * @property {Hex} digest - The signed 32-byte digest
 */
export type PqSigVerifyParams = { signature: Hex; digest: Hex }

/** Precompile configuration for post-quantum signature verification. */
export const pqSigVerifyPrecompile: Precompile<PqSigVerifyParams, boolean> = {
  address: PQ_SIG_VERIFY_ADDRESS,
  gasCost: () => PQ_SIG_VERIFY_GAS,
  encodeParams: ({ signature, digest }) => concatHex([signature, digest]),
  decodeResult: (result) => hexToBigInt(result) === 1n,
}

/** Verifies a post-quantum signature on-chain; malformed lengths return false. */
export const pqSigVerify = async (
  client: CallClient,
  args: PqSigVerifyParams
): Promise<boolean> =>
  callPrecompile({ client, precompile: pqSigVerifyPrecompile, args })
