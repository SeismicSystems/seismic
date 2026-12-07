/**
 * What a node reports about the signature of a mined ML-DSA-65 transaction:
 * the zero sentinels by default, and the key and signature when the lookup
 * asks for them with `includePqSignatures`.
 */
import { expect } from 'bun:test'
import {
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_GAS,
  TX_SIGNATURE_LENGTH,
  getBlockWithPqSignatures,
  getTransactionWithPqSignature,
  isPqAccount,
} from 'seismic-viem'
import type { ShieldedPublicClient } from 'seismic-viem'
import type { Chain, Hash, HttpTransport } from 'viem'
import { hexToBytes } from 'viem'

import { httpPublicClient, httpWalletClient } from '@sviem-tests/clients.ts'
import type { ContractTestArgs } from '@sviem-tests/tests/contract/contract.ts'

const RECIPIENT = '0x00000000000000000000000000000000000000ad'

const PQ_KEYS = ['signatureScheme', 'pqPublicKey', 'pqSignature'] as const

const expectPqSignatureLookups = async (
  publicClient: ShieldedPublicClient<HttpTransport, Chain>,
  account: ContractTestArgs['account'],
  hash: Hash,
  type: 'eip1559' | 'seismic'
) => {
  if (!isPqAccount(account)) throw new Error('needs a post-quantum account')
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  expect(receipt.status).toBe('success')

  // Asked for, the node returns the scheme, the key and the signature, next
  // to the zero sentinels that stand in for an ECDSA signature.
  const tx = await getTransactionWithPqSignature(publicClient, { hash })
  if (!tx) throw new Error(`transaction ${hash} not found`)
  expect(tx.type).toBe(type)
  expect(tx.from.toLowerCase()).toBe(account.address.toLowerCase())
  expect(tx.signatureScheme).toBe('ml-dsa-65')
  expect(tx.pqPublicKey).toBe(account.publicKey)
  expect(hexToBytes(tx.pqPublicKey!)).toHaveLength(TX_PUBLIC_KEY_LENGTH)
  expect(hexToBytes(tx.pqSignature!)).toHaveLength(TX_SIGNATURE_LENGTH)
  expect(BigInt(tx.r)).toBe(0n)
  expect(BigInt(tx.s)).toBe(0n)
  expect(tx.v).toBe(0n)
  expect(tx.yParity).toBe(0)

  // Every way to look the transaction up returns the same object.
  const index = receipt.transactionIndex
  const { blockHash, blockNumber } = receipt
  expect(
    await getTransactionWithPqSignature(publicClient, { blockHash, index })
  ).toEqual(tx)
  expect(
    await getTransactionWithPqSignature(publicClient, { blockNumber, index })
  ).toEqual(tx)
  for (const params of [{ blockHash }, { blockNumber }]) {
    const block = await getBlockWithPqSignatures(publicClient, params)
    expect(block?.transactions[index]).toEqual(tx)
    const hashes = await getBlockWithPqSignatures(publicClient, {
      ...params,
      includeTransactions: false,
    })
    expect(hashes?.transactions[index]).toBe(hash)
  }

  // Not asked for, only the sentinels come back.
  const plain = await publicClient.getTransaction({ hash })
  for (const key of PQ_KEYS) expect(plain).not.toHaveProperty(key)
  expect(BigInt(plain.r)).toBe(0n)
  expect(BigInt(plain.s)).toBe(0n)
}

/** A transparent (EIP-1559) transfer. Gas is explicit: no simulation needed. */
export const testPqSignatureLookups = async ({
  chain,
  url,
  account,
}: ContractTestArgs) => {
  const publicClient = httpPublicClient({ chain, url })
  const walletClient = await httpWalletClient({ chain, url, account })
  const hash = await walletClient.sendTransaction({
    to: RECIPIENT,
    value: 1n,
    gas: 21_000n + TX_SIGNATURE_GAS,
    type: 'eip1559',
  })
  await expectPqSignatureLookups(publicClient, account, hash, 'eip1559')
}

/** A shielded (0x4a) transfer, whose lookup also carries the Seismic fields. */
export const testPqSignatureLookupsSeismic = async ({
  chain,
  url,
  account,
}: ContractTestArgs) => {
  const publicClient = httpPublicClient({ chain, url })
  const walletClient = await httpWalletClient({ chain, url, account })
  const hash = await walletClient.sendShieldedTransaction({
    to: RECIPIENT,
    value: 1n,
    data: '0x',
  })
  await expectPqSignatureLookups(publicClient, account, hash, 'seismic')
}
