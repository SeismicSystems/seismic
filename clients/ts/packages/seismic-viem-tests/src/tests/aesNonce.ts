import { expect } from 'bun:test'
import { AesGcmCrypto } from 'seismic-viem'
import type { Hex } from 'viem'
import { numberToHex } from 'viem'

const AES_KEY_ZEROS =
  '0x0000000000000000000000000000000000000000000000000000000000000000' as Hex

// Reference vectors cross-checked against the Python client
// (`nonce.to_bytes(12, "big")` in clients/py/src/seismic_web3/precompiles/aes.py)
// and the node's U96 field
// (seismic-alloy/crates/consensus/src/transaction/seismic.rs).

export const testCreateNonceZero = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  expect(cipher.createNonce(0)).toBe('0x000000000000000000000000')
}

export const testCreateNonceSmallValueUnchanged = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  // Values below 2^64 encode exactly as before.
  expect(cipher.createNonce(5)).toBe('0x000000000000000000000005')
  expect(cipher.createNonce(256)).toBe('0x000000000000000000000100')
}

export const testCreateNonceAbove64Bits = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  expect(cipher.createNonce(2n ** 64n)).toBe('0x000000010000000000000000')
  expect(cipher.createNonce(2n ** 64n + 5n)).toBe('0x000000010000000000000005')
}

export const testCreateNonceNoCollisionAbove64Bits = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  // Regression test for #249: these pairs used to produce identical nonces.
  expect(cipher.createNonce(2n ** 64n + 5n)).not.toBe(cipher.createNonce(5))
  expect(cipher.createNonce(2n ** 64n)).not.toBe(cipher.createNonce(0))
}

export const testCreateNonceMax96BitValue = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  expect(cipher.createNonce(2n ** 96n - 1n)).toBe('0xffffffffffffffffffffffff')
}

export const testCreateNonceRejectsAt96Bits = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  expect(() => cipher.createNonce(2n ** 96n)).toThrow(
    'Nonce number must fit in 96 bits'
  )
}

export const testCreateNonceRejectsNegative = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  expect(() => cipher.createNonce(-1n)).toThrow(
    'Nonce number must not be negative'
  )
  expect(() => cipher.createNonce(-1)).toThrow(
    'Nonce number must not be negative'
  )
}

export const testCreateNonceRejectsUnsafeNumber = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  // 2^53 + 1 is not representable as a JS number; silently rounding it
  // would produce a different nonce than the caller asked for.
  expect(() => cipher.createNonce(2 ** 53 + 1)).toThrow(
    'Nonce number must be a safe integer'
  )
}

export const testCreateNonceAcceptsSafeIntegerNumber = () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  expect(cipher.createNonce(42)).toBe('0x00000000000000000000002a')
}

export const testEncryptDecryptWithLargeNumericNonce = async () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  const plaintextHex = numberToHex(1_000_000n, { size: 32 })
  const nonce = 2n ** 64n + 5n

  const ciphertext = await cipher.encrypt(plaintextHex, nonce)
  const decrypted = await cipher.decrypt(ciphertext, nonce)
  expect(BigInt(decrypted)).toBe(1_000_000n)
}

export const testNumericAndHexNoncePathsAgree = async () => {
  const cipher = new AesGcmCrypto(AES_KEY_ZEROS)
  const plaintextHex = numberToHex(1_000_000n, { size: 32 })
  const numericNonce = 2n ** 64n + 5n
  const hexNonce = '0x000000010000000000000005' as Hex

  // The numeric path must produce byte-identical ciphertext to the
  // equivalent hex nonce, matching the Python client's 12-byte encoding.
  const fromNumeric = await cipher.encrypt(plaintextHex, numericNonce)
  const fromHex = await cipher.encrypt(plaintextHex, hexNonce)
  expect(fromNumeric).toBe(fromHex)
}
