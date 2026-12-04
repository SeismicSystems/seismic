import { expect } from 'bun:test'
import {
  createShieldedWalletClient,
  privateKeyToPqAccount,
  sanvil,
  signedCall,
} from 'seismic-viem'
import type { Hex } from 'viem'
import { custom } from 'viem'

import {
  ENCRYPTION_PK,
  TEST_ACCOUNT_PRIVATE_KEY,
} from '@sviem-tests/constants.ts'

const TARGET: Hex = '0xd3e8763675e4c425df46cc3b5c0f6cbdac396046'
const BLOCK_HASH = `0x${'11'.repeat(32)}` as Hex

const seen: string[] = []

const mockTransport = (ethCallResult: Hex) =>
  custom({
    request: async ({
      method,
      params,
    }: {
      method: string
      params?: unknown
    }) => {
      seen.push(method)
      switch (method) {
        case 'seismic_getTeePublicKey':
          return ENCRYPTION_PK
        case 'eth_chainId':
          return '0x7a69'
        case 'eth_blockNumber':
          return '0xa'
        case 'eth_getTransactionCount':
          return '0x0'
        case 'eth_gasPrice':
          return '0x3b9aca00'
        case 'eth_estimateGas':
          return '0x5208'
        case 'eth_getBlockByNumber':
          return { number: '0xa', hash: BLOCK_HASH, baseFeePerGas: null }
        case 'eth_call':
          return ethCallResult
        default:
          throw new Error(`unmocked RPC: ${method} ${JSON.stringify(params)}`)
      }
    },
  })

const makeClient = async (ethCallResult: Hex) =>
  await createShieldedWalletClient({
    chain: sanvil,
    transport: mockTransport(ethCallResult),
    account: privateKeyToPqAccount(TEST_ACCOUNT_PRIVATE_KEY),
  })

/**
 * Guards the layer the SEI-369 truncation bug lived at: a bare `0x` reaching
 * signedCall must fail, not decode as an authenticated empty result.
 */
export const testSignedCallRejectsBareZeroX = async () => {
  const client = await makeClient('0x')
  await expect(signedCall(client, { to: TARGET, data: '0x' })).rejects.toThrow(
    /shorter than the/
  )
}
