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
import { privateKeyToAccount } from 'viem/accounts'

import {
  ENCRYPTION_PK,
  TEST_ACCOUNT_PRIVATE_KEY,
  TEST_ECDSA_ACCOUNT_PRIVATE_KEY,
} from '@sviem-tests/constants.ts'

const EMPTY_AUTHORIZATION_LIST_HASH =
  '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347'

const pqAccount = privateKeyToPqAccount(TEST_ACCOUNT_PRIVATE_KEY)
const ecdsaAccount = privateKeyToAccount(TEST_ECDSA_ACCOUNT_PRIVATE_KEY)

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
  const encapsulatedKey = bytesToHex(
    txKem.encapsulate(hexToBytes(ENCRYPTION_PK)).cipherText
  )
  const baseTx = {
    type: 'seismic' as const,
    chainId: 31337,
    nonce: 0,
    gasPrice: 1n,
    gas: 100_000n,
    to: '0x1111111111111111111111111111111111111111' as const,
    value: 0n,
    data: '0x' as const,
    encapsulatedKey,
    encryptionNonce: '0x46a2b6020bba77fcb1e676a6' as const,
    messageVersion: 2,
    recentBlockHash:
      '0x934207181885f6859ca848f5f01091d1957444a920a2bfb262fa043c6c239f90' as const,
    expiresAtBlock: 100n,
    signedRead: false,
  }

  // PQ account returns { signatureScheme: 'ml-dsa-65', pqPublicKey, pqSignature }
  const pqClient = createWalletClient({
    account: pqAccount,
    transport: http('http://127.0.0.1:8545'),
  })
  const pqSigned = await signSeismicTxTypedData(pqClient, baseTx)
  expect(pqSigned.signature.signatureScheme).toBe('ml-dsa-65')
  expect(pqSigned.signature.pqPublicKey).toBe(pqAccount.publicKey)
  const pqView = pqSigned.typedData as unknown as SeismicTypedDataView
  expect(pqView.types.TxSeismic.at(-1)).toEqual({
    name: 'authorizationListHash',
    type: 'bytes32',
  })
  expect(pqView.message.authorizationListHash).toBe(
    EMPTY_AUTHORIZATION_LIST_HASH
  )

  // ECDSA account returns { r, s, yParity } and supports authorization lists
  const ecdsaClient = createWalletClient({
    account: ecdsaAccount,
    transport: http('http://127.0.0.1:8545'),
  })
  const ecdsaSigned = await signSeismicTxTypedData(ecdsaClient, baseTx)
  expect('signatureScheme' in ecdsaSigned.signature).toBe(false)
  if ('signatureScheme' in ecdsaSigned.signature) {
    throw new Error('Expected ECDSA signature')
  }
  expect(ecdsaSigned.signature.r).toMatch(/^0x[0-9a-f]{64}$/)
  expect(ecdsaSigned.signature.s).toMatch(/^0x[0-9a-f]{64}$/)
  const ecdsaView = ecdsaSigned.typedData as unknown as SeismicTypedDataView
  expect(ecdsaView.message.authorizationListHash).toBe(
    EMPTY_AUTHORIZATION_LIST_HASH
  )
}
