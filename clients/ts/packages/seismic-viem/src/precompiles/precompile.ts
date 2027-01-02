import { Address, CallParameters, CallReturnType, Hex } from 'viem'

import { seismicPoolGasMinimum } from '@sviem/tx/gas.ts'

export type Precompile<P, R> = {
  address: Address
  // return the gas cost given transformed args
  gasCost: (args: P) => bigint
  // Transform from typescript types to abi types
  encodeParams: (args: P) => Hex
  decodeResult: (result: Hex) => R
}

export type CallClient = {
  call: (params: CallParameters) => Promise<CallReturnType>
}

export const callPrecompile = async <P, R>({
  client,
  precompile,
  args,
}: {
  client: CallClient
  precompile: Precompile<P, R>
  args: P
}): Promise<R> => {
  const data = precompile.encodeParams(args)
  // unsigned eth_call pays intrinsic/floor calldata gas (signatureGas = 0n) plus precompile cost
  const gas =
    seismicPoolGasMinimum(data, false, 0, 0n) + precompile.gasCost(args)
  const result = await client.call({
    data,
    gas,
    to: precompile.address,
  })
  if (!result.data) {
    throw new Error('No data returned from precompile')
  }
  return precompile.decodeResult(result.data)
}

export const calcLinearGasCost = ({
  bus,
  len,
  base,
  word,
}: {
  bus: number
  len: number
  base: bigint
  word: bigint
}): bigint => {
  const wordsCount = BigInt(Math.ceil(len / bus))
  return wordsCount * word + base
}

export const calcLinearGasCostU32 = ({
  len,
  base,
  word,
}: {
  len: number
  base: bigint
  word: bigint
}): bigint => {
  const wordsCount = BigInt(Math.ceil(len / 32))
  return wordsCount * word + base
}
