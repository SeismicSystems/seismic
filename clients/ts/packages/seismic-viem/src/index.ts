export type { GasPayment, GasPaymentOptions } from '@sviem/tx/gasPayment.ts'
export { normalizeGasPayment } from '@sviem/tx/gasPayment.ts'
export type { CreateSeismicDevnetParams } from '@sviem/chain.ts'
export type {
  GetBlockWithPqSignaturesParameters,
  GetTransactionWithPqSignatureParameters,
} from '@sviem/actions/pqLookups.ts'
export {
  getBlockWithPqSignatures,
  getTransactionWithPqSignature,
} from '@sviem/actions/pqLookups.ts'
export type {
  PqSignatureFields,
  RpcSeismicTransaction,
  RpcSeismicTransactionResponse,
  SeismicBlock,
  SeismicTransaction,
  SeismicTransactionResponse,
} from '@sviem/tx/response.ts'
export type {
  SeismicBlockParams,
  SeismicElements,
  SeismicSecurityParams,
  SeismicTransactionRequest,
  SeismicTxExtras,
  SeismicTxSerializer,
  TransactionSerializableSeismic,
  TxSeismic,
} from '@sviem/tx/seismicTx.ts'

export type { TxSeismicMetadata } from '@sviem/tx/metadata.ts'
export { buildTxSeismicMetadata } from '@sviem/tx/metadata.ts'
export {
  sanvil,
  seismicTestnet,
  seismicTestnet1,
  seismicTestnet2,
  seismicTestnetGcp1,
  seismicTestnetGcp2,
  localSeismicDevnet,
  createSeismicDevnet,
  createSeismicAzTestnet,
  createSeismicGcpTestnet,
  createSeismicTestnet,
} from '@sviem/chain.ts'
export {
  encodeAuthorizationList,
  SEISMIC_TX_TYPE,
  serializeSeismicTransaction,
} from '@sviem/tx/seismicTx.ts'
export {
  callRpcSchema,
  estimateGasRpcSchema,
  seismicChainFormatters,
  seismicRpcSchema,
} from '@sviem/tx/seismicRpc.ts'

export { signSeismicTxTypedData } from '@sviem/tx/signSeismicTypedData.ts'
export type {
  EcdsaTypedDataSignature,
  PqTypedDataSignature,
  SeismicTypedDataSignature,
} from '@sviem/tx/signSeismicTypedData.ts'

export { getShieldedContract } from '@sviem/contract/contract.ts'
export {
  signedReadContract,
  transparentReadContract,
} from '@sviem/contract/read.ts'
export { signedCall } from '@sviem/tx/signedCall.ts'
export { decryptRevertError } from '@sviem/tx/revertDecrypt.ts'
export type { ShieldedWriteContractDebugResult } from '@sviem/contract/write.ts'
export {
  shieldedWriteContract,
  shieldedWriteContractDebug,
  transparentWriteContract,
} from '@sviem/contract/write.ts'
// TODO(samlaf): Revisit whether getPlaintextCalldata should remain part of the public
// package surface. It is currently used by tests, but likely belongs as an
// internal helper rather than a root re-export.
export { getPlaintextCalldata } from '@sviem/contract/calldata.ts'
export {
  hasShieldedParams,
  remapSeismicAbiInputs,
} from '@sviem/contract/abi.ts'

export {
  createShieldedPublicClient,
  createShieldedWalletClient,
  getEncryption,
} from '@sviem/client.ts'
export {
  encryptionActions,
  isEncryptionAvailable,
} from '@sviem/actions/encryption.ts'
export { EncryptionUnavailableError } from '@sviem/error/encryption.ts'
export type { EncryptionActions } from '@sviem/actions/encryption.ts'

export {
  isPqAccount,
  mnemonicToPqAccount,
  pqHdPath,
  privateKeyToPqAccount,
  splitPqSignature,
  toPqAccount,
} from '@sviem/accounts/pqAccount.ts'
export type { PqLocalAccount, PqSigner } from '@sviem/accounts/pqAccount.ts'
export {
  appendPqSignature,
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
} from '@sviem/tx/pqCodec.ts'
export type {
  ParsedEcdsaSignedTransaction,
  ParsedPqSignedTransaction,
  ParsedSeismicSignedTransaction,
} from '@sviem/tx/pqCodec.ts'
export {
  ML_DSA_65_SCHEME_ID,
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  addressFromPublicKey,
  txKem,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'
export {
  ML_DSA_65_SIGNATURE_GAS,
  TX_SIGNATURE_GAS,
  gasLimitFromTwinEstimate,
  seismicPoolGasMinimum,
} from '@sviem/tx/gas.ts'
export type { WireGasParameters } from '@sviem/tx/gas.ts'

export type {
  ShieldedPublicClient,
  ShieldedWalletClient,
  GetSeismicClientsParameters,
} from '@sviem/client.ts'

export type { ShieldedContract } from '@sviem/contract/contract.ts'

export { getNativeBalance } from '@sviem/actions/getNativeBalance.ts'
export type { GetNativeBalanceParameters } from '@sviem/actions/getNativeBalance.ts'

export type {
  CheckFaucetParams,
  CheckFaucetResult,
} from '@sviem/extensions/faucet.ts'
export {
  checkFaucet,
  parseFaucetResponseHash,
} from '@sviem/extensions/faucet.ts'

export type {
  GetTxExplorerUrlParams,
  GetAddressExplorerUrlParams,
  GetBlockExplorerUrlParams,
  GetTokenExplorerUrlParams,
  GetExplorerUrlOptions,
  GetTxExplorerOptions,
  GetAddressExplorerOptions,
  GetBlockExplorerOptions,
  GetTokenExplorerOptions,
} from '@sviem/explorer.ts'
export {
  getExplorerUrl,
  txExplorerUrl,
  addressExplorerUrl,
  blockExplorerUrl,
  tokenExplorerUrl,
} from '@sviem/explorer.ts'

export { compressPublicKey } from '@sviem/crypto/secp.ts'
export {
  encodeSeismicMetadataAsAAD,
  encodeSeismicResponseAAD,
} from '@sviem/crypto/aead.ts'
export {
  AesKeyDomain,
  AesGcmCrypto,
  generateAesKey,
  deriveAesKey,
  sharedKeyFromPoint,
  sharedSecretPoint,
  splitResponseIv,
  RESPONSE_IV_LENGTH,
  RESPONSE_FORMAT_VERSION,
  MIN_RESPONSE_LENGTH,
} from '@sviem/crypto/aes.ts'
export { randomEncryptionNonce } from '@sviem/crypto/nonce.ts'
export type { EncryptionNonce } from '@sviem/crypto/nonce.ts'

export { rng, rngPrecompile } from '@sviem/precompiles/rng.ts'
export { hdfk, hdfkPrecompile } from '@sviem/precompiles/hkdf.ts'
export { ecdh, ecdhPrecompile } from '@sviem/precompiles/ecdh.ts'
export type { EcdhParams } from '@sviem/precompiles/ecdh.ts'
export {
  aesGcmEncrypt,
  aesGcmDecrypt,
  aesGcmEncryptPrecompile,
  aesGcmDecryptPrecompile,
} from '@sviem/precompiles/aes.ts'
export type {
  AesGcmEncryptionParams,
  AesGcmDecryptionParams,
} from '@sviem/precompiles/aes.ts'
export {
  secp256k1Sig,
  secp256k1SigPrecompile,
} from '@sviem/precompiles/secp256k1.ts'
export type { Secp256K1SigParams } from '@sviem/precompiles/secp256k1.ts'
export {
  ML_DSA_65_VERIFY_ADDRESS,
  ML_DSA_65_VERIFY_GAS,
  mlDsa65Verify,
  mlDsa65VerifyPrecompile,
} from '@sviem/precompiles/mlDsa65Verify.ts'
export type { MlDsa65VerifyParams } from '@sviem/precompiles/mlDsa65Verify.ts'

export type { CallClient, Precompile } from '@sviem/precompiles/precompile.ts'
export { DEPOSIT_CONTRACT_ADDRESS } from '@sviem/extensions/depositContract.ts'

// SRC20 event watching
export { parseEncryptedData } from '@sviem/extensions/src20/crypto.ts'
export { watchSRC20Events } from '@sviem/extensions/src20/watchSRC20Events.ts'
export { watchSRC20EventsWithKey } from '@sviem/extensions/src20/watchSRC20EventsWithKey.ts'
export {
  src20PublicActions,
  src20WalletActions,
} from '@sviem/extensions/src20/src20Actions.ts'
export type {
  SRC20PublicActions,
  SRC20WalletActions,
} from '@sviem/extensions/src20/src20Actions.ts'
export type {
  DecryptedTransferLog,
  DecryptedApprovalLog,
  WatchSRC20EventsParams,
  WatchSRC20EventsWithKeyParams,
} from '@sviem/extensions/src20/types.ts'

// Directory contract helpers
export {
  checkRegistration,
  getKeyHash,
  getKey,
  registerKey,
  computeKeyHash,
} from '@sviem/extensions/src20/directory.ts'
export { DIRECTORY_ADDRESS, DirectoryAbi } from '@sviem/abis/directory.ts'
