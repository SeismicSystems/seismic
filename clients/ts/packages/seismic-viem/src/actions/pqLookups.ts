import type { BlockTag, Hash } from 'viem'
import { numberToHex } from 'viem'

import {
  type RpcSeismicBlock,
  type RpcSeismicTransactionResponse,
  type SeismicBlock,
  type SeismicTransactionResponse,
  formatSeismicBlockResponse,
  formatSeismicTransactionResponse,
} from '@sviem/tx/response.ts'

type RawRpcClient = {
  request: (...args: any[]) => Promise<any>
}

export type GetTransactionWithPqSignatureParameters =
  | { hash: Hash }
  | { blockHash: Hash; index: number }
  | { blockNumber: bigint; index: number }
  | { blockTag: BlockTag; index: number }

/**
 * Fetches a transaction with the trailing `includePqSignatures: true` JSON-RPC
 * flag so ML-DSA-65 transactions include `signatureScheme`, `pqPublicKey`, and
 * `pqSignature` alongside Ethereum-compatible sentinel `r`/`s`/`v`/`yParity`.
 */
export const getTransactionWithPqSignature = async (
  client: RawRpcClient,
  params: GetTransactionWithPqSignatureParameters
): Promise<SeismicTransactionResponse | null> => {
  let raw: RpcSeismicTransactionResponse | null
  if ('hash' in params) {
    raw = (await client.request({
      method: 'eth_getTransactionByHash',
      params: [params.hash, true],
    })) as RpcSeismicTransactionResponse | null
  } else if ('blockHash' in params) {
    raw = (await client.request({
      method: 'eth_getTransactionByBlockHashAndIndex',
      params: [params.blockHash, numberToHex(params.index), true],
    })) as RpcSeismicTransactionResponse | null
  } else {
    const blockParam =
      'blockNumber' in params
        ? numberToHex(params.blockNumber)
        : params.blockTag
    raw = (await client.request({
      method: 'eth_getTransactionByBlockNumberAndIndex',
      params: [blockParam, numberToHex(params.index), true],
    })) as RpcSeismicTransactionResponse | null
  }
  return raw ? formatSeismicTransactionResponse(raw) : null
}

export type GetBlockWithPqSignaturesParameters = (
  | { blockHash: Hash }
  | { blockNumber: bigint }
  | { blockTag?: BlockTag }
) & {
  includeTransactions?: boolean
}

/**
 * Fetches a block with the trailing `includePqSignatures: true` JSON-RPC flag
 * so embedded ML-DSA-65 transactions include `signatureScheme`, `pqPublicKey`,
 * and `pqSignature` alongside Ethereum-compatible sentinel `r`/`s`/`v`/`yParity`.
 */
export const getBlockWithPqSignatures = async (
  client: RawRpcClient,
  params: GetBlockWithPqSignaturesParameters = {}
): Promise<SeismicBlock | null> => {
  const includeTransactions = params.includeTransactions ?? true
  let raw: RpcSeismicBlock | null
  if ('blockHash' in params) {
    raw = (await client.request({
      method: 'eth_getBlockByHash',
      params: [params.blockHash, includeTransactions, true],
    })) as RpcSeismicBlock | null
  } else {
    const blockParam =
      'blockNumber' in params && params.blockNumber !== undefined
        ? numberToHex(params.blockNumber)
        : (('blockTag' in params ? params.blockTag : undefined) ?? 'latest')
    raw = (await client.request({
      method: 'eth_getBlockByNumber',
      params: [blockParam, includeTransactions, true],
    })) as RpcSeismicBlock | null
  }
  return raw ? formatSeismicBlockResponse(raw) : null
}
