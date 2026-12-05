import { txKem } from 'seismic-viem'
import type { Hex } from 'viem'
import { bytesToHex, hexToBytes } from 'viem'

/** The standard Anvil/Foundry test mnemonic. */
export const TEST_MNEMONIC =
  'test test test test test test test test test test test junk'

/** Signing seed of the test mnemonic's account 0 (`pqHdPath(0)`), funded on dev chains. */
export const TEST_ACCOUNT_PRIVATE_KEY =
  '0x125fecff385e0688a45480079b430e4c327a498447917e86d52887ab335a5fd5' as Hex

/** Standard Anvil/Foundry ECDSA account 0 private key, also funded on dev chains. */
export const TEST_ECDSA_ACCOUNT_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as Hex

/** KEM key-pair seed of the mock TEE. */
export const ENCRYPTION_SK =
  '0x311d54d3bf8359c70827122a44a7b4458733adce3c51c6b59d9acfce85e075057a1f0c6e9b2d4853a6c1e07f94b3d2685c0e17a93f6b84d2e5c07a19b3f4d682' as Hex
/** Encapsulation key of the mock TEE. */
export const ENCRYPTION_PK = bytesToHex(
  txKem.keygen(hexToBytes(ENCRYPTION_SK)).publicKey
)

export const ZERO_ADDRESS =
  '0x0000000000000000000000000000000000000000' as const

export const SAMPLE_TX_HASH =
  '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890' as Hex
