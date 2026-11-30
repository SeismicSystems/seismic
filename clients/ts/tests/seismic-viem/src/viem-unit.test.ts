import { describe, test } from 'bun:test'

import {
  testCreateNonceAbove64Bits,
  testCreateNonceAcceptsSafeIntegerNumber,
  testCreateNonceMax96BitValue,
  testCreateNonceNoCollisionAbove64Bits,
  testCreateNonceRejectsAt96Bits,
  testCreateNonceRejectsNegative,
  testCreateNonceRejectsUnsafeNumber,
  testCreateNonceSmallValueUnchanged,
  testCreateNonceZero,
  testEncryptDecryptWithLargeNumericNonce,
  testNumericAndHexNoncePathsAgree,
} from '@sviem-tests/tests/aesNonce.ts'
import {
  testNativeBalanceBlockSelection,
  testNativeBalanceModes,
  testNativeBalanceNeverFallsBack,
} from '@sviem-tests/tests/balance.ts'
import {
  testAddressExplorerUrlBuildsCorrectUrl,
  testAddressExplorerUrlReturnsNullWithoutExplorer,
  testAddressExplorerUrlWithTab,
  testBlockExplorerUrlBuildsCorrectUrl,
  testBlockExplorerUrlWithTab,
  testGetExplorerUrlBuildsItemUrl,
  testGetExplorerUrlBuildsItemUrlWithTab,
  testGetExplorerUrlReturnsBaseUrlWithoutOptions,
  testGetExplorerUrlReturnsNullForChainWithoutExplorer,
  testGetExplorerUrlReturnsNullForUndefinedChain,
  testSanvilHasNoExplorer,
  testTokenExplorerUrlBuildsCorrectUrl,
  testTokenExplorerUrlWithTab,
  testTxExplorerUrlBuildsCorrectUrl,
  testTxExplorerUrlReturnsNullWithoutChain,
  testTxExplorerUrlWithTab,
} from '@sviem-tests/tests/explorerUrl.ts'
import {
  testCheckFaucetSurfacesRejection,
  testCheckFaucetWaitsForConfirmation,
  testCheckFaucetWithoutBalanceCheck,
  testParseFaucetResponseHashNoPrefix,
  testParseFaucetResponseHashThrowsOnInvalidLength,
  testParseFaucetResponseHashThrowsOnMissingHexPrefix,
  testParseFaucetResponseHashValid,
} from '@sviem-tests/tests/faucet.ts'
import {
  testSplitResponseIvAcceptsTagOnlyBody,
  testSplitResponseIvRejectsEmptyResponse,
  testSplitResponseIvRejectsShortResponse,
  testSplitResponseIvRejectsUnknownVersion,
  testSplitResponseIvSeparatesVersionIvAndBody,
} from '@sviem-tests/tests/responseIv.ts'
import {
  testSerializeMissingChainId,
  testSerializeMissingData,
  testSerializeMissingEncryptionNonce,
  testSerializeMissingEncryptionPubkey,
  testSerializeMissingExpiresAtBlock,
  testSerializeMissingGas,
  testSerializeMissingGasPrice,
  testSerializeMissingNonce,
  testSerializeMissingRecentBlockHash,
  testSerializeMissingTo,
  testSerializeValidTxDoesNotThrow,
} from '@sviem-tests/tests/seismicTxValidation.ts'
import { testSignedCallBlockSelection } from '@sviem-tests/tests/signedCallBlockSelection.ts'
import { testSignedCallRejectsBareZeroX } from '@sviem-tests/tests/signedCallEnvelope.ts'
import {
  testComputeKeyHashDifferentKeysProduceDifferentHashes,
  testComputeKeyHashIsDeterministic,
  testComputeKeyHashMatchesKeccak256,
  testParseEncryptedDataRoundtrip,
  testParseEncryptedDataRoundtripLargeAmount,
  testParseEncryptedDataThrowsOnEmpty,
  testParseEncryptedDataThrowsOnEmptyString,
} from '@sviem-tests/tests/src20Crypto.ts'
import {
  testEmptyAuthorizationListHash,
  testTypedDataIncludesAuthorizationListHash,
} from '@sviem-tests/tests/typedDataUnit.ts'

describe('Native balance', () => {
  test(
    'separates native funds from compatibility balances',
    testNativeBalanceModes
  )
  test(
    'preserves block selectors, including genesis',
    testNativeBalanceBlockSelection
  )
  test(
    'never falls back to a placeholder on errors',
    testNativeBalanceNeverFallsBack
  )
})

describe('Faucet', () => {
  test(
    'claims without reading the recipient balance',
    testCheckFaucetWithoutBalanceCheck
  )
  test('waits for confirmation', testCheckFaucetWaitsForConfirmation)
  test(
    'surfaces server rejection and malformed hashes',
    testCheckFaucetSurfacesRejection
  )
  test('extracts valid hash', testParseFaucetResponseHashValid)
  test(
    'returns null when prefix is missing',
    testParseFaucetResponseHashNoPrefix
  )
  test(
    'rejects invalid hash length',
    testParseFaucetResponseHashThrowsOnInvalidLength
  )
  test(
    'rejects missing hex prefix',
    testParseFaucetResponseHashThrowsOnMissingHexPrefix
  )
})

describe('Signed call block selection', () => {
  for (const mode of ['local', 'json-rpc', 'raw'] as const) {
    for (const [label, selector, expected] of [
      ['default', {}, 'latest'],
      ['genesis', { blockNumber: 0n }, '0x0'],
      ['historical', { blockNumber: 42n }, '0x2a'],
      ['latest', { blockTag: 'latest' }, 'latest'],
      ['pending', { blockTag: 'pending' }, 'pending'],
      ['safe', { blockTag: 'safe' }, 'safe'],
      ['finalized', { blockTag: 'finalized' }, 'finalized'],
      ['earliest', { blockTag: 'earliest' }, 'earliest'],
    ] as const) {
      for (const [nonceLabel, nonce] of [
        ['implicit nonce', undefined],
        ['explicit zero nonce', 0],
        ['explicit nonzero nonce', 3],
      ] as const) {
        test(`${mode}: forwards ${label} with ${nonceLabel}`, () =>
          testSignedCallBlockSelection(mode, selector, expected, nonce))
      }
    }
  }
})

describe('Explorer URL utilities', () => {
  test(
    'getExplorerUrl returns null for undefined chain',
    testGetExplorerUrlReturnsNullForUndefinedChain
  )
  test(
    'getExplorerUrl returns null for chain without explorer',
    testGetExplorerUrlReturnsNullForChainWithoutExplorer
  )
  test(
    'getExplorerUrl returns base URL without options',
    testGetExplorerUrlReturnsBaseUrlWithoutOptions
  )
  test('getExplorerUrl builds item URL', testGetExplorerUrlBuildsItemUrl)
  test(
    'getExplorerUrl builds item URL with tab',
    testGetExplorerUrlBuildsItemUrlWithTab
  )
  test('txExplorerUrl builds correct URL', testTxExplorerUrlBuildsCorrectUrl)
  test('txExplorerUrl appends tab param', testTxExplorerUrlWithTab)
  test(
    'txExplorerUrl returns null without chain',
    testTxExplorerUrlReturnsNullWithoutChain
  )
  test(
    'addressExplorerUrl builds correct URL',
    testAddressExplorerUrlBuildsCorrectUrl
  )
  test('addressExplorerUrl appends tab param', testAddressExplorerUrlWithTab)
  test(
    'addressExplorerUrl returns null without explorer',
    testAddressExplorerUrlReturnsNullWithoutExplorer
  )
  test(
    'blockExplorerUrl builds correct URL',
    testBlockExplorerUrlBuildsCorrectUrl
  )
  test('blockExplorerUrl appends tab param', testBlockExplorerUrlWithTab)
  test(
    'tokenExplorerUrl builds correct URL',
    testTokenExplorerUrlBuildsCorrectUrl
  )
  test('tokenExplorerUrl appends tab param', testTokenExplorerUrlWithTab)
  test('sanvil chain has no explorer', testSanvilHasNoExplorer)
})

describe('seismic tx field validation', () => {
  test('throws when chainId is missing', testSerializeMissingChainId)
  test('throws when nonce is missing', testSerializeMissingNonce)
  test('throws when gasPrice is missing', testSerializeMissingGasPrice)
  test('throws when gas is missing', testSerializeMissingGas)
  test('throws when to is missing', testSerializeMissingTo)
  test(
    'throws when encryptionPubkey is missing',
    testSerializeMissingEncryptionPubkey
  )
  test(
    'throws when encryptionNonce is missing',
    testSerializeMissingEncryptionNonce
  )
  test(
    'throws when recentBlockHash is missing',
    testSerializeMissingRecentBlockHash
  )
  test(
    'throws when expiresAtBlock is missing',
    testSerializeMissingExpiresAtBlock
  )
  test('throws when data is missing', testSerializeMissingData)
  test('valid tx does not throw', testSerializeValidTxDoesNotThrow)
})

describe('SRC20 parseEncryptedData', () => {
  test('throws on empty hex (0x)', testParseEncryptedDataThrowsOnEmpty)
  test('throws on empty string', testParseEncryptedDataThrowsOnEmptyString)
  test(
    'encrypt → pack → parse → decrypt roundtrip',
    testParseEncryptedDataRoundtrip
  )
  test(
    'roundtrip with large amount and different key',
    testParseEncryptedDataRoundtripLargeAmount
  )
})

describe('Directory computeKeyHash', () => {
  test('is deterministic', testComputeKeyHashIsDeterministic)
  test('matches keccak256', testComputeKeyHashMatchesKeccak256)
  test(
    'different keys produce different hashes',
    testComputeKeyHashDifferentKeysProduceDifferentHashes
  )
})

describe('Seismic EIP-712 typed data', () => {
  test('hashes an empty authorization list', testEmptyAuthorizationListHash)
  test(
    'includes authorizationListHash',
    testTypedDataIncludesAuthorizationListHash
  )
})

describe('signed-read response IV', () => {
  test('separates the version, IV, and ciphertext body', () => {
    testSplitResponseIvSeparatesVersionIvAndBody()
  })
  test('accepts a tag-only body', () => {
    testSplitResponseIvAcceptsTagOnlyBody()
  })
  test('rejects a response shorter than the envelope', () => {
    testSplitResponseIvRejectsShortResponse()
  })
  test('rejects an empty response', () => {
    testSplitResponseIvRejectsEmptyResponse()
  })
  test('rejects an unknown format version', () => {
    testSplitResponseIvRejectsUnknownVersion()
  })
})

describe('signedCall envelope handling', () => {
  test('rejects a bare 0x result', async () => {
    await testSignedCallRejectsBareZeroX()
  })
})

describe('AES-GCM numeric nonces', () => {
  test('encodes zero', testCreateNonceZero)
  test('encodes small values as before', testCreateNonceSmallValueUnchanged)
  test('encodes values above 2^64', testCreateNonceAbove64Bits)
  test(
    'values above 2^64 do not collide with small values',
    testCreateNonceNoCollisionAbove64Bits
  )
  test('encodes the maximum 96-bit value', testCreateNonceMax96BitValue)
  test('rejects values at 2^96', testCreateNonceRejectsAt96Bits)
  test('rejects negative values', testCreateNonceRejectsNegative)
  test('rejects non-safe-integer numbers', testCreateNonceRejectsUnsafeNumber)
  test('accepts safe-integer numbers', testCreateNonceAcceptsSafeIntegerNumber)
  test('encrypt/decrypt roundtrips with a large numeric nonce', async () => {
    await testEncryptDecryptWithLargeNumericNonce()
  })
  test('numeric and hex nonce paths agree', async () => {
    await testNumericAndHexNoncePathsAgree()
  })
})
