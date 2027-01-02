/**
 * One transaction per envelope and signing path an account can produce, so
 * that every signing method is seen to reach the chain in each of them.
 */
import { expect } from 'bun:test'
import {
  SEISMIC_TX_TYPE,
  TX_SIGNATURE_GAS,
  buildTxSeismicMetadata,
  isPqAccount,
  serializeSeismicTransaction,
} from 'seismic-viem'
import { hexToNumber } from 'viem'

import { httpPublicClient, httpWalletClient } from '@sviem-tests/clients.ts'
import type { ContractTestArgs } from '@sviem-tests/tests/contract/contract.ts'

const RECIPIENT = '0x00000000000000000000000000000000000000ad'

/**
 * Plain value transfers as legacy, EIP-2930 and EIP-1559 transactions. Gas is
 * explicit, so nothing here needs the node to simulate or decrypt anything.
 */
export const testStandardTxTypes = async ({
  chain,
  url,
  account,
}: ContractTestArgs) => {
  const publicClient = httpPublicClient({ chain, url })
  const walletClient = await httpWalletClient({ chain, url, account })
  const gas = 21_000n + (isPqAccount(account) ? TX_SIGNATURE_GAS : 0n)
  const gasPrice = await publicClient.getGasPrice()

  const requests = [
    // Post-quantum accounts cannot sign legacy transactions.
    ...(isPqAccount(account) ? [] : [{ type: 'legacy', gasPrice } as const]),
    { type: 'eip2930', gasPrice, accessList: [] } as const,
    { type: 'eip1559' } as const,
  ]
  for (const request of requests) {
    const hash = await walletClient.sendTransaction({
      to: RECIPIENT,
      value: 1n,
      gas,
      ...request,
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    expect(receipt.status).toBe('success')
    const tx = await publicClient.getTransaction({ hash })
    expect(tx.type).toBe(request.type)
    expect(tx.from.toLowerCase()).toBe(account.address.toLowerCase())
  }
}

/**
 * A Seismic (0x4a) write signed over its raw RLP (`messageVersion` 0). The
 * wallet actions sign Seismic transactions as EIP-712 typed data instead, so
 * this is the only write that takes the raw signing path.
 */
export const testRawSignedSeismicTx = async ({
  chain,
  url,
  account,
}: ContractTestArgs) => {
  const publicClient = httpPublicClient({ chain, url })
  const walletClient = await httpWalletClient({ chain, url, account })

  const to = '0x0000000000000000000000000000000000000000'
  const metadata = await buildTxSeismicMetadata(walletClient, {
    account,
    to,
    value: 1n,
    typedDataTx: false,
  })
  expect(metadata.seismicElements.messageVersion).toBe(0)
  const data = await walletClient.encrypt('0xdeadbeef', metadata)

  const serializedTransaction = await account.signTransaction!(
    {
      type: 'seismic',
      chainId: metadata.legacyFields.chainId,
      nonce: metadata.legacyFields.nonce,
      gasPrice: 10_000_000_000n,
      gas: 200_000n,
      to,
      value: metadata.legacyFields.value,
      data,
      ...metadata.seismicElements,
    },
    { serializer: serializeSeismicTransaction }
  )
  const hash = await walletClient.sendRawTransaction({ serializedTransaction })
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  expect(receipt.status).toBe('success')

  const tx = await publicClient.getTransaction({ hash })
  expect(hexToNumber(tx.typeHex!)).toBe(SEISMIC_TX_TYPE)
  expect(tx.input).toBe(data)
  expect(tx.from.toLowerCase()).toBe(account.address.toLowerCase())
}
