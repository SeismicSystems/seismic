export type { NodeConnection } from '@sviem-tests/connect.ts'
export { connectToNode } from '@sviem-tests/connect.ts'

export type {
  PublicClientArgs,
  WsPublicClientArgs,
  WalletClientArgs,
} from '@sviem-tests/clients.ts'
export {
  LOCAL_POLLING_INTERVAL_MS,
  httpPublicClient,
  httpWalletClient,
  wsPublicClient,
} from '@sviem-tests/clients.ts'

export {
  TEST_ACCOUNT_PRIVATE_KEY,
  ENCRYPTION_SK,
  ENCRYPTION_PK,
  ZERO_ADDRESS,
  SAMPLE_TX_HASH,
} from '@sviem-tests/constants.ts'

export { testSeismicTxEncoding } from '@sviem-tests/tests/encoding.ts'
export { testSeismicTx } from '@sviem-tests/tests/contract/contract.ts'
export { testDepositContract } from '@sviem-tests/tests/contract/depositContract.ts'
export { testDwriteContractUsesSecurityParams } from '@sviem-tests/tests/securityParams.ts'
export {
  testContractTreadIsntSeismicTx,
  testContractTreadRejectsAccountOption,
  testContractTreadWithPublicOnlyClient,
  testShieldedWalletClientTreadRejectsAccountOption,
  testShieldedWalletClientTreadIsntSeismicTx,
  testViemReadContractIsntSeismicTx,
} from '@sviem-tests/tests/transparentContract/tread-contract.ts'
export {
  testContractTwriteIsntSeismicTx,
  testShieldedWalletClientTwriteIsntSeismicTx,
  testViemWriteContractIsntSeismicTx,
} from '@sviem-tests/tests/transparentContract/twrite-contract.ts'
export { testAesKeygen } from '@sviem-tests/tests/aesKeygen.ts'
export { testWsConnection } from '@sviem-tests/tests/ws.ts'
export {
  testSeismicCallTypedData,
  testSeismicTxTypedData,
} from '@sviem-tests/tests/typedData.ts'
export {
  testAesGcm,
  testEcdh,
  testHkdfHex,
  testHkdfString,
  testMlDsa65Verify,
  testRng,
  testRngWithPers,
  testSecp256k1,
} from '@sviem-tests/tests/precompiles.ts'
export {
  testLegacyTxTrace,
  testSeismicTxTrace,
} from '@sviem-tests/tests/trace.ts'

export {
  testHasShieldedParamsDetectsShielded,
  testHasShieldedParamsDetectsTransparent,
  testHasShieldedParamsViewFunctions,
  testHasShieldedParamsTransparentContract,
  testSmartWriteShieldedParam,
  testSmartWriteTransparentParam,
  testSmartReadTransparentParam,
  testSmartReadAfterSmartWrite,
  testSwriteAlwaysShielded,
  testSreadAlwaysShielded,
  testSmartWalletWriteShielded,
  testSmartWalletWriteTransparent,
  testSmartWalletReadTransparent,
  testSwriteContractAlwaysShielded,
  testSreadContractAlwaysShielded,
  testTwriteRemapsShieldedTypes,
  testTwriteContractRemapsShieldedTypes,
  testSmartWriteTransparentContract,
  testSmartReadTransparentContract,
  testSmartRoutingLifecycle,
  testSmartWalletActionsLifecycle,
} from '@sviem-tests/tests/smartRouting/smartRouting.ts'

export {
  testGetExplorerUrlReturnsNullForUndefinedChain,
  testGetExplorerUrlReturnsNullForChainWithoutExplorer,
  testGetExplorerUrlReturnsBaseUrlWithoutOptions,
  testGetExplorerUrlBuildsItemUrl,
  testGetExplorerUrlBuildsItemUrlWithTab,
  testTxExplorerUrlBuildsCorrectUrl,
  testTxExplorerUrlWithTab,
  testTxExplorerUrlReturnsNullWithoutChain,
  testAddressExplorerUrlBuildsCorrectUrl,
  testAddressExplorerUrlWithTab,
  testAddressExplorerUrlReturnsNullWithoutExplorer,
  testBlockExplorerUrlBuildsCorrectUrl,
  testBlockExplorerUrlWithTab,
  testTokenExplorerUrlBuildsCorrectUrl,
  testTokenExplorerUrlWithTab,
  testSanvilHasNoExplorer,
} from '@sviem-tests/tests/explorerUrl.ts'

export {
  testSerializeMissingChainId,
  testSerializeMissingNonce,
  testSerializeMissingGasPrice,
  testSerializeMissingGas,
  testSerializeMissingTo,
  testSerializeMissingEncapsulatedKey,
  testSerializeMissingEncryptionNonce,
  testSerializeMissingRecentBlockHash,
  testSerializeMissingExpiresAtBlock,
  testSerializeMissingData,
  testSerializeValidTxDoesNotThrow,
} from '@sviem-tests/tests/seismicTxValidation.ts'

export {
  testParseEncryptedDataThrowsOnEmpty,
  testParseEncryptedDataThrowsOnEmptyString,
  testParseEncryptedDataRoundtrip,
  testParseEncryptedDataRoundtripLargeAmount,
  testComputeKeyHashIsDeterministic,
  testComputeKeyHashMatchesKeccak256,
  testComputeKeyHashDifferentKeysProduceDifferentHashes,
} from '@sviem-tests/tests/src20Crypto.ts'

export {
  testGetStorageAtThrows,
  testSignedCallWithoutToThrows,
} from '@sviem-tests/tests/errorPaths.ts'

export { testSeismicTxCalldataIsEncrypted } from '@sviem-tests/tests/privacy.ts'

export {
  testNativeBalanceModes,
  testNativeBalanceBlockSelection,
  testNativeBalanceNeverFallsBack,
  testNativeBalanceOnNode,
} from '@sviem-tests/tests/balance.ts'

export {
  testRawSignedSeismicTx,
  testStandardTxTypes,
} from '@sviem-tests/tests/signingPaths.ts'

export {
  testPqSignatureLookups,
  testPqSignatureLookupsSeismic,
} from '@sviem-tests/tests/pqSignatureLookups.ts'

export { testRngDifferentPersProducesDifferentResults } from '@sviem-tests/tests/rngUniqueness.ts'

export {
  testSignedCallDirect,
  testSignedCallHistoricalState,
  testSignedCallWithExplicitNonce,
  testSignedCallWithSecurityParams,
  testSignedCallWithValue,
} from '@sviem-tests/tests/signedCallDirect.ts'

export { testSignedCallBlockSelection } from '@sviem-tests/tests/signedCallBlockSelection.ts'

export {
  testConcurrentShieldedTransactions,
  testConcurrentReads,
} from '@sviem-tests/tests/concurrency.ts'

export {
  testCheckFaucetWithoutBalanceCheck,
  testCheckFaucetWaitsForConfirmation,
  testCheckFaucetSurfacesRejection,
  testParseFaucetResponseHashValid,
  testParseFaucetResponseHashNoPrefix,
  testParseFaucetResponseHashThrowsOnInvalidLength,
  testParseFaucetResponseHashThrowsOnMissingHexPrefix,
} from '@sviem-tests/tests/faucet.ts'

export {
  testWsBlockSubscription,
  testWsPrecompileCall,
  testWsRngCall,
} from '@sviem-tests/tests/wsExtended.ts'

export { loadDotenv } from '@sviem-tests/util.ts'

/**
 * @deprecated Use {@link connectToNode} instead.
 * The tests in this repo have moved to external management for nodes (sanvil, sreth, etc).
 * This allows for more flexible testing against different nodes (local, testnet, etc) without coupling the tests to node management.
 * This way the tests just need a URL to connect to, such that the test suite can be run against any node (local build, remote testnet, etc).
 * Management of local tests that need an anvil/sreth to be started is now managed by mise (see clients/ts.mise.toml), which uses the process manager (pitchfork) to start/stop nodes as needed.
 */
export type { RunProcessOptions } from '@sviem-tests/process/manage.ts'
export type { RethProcessOptions } from '@sviem-tests/process/chains/reth.ts'
export type {
  NodeProcess,
  NodeProcessOptions,
  SpawnedNode,
} from '@sviem-tests/process/node.ts'
export {
  runProcess,
  killProcess,
  waitForProcessExit,
} from '@sviem-tests/process/manage.ts'
export { setupRethNode } from '@sviem-tests/process/chains/reth.ts'
export { setupAnvilNode } from '@sviem-tests/process/chains/anvil.ts'
export { envChain, setupNode, buildNode } from '@sviem-tests/process/node.ts'
