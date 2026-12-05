/**
 * The live integration suite, written once and run per signing method.
 *
 * `live-classic.test.ts` runs it for every classic (secp256k1 ECDSA) signing
 * method, `live-pq.test.ts` for every post-quantum (ML-DSA-65) one. Each test
 * declares what it needs from the node by the table it is listed in:
 *
 *  - `TRANSPARENT`: no encrypted calldata. Under a classic signing method
 *    these pass on any Seismic node, including one that predates ML-KEM.
 *  - `SHIELDED`: needs the client's ML-KEM-768 encryption context (shielded
 *    writes, signed reads, signed gas estimates), so an ML-KEM node.
 *
 * Everything under a post-quantum signing method also needs a node that
 * accepts ML-DSA-65 signatures and funds the post-quantum dev accounts. Those
 * methods run `PQ_TRANSPARENT` and `PQ_SHIELDED` as well: what only a
 * transaction signed with ML-DSA-65 can show.
 */
import { beforeAll, describe, expect, test } from 'bun:test'
import type { Account, Chain } from 'viem'
import { bytesToHex, createPublicClient, hexToBytes, http } from 'viem'
import {
  mnemonicToAccount,
  privateKeyToAccount,
  toAccount,
} from 'viem/accounts'

import { type NodeConnection, connectToNode } from '@sviem-tests/connect.ts'
import {
  TEST_ACCOUNT_PRIVATE_KEY,
  TEST_ECDSA_ACCOUNT_PRIVATE_KEY,
  TEST_MNEMONIC,
} from '@sviem-tests/constants.ts'
import { testAesKeygen } from '@sviem-tests/tests/aesKeygen.ts'
import { testNativeBalanceOnNode } from '@sviem-tests/tests/balance.ts'
import {
  testConcurrentReads,
  testConcurrentShieldedTransactions,
} from '@sviem-tests/tests/concurrency.ts'
import { testSeismicTx } from '@sviem-tests/tests/contract/contract.ts'
import {
  testDepositContract,
  testDepositEventsMatchSummitVectors,
} from '@sviem-tests/tests/contract/depositContract.ts'
import { testSeismicTxEncoding } from '@sviem-tests/tests/encoding.ts'
import {
  testGetStorageAtThrows,
  testSignedCallWithoutToThrows,
} from '@sviem-tests/tests/errorPaths.ts'
import {
  testCheapWriteWithEstimatedGas,
  testLifecycleWithEstimatedGas,
  testWriteUsesEstimatedGasNot30M,
  testWriteWithExplicitGasSkipsEstimation,
  testWriteWithoutExplicitGasSucceeds,
} from '@sviem-tests/tests/estimateGas.ts'
import {
  testPqSignatureLookups,
  testPqSignatureLookupsSeismic,
} from '@sviem-tests/tests/pqSignatureLookups.ts'
import {
  testAesGcm,
  testEcdh,
  testHkdfHex,
  testHkdfString,
  testPqSigVerify,
  testRng,
  testRngWithPers,
  testSecp256k1,
} from '@sviem-tests/tests/precompiles.ts'
import { testSeismicTxCalldataIsEncrypted } from '@sviem-tests/tests/privacy.ts'
import { testRngDifferentPersProducesDifferentResults } from '@sviem-tests/tests/rngUniqueness.ts'
import { testDwriteContractUsesSecurityParams } from '@sviem-tests/tests/securityParams.ts'
import {
  testSignedCallDirect,
  testSignedCallHistoricalState,
  testSignedCallWithExplicitNonce,
  testSignedCallWithSecurityParams,
  testSignedCallWithValue,
} from '@sviem-tests/tests/signedCallDirect.ts'
import {
  testEstimateGasDecryptsRevertReason,
  testEstimateGasRevertWireFormatIsEncrypted,
  testSignedCallDecryptsRevertReason,
  testSignedReadRevertWireFormatIsEncrypted,
} from '@sviem-tests/tests/signedReadRevert.ts'
import {
  testRawSignedSeismicTx,
  testStandardTxTypes,
} from '@sviem-tests/tests/signingPaths.ts'
import {
  testHasShieldedParamsDetectsShielded,
  testHasShieldedParamsDetectsTransparent,
  testHasShieldedParamsTransparentContract,
  testHasShieldedParamsViewFunctions,
  testSmartReadAfterSmartWrite,
  testSmartReadTransparentContract,
  testSmartReadTransparentParam,
  testSmartRoutingLifecycle,
  testSmartWalletActionsLifecycle,
  testSmartWalletReadTransparent,
  testSmartWalletWriteShielded,
  testSmartWalletWriteTransparent,
  testSmartWriteShieldedParam,
  testSmartWriteTransparentContract,
  testSmartWriteTransparentParam,
  testSreadAlwaysShielded,
  testSreadContractAlwaysShielded,
  testSwriteAlwaysShielded,
  testSwriteContractAlwaysShielded,
  testTwriteContractRemapsShieldedTypes,
  testTwriteRemapsShieldedTypes,
} from '@sviem-tests/tests/smartRouting/smartRouting.ts'
import {
  testLegacyTxTrace,
  testSeismicTxTrace,
} from '@sviem-tests/tests/trace.ts'
import {
  testContractTreadIsntSeismicTx,
  testContractTreadRejectsAccountOption,
  testContractTreadWithPublicOnlyClient,
  testShieldedWalletClientTreadIsntSeismicTx,
  testShieldedWalletClientTreadRejectsAccountOption,
  testViemReadContractIsntSeismicTx,
} from '@sviem-tests/tests/transparentContract/tread-contract.ts'
import {
  testContractTwriteIsntSeismicTx,
  testShieldedWalletClientTwriteIsntSeismicTx,
  testViemWriteContractIsntSeismicTx,
} from '@sviem-tests/tests/transparentContract/twrite-contract.ts'
import {
  testSeismicCallTypedData,
  testSeismicTxTypedData,
} from '@sviem-tests/tests/typedData.ts'
import { testWsConnection } from '@sviem-tests/tests/ws.ts'
import {
  testWsBlockSubscription,
  testWsPrecompileCall,
  testWsRngCall,
} from '@sviem-tests/tests/wsExtended.ts'
import {
  mnemonicToPqAccount,
  privateKeyToPqAccount,
  toPqAccount,
} from '@sviem/accounts/pqAccount.ts'
import { txSignatureScheme } from '@sviem/crypto/pq.ts'

const TIMEOUT_MS = 120_000

/** Connects to the node under test before the first test of the file. */
export const useNode = (): NodeConnection => {
  const node = {} as NodeConnection
  beforeAll(async () => {
    try {
      Object.assign(node, await connectToNode())
    } catch (e) {
      console.error('Setup failed:', e)
      process.exit(1)
    }
  })
  return node
}

/**
 * How much of the suite runs under a signing method.
 *
 *  - `full`: every test. One method per signature scheme.
 *  - `signing`: the tests whose requests differ by signer, one per transaction
 *    envelope and Seismic signing path. For further ways to build a local
 *    account, which share all the remaining code with the `full` method. A
 *    dev reth mines one transaction a second, so repeating every test for
 *    every method would not fit the CI job.
 *  - `node-signed`: the tests that can run when the node holds the key
 *    (`json-rpc` accounts): sanvil signs for its dev accounts, reth for none.
 */
type Scope = 'full' | 'signing' | 'node-signed'

export type SigningMethod = {
  label: string
  account: Account
  scope: Scope
}

const ecdsa = privateKeyToAccount(TEST_ECDSA_ACCOUNT_PRIVATE_KEY)

/** secp256k1 ECDSA: dev account 0 of the test mnemonic, built every way. */
export const CLASSIC_SIGNING_METHODS: SigningMethod[] = [
  {
    label: 'ECDSA private key (privateKeyToAccount)',
    account: ecdsa,
    scope: 'full',
  },
  {
    label: 'ECDSA mnemonic (mnemonicToAccount)',
    account: mnemonicToAccount(TEST_MNEMONIC),
    scope: 'signing',
  },
  {
    label: 'ECDSA external signer (toAccount)',
    account: toAccount({
      address: ecdsa.address,
      signMessage: ecdsa.signMessage,
      signTransaction: ecdsa.signTransaction,
      signTypedData: ecdsa.signTypedData,
    }),
    scope: 'signing',
  },
  {
    label: 'ECDSA node-managed account (JSON-RPC)',
    account: { type: 'json-rpc', address: ecdsa.address },
    scope: 'node-signed',
  },
]

const pq = privateKeyToPqAccount(TEST_ACCOUNT_PRIVATE_KEY)
const pqKeys = txSignatureScheme.keygen(hexToBytes(TEST_ACCOUNT_PRIVATE_KEY))

/** ML-DSA-65: post-quantum dev account 0 of the test mnemonic, built every way. */
export const PQ_SIGNING_METHODS: SigningMethod[] = [
  {
    label: 'ML-DSA-65 seed (privateKeyToPqAccount)',
    account: pq,
    scope: 'full',
  },
  {
    label: 'ML-DSA-65 mnemonic (mnemonicToPqAccount)',
    account: mnemonicToPqAccount(TEST_MNEMONIC),
    scope: 'signing',
  },
  {
    // What a wallet keyring provides: a public key and an async signer.
    label: 'ML-DSA-65 external signer (toPqAccount)',
    account: toPqAccount({
      publicKey: bytesToHex(pqKeys.publicKey),
      sign: async (digest) =>
        bytesToHex(
          txSignatureScheme.sign(hexToBytes(digest), pqKeys.secretKey)
        ),
    }),
    scope: 'signing',
  },
  {
    label: 'ML-DSA-65 node-managed account (JSON-RPC)',
    account: { type: 'json-rpc', address: pq.address },
    scope: 'node-signed',
  },
]

type SignerArgs = { chain: Chain; url: string; account: Account }

type SignerTest = {
  group: string
  name: string
  /** The narrowest scope that still runs this test; `full` if omitted. */
  scope?: 'signing' | 'node-signed'
  run: (args: SignerArgs) => Promise<unknown>
}

/** No encrypted calldata: nothing here needs an ML-KEM node. */
const TRANSPARENT: SignerTest[] = [
  {
    group: 'twrite should not use seismic tx',
    name: 'ShieldedContract.twrite should not use seismic tx',
    run: testContractTwriteIsntSeismicTx,
  },
  {
    group: 'twrite should not use seismic tx',
    name: 'viem writeContract should not use seismic tx',
    run: testViemWriteContractIsntSeismicTx,
  },
  {
    group: 'twrite should not use seismic tx',
    name: 'ShieldedWalletClient.twriteContract does not use seismic tx',
    scope: 'node-signed',
    run: testShieldedWalletClientTwriteIsntSeismicTx,
  },
  {
    group: 'tread should not use seismic tx',
    name: 'ShieldedContract.tread should not use seismic tx',
    run: testContractTreadIsntSeismicTx,
  },
  {
    group: 'tread should not use seismic tx',
    name: 'viem readContract should not use seismic tx',
    run: testViemReadContractIsntSeismicTx,
  },
  {
    group: 'tread should not use seismic tx',
    name: 'ShieldedContract.tread rejects account because it is always transparent',
    run: testContractTreadRejectsAccountOption,
  },
  {
    group: 'tread should not use seismic tx',
    name: 'ShieldedContract.tread works with a public-only keyed client',
    run: testContractTreadWithPublicOnlyClient,
  },
  {
    group: 'tread should not use seismic tx',
    name: 'ShieldedWalletClient.treadContract rejects account because it is always transparent',
    run: testShieldedWalletClientTreadRejectsAccountOption,
  },
  {
    group: 'tread should not use seismic tx',
    name: 'ShieldedWalletClient.treadContract does not use seismic tx',
    run: testShieldedWalletClientTreadIsntSeismicTx,
  },
  {
    group: 'Transaction Trace',
    name: 'Legacy Tx keeps input in trace',
    scope: 'signing',
    run: testLegacyTxTrace,
  },
  {
    group: 'Standard transaction types',
    name: 'legacy, EIP-2930 and EIP-1559 transfers reach the chain',
    scope: 'signing',
    run: testStandardTxTypes,
  },
  {
    group: 'Smart routing: contract.write',
    name: 'contract.write routes to transparent tx for no shielded params',
    run: testSmartWriteTransparentParam,
  },
  {
    group: 'Smart routing: contract.write',
    name: 'contract.write on transparent contract uses transparent tx',
    run: testSmartWriteTransparentContract,
  },
  {
    group: 'Smart routing: contract.read',
    name: 'contract.read routes to transparent read for no shielded inputs',
    run: testSmartReadTransparentParam,
  },
  {
    group: 'Smart routing: contract.read',
    name: 'contract.read on transparent contract uses transparent read',
    run: testSmartReadTransparentContract,
  },
  {
    group: 'twrite/tread remap shielded types',
    name: 'contract.twrite remaps suint256 and sends non-seismic tx',
    run: testTwriteRemapsShieldedTypes,
  },
  {
    group: 'twrite/tread remap shielded types',
    name: 'walletClient.twriteContract remaps suint256 and sends non-seismic tx',
    run: testTwriteContractRemapsShieldedTypes,
  },
  {
    group: 'Smart routing: wallet client actions',
    name: 'walletClient.writeContract routes to transparent for no shielded params',
    run: testSmartWalletWriteTransparent,
  },
  {
    group: 'Smart routing: wallet client actions',
    name: 'walletClient.readContract routes to transparent for no shielded inputs',
    run: testSmartWalletReadTransparent,
  },
  {
    group: 'Error paths',
    name: 'signedCall without to address throws',
    run: testSignedCallWithoutToThrows,
  },
  {
    // `increment()` has no shielded parameter, so these writes route
    // transparently despite the helper's name.
    group: 'Concurrent transactions',
    name: 'multiple sequential smart-routed writes all succeed',
    run: testConcurrentShieldedTransactions,
  },
  {
    group: 'Native balance',
    name: 'reads real native funds',
    scope: 'signing',
    run: testNativeBalanceOnNode,
  },
]

/** Needs the ML-KEM-768 encryption context, so an ML-KEM node. */
const SHIELDED: SignerTest[] = [
  {
    group: 'Seismic Contract',
    name: 'deploy & call contracts with seismic tx',
    scope: 'node-signed',
    run: testSeismicTx,
  },
  {
    group: 'Security params',
    name: 'dwriteContract forwards explicit Seismic metadata overrides',
    run: testDwriteContractUsesSecurityParams,
  },
  {
    group: 'Signed estimate gas',
    name: 'cheap shielded writes satisfy the encrypted calldata admission floor',
    run: testCheapWriteWithEstimatedGas,
  },
  {
    group: 'Signed estimate gas',
    name: 'write without explicit gas auto-estimates and succeeds',
    run: testWriteWithoutExplicitGasSucceeds,
  },
  {
    group: 'Signed estimate gas',
    name: 'write uses estimated gas, not 30M default',
    run: testWriteUsesEstimatedGasNot30M,
  },
  {
    group: 'Signed estimate gas',
    name: 'explicit gas skips estimation',
    run: testWriteWithExplicitGasSkipsEstimation,
  },
  {
    group: 'Signed estimate gas',
    name: 'full lifecycle with auto-estimated gas',
    run: testLifecycleWithEstimatedGas,
  },
  // The deposit itself is a transparent write, but it is payable: its gas
  // comes from a signed estimate, which carries encrypted calldata. (A node
  // ignores `value` in an unsigned estimate, so that one reverts.)
  {
    group: 'Deposit Contract (transparent write, signed gas estimate)',
    name: 'deploy & test deposit contract functionality',
    run: testDepositContract,
  },
  {
    group: 'Deposit Contract (transparent write, signed gas estimate)',
    name: 'deposit events match summit golden vectors',
    run: testDepositEventsMatchSummitVectors,
  },
  {
    group: 'Seismic Transaction Encoding',
    name: 'node detects and parses seismic transaction',
    scope: 'signing',
    run: testSeismicTxEncoding,
  },
  {
    group: 'Transaction Trace',
    name: 'Seismic Tx removes input from trace',
    run: testSeismicTxTrace,
  },
  {
    group: 'Seismic signing paths',
    name: 'raw-signed (messageVersion 0) seismic tx reaches the chain',
    scope: 'signing',
    run: testRawSignedSeismicTx,
  },
  {
    group: 'Smart routing: contract.write',
    name: 'contract.write routes to shielded tx for suint256 param',
    run: testSmartWriteShieldedParam,
  },
  {
    group: 'Smart routing: contract.read',
    name: 'contract.read returns correct data after smart write cycle',
    run: testSmartReadAfterSmartWrite,
  },
  {
    group: 'Force shielded: contract.swrite / contract.sread',
    name: 'contract.swrite always uses seismic tx even for transparent functions',
    run: testSwriteAlwaysShielded,
  },
  {
    group: 'Force shielded: contract.swrite / contract.sread',
    name: 'contract.sread always uses signed read even for transparent functions',
    run: testSreadAlwaysShielded,
  },
  {
    group: 'Smart routing: wallet client actions',
    name: 'walletClient.writeContract routes to shielded for suint256',
    run: testSmartWalletWriteShielded,
  },
  {
    group: 'Force shielded: wallet client actions',
    name: 'walletClient.swriteContract always uses seismic tx',
    run: testSwriteContractAlwaysShielded,
  },
  {
    group: 'Force shielded: wallet client actions',
    name: 'walletClient.sreadContract always uses signed read',
    run: testSreadContractAlwaysShielded,
  },
  {
    group: 'Smart routing: end-to-end lifecycle',
    name: 'full lifecycle via contract proxy with all routing modes',
    run: testSmartRoutingLifecycle,
  },
  {
    group: 'Smart routing: end-to-end lifecycle',
    name: 'full lifecycle via wallet client actions with all routing modes',
    run: testSmartWalletActionsLifecycle,
  },
  {
    group: 'Privacy invariants',
    name: 'seismic tx calldata is encrypted on-chain',
    run: testSeismicTxCalldataIsEncrypted,
  },
  {
    group: 'SignedCall standalone',
    name: 'signedCall directly reads contract state',
    run: testSignedCallDirect,
  },
  {
    group: 'SignedCall standalone',
    name: 'signedCall preserves historical block selection',
    run: testSignedCallHistoricalState,
  },
  {
    group: 'SignedCall standalone',
    name: 'signedCall with custom security params',
    run: testSignedCallWithSecurityParams,
  },
  {
    group: 'SignedCall standalone',
    name: 'signedCall with an explicit nonce',
    run: testSignedCallWithExplicitNonce,
  },
  {
    group: 'SignedCall standalone',
    name: 'signedCall with a value',
    run: testSignedCallWithValue,
  },
  {
    group: 'SignedCall standalone',
    name: 'signed-read revert is encrypted on the wire but decryptable by the signer',
    run: testSignedReadRevertWireFormatIsEncrypted,
  },
  {
    group: 'SignedCall standalone',
    name: 'signedCall surfaces the decrypted revert reason',
    run: testSignedCallDecryptsRevertReason,
  },
  {
    group: 'SignedCall standalone',
    name: 'signed estimateGas surfaces the decrypted revert reason',
    run: testEstimateGasDecryptsRevertReason,
  },
  {
    group: 'SignedCall standalone',
    name: 'signed estimateGas revert is encrypted on the wire but decryptable by the signer',
    run: testEstimateGasRevertWireFormatIsEncrypted,
  },
  {
    group: 'Concurrent transactions',
    name: 'concurrent reads via different methods return consistent results',
    run: testConcurrentReads,
  },
  // Typed Data tests are placed last because they use EIP-712 messageVersion=2
  // signing which may fail on older sreth versions, and a failure here would
  // corrupt the shared account nonce for all subsequent tests.
  {
    group: 'Typed Data',
    name: 'client can sign a seismic typed message',
    scope: 'signing',
    run: testSeismicCallTypedData,
  },
  {
    group: 'Typed Data',
    name: 'client can sign via eth_signTypedData',
    scope: 'signing',
    run: testSeismicTxTypedData,
  },
]

/** Under a post-quantum signing method only, next to `TRANSPARENT`. */
const PQ_TRANSPARENT: SignerTest[] = [
  {
    group: 'ML-DSA-65 signature lookups',
    name: 'includePqSignatures returns the key and signature of an EIP-1559 tx',
    scope: 'signing',
    run: testPqSignatureLookups,
  },
]

/** Under a post-quantum signing method only, next to `SHIELDED`. */
const PQ_SHIELDED: SignerTest[] = [
  {
    group: 'ML-DSA-65 signature lookups',
    name: 'includePqSignatures returns the key and signature of a seismic tx',
    scope: 'signing',
    run: testPqSignatureLookupsSeismic,
  },
]

const SCOPES: Scope[] = ['full', 'signing', 'node-signed']

/** Registers `tests` as `group > name`, keeping their order. */
const describeGroups = <T extends { group: string; name: string }>(
  tests: T[],
  run: (t: T) => Promise<unknown>
) => {
  for (const group of new Set(tests.map((t) => t.group))) {
    describe(group, () => {
      for (const t of tests.filter((t) => t.group === group)) {
        test(t.name, () => run(t), { timeout: TIMEOUT_MS })
      }
    })
  }
}

/** Runs the shared suite under one signing method. */
export const describeSigningMethod = (
  node: NodeConnection,
  method: SigningMethod
) => {
  const { label, account, scope } = method
  const pq = PQ_SIGNING_METHODS.includes(method)
  const run = async (t: SignerTest) => {
    const { chain, url } = node
    const result = () => t.run({ chain, url, account })
    if (account.type !== 'json-rpc') return result()
    // A node only signs for accounts it manages: sanvil does, reth does not.
    const version = await createPublicClient({
      chain,
      transport: http(url),
    }).request({ method: 'web3_clientVersion' })
    if (version.toLowerCase().includes('reth')) {
      await expect(result()).rejects.toThrow(/unknown account/i)
    } else {
      await result()
    }
  }
  const inScope = (t: SignerTest) =>
    SCOPES.indexOf(t.scope ?? 'full') >= SCOPES.indexOf(scope)

  describe(label, () => {
    describe('transparent', () =>
      describeGroups(
        [...TRANSPARENT, ...(pq ? PQ_TRANSPARENT : [])].filter(inScope),
        run
      ))
    describe('shielded (needs ML-KEM)', () =>
      describeGroups(
        [...SHIELDED, ...(pq ? PQ_SHIELDED : [])].filter(inScope),
        run
      ))
  })
}

type NodeTest = {
  group: string
  name: string
  run: (node: NodeConnection) => unknown
}

/** Tests that sign nothing: every Seismic node passes them. */
export const NODE_TESTS: NodeTest[] = [
  { group: 'AES', name: 'generates AES key correctly', run: testAesKeygen },
  {
    group: 'Websocket Connection',
    name: 'should connect to the ws',
    run: testWsConnection,
  },
  { group: 'Seismic Precompiles', name: 'RNG(1)', run: (n) => testRng(n, 1) },
  { group: 'Seismic Precompiles', name: 'RNG(8)', run: (n) => testRng(n, 8) },
  { group: 'Seismic Precompiles', name: 'RNG(32)', run: (n) => testRng(n, 32) },
  {
    group: 'Seismic Precompiles',
    name: 'RNG(32, pers)',
    run: (n) => testRngWithPers(n, 32),
  },
  { group: 'Seismic Precompiles', name: 'ECDH', run: testEcdh },
  { group: 'Seismic Precompiles', name: 'HKDF(string)', run: testHkdfString },
  { group: 'Seismic Precompiles', name: 'HKDF(hex)', run: testHkdfHex },
  { group: 'Seismic Precompiles', name: 'AES-GCM', run: testAesGcm },
  { group: 'Seismic Precompiles', name: 'secp256k1', run: testSecp256k1 },
  {
    group: 'hasShieldedParams utility',
    name: 'detects shielded params (suint256)',
    run: testHasShieldedParamsDetectsShielded,
  },
  {
    group: 'hasShieldedParams utility',
    name: 'detects transparent params (no shielded types)',
    run: testHasShieldedParamsDetectsTransparent,
  },
  {
    group: 'hasShieldedParams utility',
    name: 'view functions with no inputs are not shielded',
    run: testHasShieldedParamsViewFunctions,
  },
  {
    group: 'hasShieldedParams utility',
    name: 'transparent contract has no shielded functions',
    run: testHasShieldedParamsTransparentContract,
  },
  {
    group: 'Error paths',
    name: 'getStorageAt throws on shielded public client',
    run: testGetStorageAtThrows,
  },
  {
    group: 'RNG uniqueness',
    name: 'RNG with different personalization produces different results',
    run: testRngDifferentPersProducesDifferentResults,
  },
  {
    group: 'WebSocket extended',
    name: 'WS client can get block number',
    run: testWsBlockSubscription,
  },
  {
    group: 'WebSocket extended',
    name: 'WS client can call getTeePublicKey',
    run: testWsPrecompileCall,
  },
  {
    group: 'WebSocket extended',
    name: 'WS client can call RNG precompile',
    run: testWsRngCall,
  },
]

/** Post-quantum node features that do not depend on who signs. */
export const PQ_NODE_TESTS: NodeTest[] = [
  {
    group: 'Seismic Precompiles',
    name: 'PQ signature verify',
    run: testPqSigVerify,
  },
]

export const describeNodeTests = (node: NodeConnection, tests: NodeTest[]) =>
  describeGroups(tests, async (t) => t.run(node))
