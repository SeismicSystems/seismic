import { expect } from 'bun:test'
import {
  encodeAuthorizationList,
  privateKeyToPqAccount,
  signSeismicTxTypedData,
  txKem,
} from 'seismic-viem'
import {
  bytesToHex,
  createWalletClient,
  hexToBytes,
  http,
  keccak256,
} from 'viem'

import {
  ENCRYPTION_PK,
  TEST_ACCOUNT_PRIVATE_KEY,
} from '@sviem-tests/constants.ts'

const EMPTY_AUTHORIZATION_LIST_HASH =
  '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347'

const account = privateKeyToPqAccount(TEST_ACCOUNT_PRIVATE_KEY)

type SeismicTypedDataView = {
  types: {
    TxSeismic: readonly { name: string; type: string }[]
  }
  message: {
    authorizationListHash: string
  }
}

export const testEmptyAuthorizationListHash = () => {
  expect(keccak256(encodeAuthorizationList())).toBe(
    EMPTY_AUTHORIZATION_LIST_HASH
  )
}

export const testTypedDataIncludesAuthorizationListHash = async () => {
  const client = createWalletClient({
    account,
    transport: http('http://127.0.0.1:8545'),
  })
  const { typedData } = await signSeismicTxTypedData(client, {
    type: 'seismic',
    chainId: 31337,
    nonce: 0,
    gasPrice: 1n,
    gas: 100_000n,
    to: '0x1111111111111111111111111111111111111111',
    value: 0n,
    data: '0x',
    encapsulatedKey: bytesToHex(
      txKem.encapsulate(hexToBytes(ENCRYPTION_PK)).cipherText
    ),
    encryptionNonce: '0x46a2b6020bba77fcb1e676a6',
    messageVersion: 2,
    recentBlockHash:
      '0x934207181885f6859ca848f5f01091d1957444a920a2bfb262fa043c6c239f90',
    expiresAtBlock: 100n,
    signedRead: false,
  })

  const view = typedData as unknown as SeismicTypedDataView
  expect(view.types.TxSeismic.at(-1)).toEqual({
    name: 'authorizationListHash',
    type: 'bytes32',
  })
  expect(view.message.authorizationListHash).toBe(EMPTY_AUTHORIZATION_LIST_HASH)
}
