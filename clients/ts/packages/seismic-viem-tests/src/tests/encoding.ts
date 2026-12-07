import { expect } from 'bun:test'
import {
  buildTxSeismicMetadata,
  isPqAccount,
  parseSeismicSignedTransaction,
  serializeSeismicTransaction,
  signSeismicTxTypedData,
} from 'seismic-viem'
import type { TransactionSerializableSeismic } from 'seismic-viem'
import type { Account, Chain, TransactionSerializableLegacy } from 'viem'
import { fromRlp, sliceHex } from 'viem'
import { prepareTransactionRequest } from 'viem/actions'

import { httpWalletClient } from '@sviem-tests/clients.ts'

type EncodingParams = {
  chain: Chain
  url: string
  account: Account
}

export const testSeismicTxEncoding = async ({
  chain,
  url,
  account,
}: EncodingParams) => {
  const client = await httpWalletClient({ chain, url, account })

  const plaintext =
    '0xfc3c2cf4943c327f19af0efaf3b07201f608dd5c8e3954399a919b72588d3872b6819ac3d13d3656cbb38833a39ffd1e73963196a1ddfa9e4a5d595fdbebb875'
  const encryptionNonce = '0x46a2b6020bba77fcb1e676a6'
  const metadata = await buildTxSeismicMetadata(client, {
    account,
    nonce: 2,
    to: '0xd3e8763675e4c425df46cc3b5c0f6cbdac396046',
    value: 1000000000000000n,
    encryptionNonce,
    recentBlockHash:
      '0x934207181885f6859ca848f5f01091d1957444a920a2bfb262fa043c6c239f90',
    expiresAtBlock: 100n,
  })

  const encryptedCalldata = await client.encrypt(plaintext, metadata)
  const tx: TransactionSerializableLegacy = {
    chainId: chain.id,
    nonce: metadata.legacyFields.nonce,
    gasPrice: 1000000000n,
    gas: 200_000n,
    to: metadata.legacyFields.to,
    value: metadata.legacyFields.value,
    data: encryptedCalldata,
  }

  const preparedTx = await prepareTransactionRequest(client, tx)
  const seismicTx: TransactionSerializableSeismic = {
    ...preparedTx,
    ...metadata.seismicElements,
    gasPayment: { type: 'auto' },
    type: 'seismic',
  }

  const serializedTransaction = isPqAccount(account)
    ? await account.signTransaction!(seismicTx, {
        serializer: serializeSeismicTransaction,
      })
    : await (async () => {
        const { signature } = await signSeismicTxTypedData(client, seismicTx)
        if ('signatureScheme' in signature) {
          throw new Error('Expected ECDSA signature')
        }
        return serializeSeismicTransaction(seismicTx, {
          r: signature.r,
          s: signature.s,
          yParity: Number(signature.yParity) as 0 | 1,
        })
      })()

  const parsed = parseSeismicSignedTransaction(serializedTransaction)
  expect(parsed.signatureScheme).toBe(
    isPqAccount(account) ? 'ml-dsa-65' : 'ecdsa'
  )
  expect(parsed.valid).toBe(true)
  expect(parsed.from).toBe(account.address)
  expect(parsed.unsigned).toBe(serializeSeismicTransaction(seismicTx))
  const fields = fromRlp(sliceHex(parsed.unsigned, 1), 'hex')
  expect(fields[7]).toBe(client.getEncapsulatedKey())
}
