import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { Address, Hex } from 'viem'
import {
  bytesToHex,
  concatHex,
  createWalletClient,
  custom,
  fromRlp,
  hashMessage,
  hexToBigInt,
  hexToBytes,
  keccak256,
  sliceHex,
  toRlp,
} from 'viem'

import {
  appendPqSignature,
  mnemonicToPqAccount,
  parsePqSignedTransaction,
  pqHdPath,
  privateKeyToPqAccount,
  splitPqSignature,
  toPqAccount,
} from '@sviem/accounts/pqAccount.ts'
import { encryptionActions } from '@sviem/actions/encryption.ts'
import { getEncryption } from '@sviem/client.ts'
import { encodeSeismicMetadataAsAAD } from '@sviem/crypto/aead.ts'
import { AesGcmCrypto, AesKeyDomain, deriveAesKey } from '@sviem/crypto/aes.ts'
import {
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  txKem,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'
import { TX_SIGNATURE_GAS, shieldedWriteGas } from '@sviem/tx/gas.ts'
import type { TxSeismicMetadata } from '@sviem/tx/metadata.ts'
import { serializeSeismicTransaction } from '@sviem/tx/seismicTx.ts'
import { signSeismicTxTypedData } from '@sviem/tx/signSeismicTypedData.ts'

// Known-answer vectors produced by the Rust node stack (seismic-alloy).
type Vector = {
  raw: Hex
  signingHash: Hex
  txHash: Hex
  sender: Address
  encapsulatedKey: Hex
  encapsulationRandomness: Hex
  sharedSecret: Hex
  aad: Hex
  plaintextCalldata: Hex
  encryptedResponse?: Hex
  responsePlaintext?: Hex
}
const vectors = JSON.parse(
  readFileSync(new URL('../fixtures/pq-vectors.json', import.meta.url), 'utf8')
) as {
  shieldedWrite: Vector
  signedRead: Vector
  signer: {
    mnemonic: string
    path: string
    seed: Hex
    publicKey: Hex
    address: Address
  }
  tee: { seed: Hex; encapsulationKey: Hex }
}
const { signer, tee } = vectors

const num = (field: Hex): bigint => (field === '0x' ? 0n : hexToBigInt(field))

/** Decodes a vector's envelope into its 15 tx fields, public key and signature. */
const decode = (raw: Hex) => {
  expect(sliceHex(raw, 0, 1)).toBe('0x4a')
  const items = fromRlp(sliceHex(raw, 1), 'hex') as (Hex | Hex[])[]
  expect(items).toHaveLength(17)
  const fields = items.slice(0, 15) as Hex[]
  const [kind, token] = items[4] as Hex[]
  const metadata: TxSeismicMetadata = {
    sender: signer.address,
    legacyFields: {
      chainId: Number(num(fields[0])),
      nonce: Number(num(fields[1])),
      to: fields[5],
      value: num(fields[6]),
    },
    seismicElements: {
      encapsulatedKey: fields[7],
      encryptionNonce: fields[8],
      messageVersion: Number(num(fields[9])),
      recentBlockHash: fields[10],
      expiresAtBlock: num(fields[11]),
      signedRead: fields[12] === '0x01',
    },
  }
  return {
    fields,
    gasPayment: { kind, token },
    publicKey: items[15] as Hex,
    signature: items[16] as Hex,
    metadata,
  }
}

for (const name of ['shieldedWrite', 'signedRead'] as const) {
  const vector = vectors[name]
  describe(`PQ known-answer vector: ${name}`, () => {
    const { fields, gasPayment, publicKey, signature, metadata } = decode(
      vector.raw
    )

    test('envelope: type ‖ rlp([15 fields, public_key, signature])', () => {
      expect(hexToBytes(publicKey)).toHaveLength(TX_PUBLIC_KEY_LENGTH)
      expect(hexToBytes(signature)).toHaveLength(TX_SIGNATURE_LENGTH)
      expect(publicKey).toBe(signer.publicKey)
      expect(fields[7]).toBe(vector.encapsulatedKey)
      expect(fields[14]).toEqual([] as unknown as Hex)
      expect(keccak256(vector.raw)).toBe(vector.txHash)
    })

    test('signing hash, signature and sender', () => {
      const parsed = parsePqSignedTransaction(vector.raw)
      expect(keccak256(parsed.unsigned)).toBe(vector.signingHash)
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(vector.sender)
      expect(
        txSignatureScheme.verify(
          hexToBytes(signature),
          hexToBytes(vector.signingHash),
          hexToBytes(signer.publicKey)
        )
      ).toBe(true)
    })

    test('the serializer and account rebuild the same unsigned tx', async () => {
      expect(gasPayment).toEqual({ kind: '0x', token: '0x' })
      const tx = {
        type: 'seismic' as const,
        chainId: metadata.legacyFields.chainId,
        nonce: metadata.legacyFields.nonce,
        gasPrice: num(fields[2]),
        gas: num(fields[3]),
        to: fields[5],
        value: metadata.legacyFields.value,
        data: fields[13],
        ...metadata.seismicElements,
      }
      const unsigned = serializeSeismicTransaction(tx)
      expect(keccak256(unsigned)).toBe(vector.signingHash)
      // Signatures are randomized: re-sign, then verify rather than compare.
      const account = mnemonicToPqAccount(signer.mnemonic)
      const raw = await account.signTransaction(tx, {
        serializer: serializeSeismicTransaction,
      })
      const parsed = parsePqSignedTransaction(raw)
      expect(parsed.unsigned).toBe(unsigned)
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(vector.sender)
    })

    test('KEM: deterministic encapsulation and decapsulation', () => {
      const { cipherText, sharedSecret } = txKem.encapsulate(
        hexToBytes(tee.encapsulationKey),
        hexToBytes(vector.encapsulationRandomness)
      )
      expect(bytesToHex(cipherText)).toBe(vector.encapsulatedKey)
      expect(bytesToHex(sharedSecret)).toBe(vector.sharedSecret)
      const teeKeys = txKem.keygen(hexToBytes(tee.seed))
      expect(bytesToHex(teeKeys.publicKey)).toBe(tee.encapsulationKey)
      expect(bytesToHex(txKem.decapsulate(cipherText, teeKeys.secretKey))).toBe(
        vector.sharedSecret
      )
    })

    const secret = vector.sharedSecret.slice(2)
    const actions = encryptionActions(
      deriveAesKey(secret, AesKeyDomain.TxRequest),
      deriveAesKey(secret, AesKeyDomain.TxResponse),
      vector.encapsulatedKey
    )

    test('calldata: AAD and AES-GCM under the shared secret', async () => {
      const aad = encodeSeismicMetadataAsAAD(metadata)
      expect(bytesToHex(aad)).toBe(vector.aad)
      // The vectors use a short AEAD nonce, which `encrypt` (12-byte hex
      // nonces only) does not take; pass it as a number instead.
      const request = new AesGcmCrypto(actions.getEncryption())
      expect(await request.decrypt(fields[13], num(fields[8]), aad)).toBe(
        vector.plaintextCalldata
      )
      expect(
        await request.encrypt(vector.plaintextCalldata, num(fields[8]), aad)
      ).toBe(fields[13])
    })

    if (vector.encryptedResponse) {
      test('signed-read response decrypts', async () => {
        expect(await actions.decrypt(vector.encryptedResponse, metadata)).toBe(
          vector.responsePlaintext!
        )
      })
    }
  })
}

describe('PQ accounts', () => {
  test('HD derivation from the test mnemonic', () => {
    expect(pqHdPath(0)).toBe(signer.path)
    expect(mnemonicToPqAccount(signer.mnemonic).address).toBe(
      '0xdac2eeA5223bdBAF674052f58B48504D8b4fdC03'
    )
    expect(
      mnemonicToPqAccount(signer.mnemonic, { addressIndex: 1 }).address
    ).toBe('0xd40b701eA97474dbB318e80152abC9f3497E9F5F')
    const account = privateKeyToPqAccount(signer.seed)
    expect(account.address).toBe(signer.address)
    expect(account.publicKey).toBe(signer.publicKey)
  })

  test('messages are signed as public_key ‖ signature', async () => {
    const account = privateKeyToPqAccount(signer.seed)
    const { publicKey, signature } = splitPqSignature(
      await account.signMessage({ message: 'hello' })
    )
    expect(publicKey).toBe(signer.publicKey)
    expect(
      txSignatureScheme.verify(
        hexToBytes(signature),
        hexToBytes(hashMessage('hello')),
        hexToBytes(publicKey)
      )
    ).toBe(true)
  })

  test('only EIP-2930, EIP-1559 and Seismic txs are signed', async () => {
    const account = privateKeyToPqAccount(signer.seed)
    const base = {
      chainId: 31337,
      nonce: 0,
      gas: 105_176n,
      to: account.address,
    }
    for (const tx of [
      { ...base, type: 'eip1559' as const, maxFeePerGas: 1n },
      { ...base, type: 'eip2930' as const, gasPrice: 1n, accessList: [] },
    ]) {
      const parsed = parsePqSignedTransaction(await account.signTransaction(tx))
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(account.address)
    }
    await expect(
      account.signTransaction({ ...base, type: 'legacy', gasPrice: 1n })
    ).rejects.toThrow('cannot be post-quantum signed')
  })

  test('an external signer signs through the same account interface', async () => {
    const keys = txSignatureScheme.keygen(hexToBytes(signer.seed))
    const account = toPqAccount({
      publicKey: signer.publicKey,
      sign: async (digest) =>
        bytesToHex(txSignatureScheme.sign(hexToBytes(digest), keys.secretKey)),
    })
    expect(account.address).toBe(signer.address)
    const parsed = parsePqSignedTransaction(
      await account.signTransaction({
        type: 'eip1559',
        chainId: 31337,
        nonce: 0,
        gas: 105_176n,
        maxFeePerGas: 1n,
        to: account.address,
      })
    )
    expect(parsed.valid).toBe(true)
    expect(parsed.from).toBe(signer.address)
  })

  test('the signature gas surcharge is 16 per byte of key and signature', () => {
    expect(TX_SIGNATURE_GAS).toBe(84_176n)
  })

  test('getEncryption encapsulates to the TEE key', () => {
    const { aesKey, responseAesKey, encapsulatedKey } = getEncryption(
      tee.encapsulationKey
    )
    const teeKeys = txKem.keygen(hexToBytes(tee.seed))
    const secret = bytesToHex(
      txKem.decapsulate(hexToBytes(encapsulatedKey), teeKeys.secretKey)
    ).slice(2)
    expect(aesKey).toBe(deriveAesKey(secret, AesKeyDomain.TxRequest))
    expect(responseAesKey).toBe(deriveAesKey(secret, AesKeyDomain.TxResponse))
  })
})

for (const messageVersion of [2, 3]) {
  test(`raw and typed PQ signing agree for message version ${messageVersion}`, async () => {
    const { fields, metadata } = decode(vectors.shieldedWrite.raw)
    const account = privateKeyToPqAccount(signer.seed)
    const client = createWalletClient({
      account,
      transport: custom({
        request: async () => {
          throw new Error('unexpected RPC')
        },
      }),
    })
    const tx = {
      type: 'seismic' as const,
      ...metadata.legacyFields,
      ...metadata.seismicElements,
      messageVersion,
      gasPrice: num(fields[2]),
      gas: num(fields[3]),
      data: fields[13],
    }
    const unsigned = serializeSeismicTransaction(tx)
    const { signature } = await signSeismicTxTypedData(client, tx)
    const raw = appendPqSignature(
      unsigned,
      signature.publicKey,
      signature.signature
    )
    expect(parsePqSignedTransaction(raw).from).toBe(account.address)
    const direct = await account.signTransaction(tx, {
      serializer: serializeSeismicTransaction,
    })
    expect(parsePqSignedTransaction(direct).from).toBe(account.address)
    const items = fromRlp(sliceHex(raw, 1), 'hex') as Hex[]
    items[13] = '0x'
    const invalid = parsePqSignedTransaction(concatHex(['0x4a', toRlp(items)]))
    expect(invalid.valid).toBe(false)
    expect(invalid.from).toBeUndefined()
  })
}

// This digest is pinned independently in reth's test_typed_data_tx_hash.
test('direct Seismic signing matches the Rust EIP-712 digest', async () => {
  const account = toPqAccount({
    publicKey: signer.publicKey,
    sign: (digest) => {
      expect(digest).toBe(
        '0x0e4469e8c75fb46ab2db4fde955588b581de54e4153f04b34d7b7b1c749a4ff8'
      )
      return bytesToHex(new Uint8Array(TX_SIGNATURE_LENGTH))
    },
  })
  await account.signTransaction(
    {
      type: 'seismic',
      chainId: 5124,
      nonce: 48,
      gasPrice: 360000n,
      gas: 169477n,
      to: '0x3aB946eEC2553114040dE82D2e18798a51cf1e14',
      value: 1000000000000000n,
      data: '0x4e69e56c3bb999b8c98772ebb32aebcbd43b33e9e65a46333dfe6636f37f3009e93bad334235aec73bd54d11410e64eb2cab4da8',
      encapsulatedKey: bytesToHex(new Uint8Array(txKem.lengths.cipherText!)),
      encryptionNonce: '0x7da3a99bf0f90d56551d99ea',
      messageVersion: 2,
      recentBlockHash:
        '0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
      expiresAtBlock: 1000000n,
      signedRead: false,
    },
    { serializer: serializeSeismicTransaction }
  )
})

describe('PQ edge cases', () => {
  test('leading-zero encryptionNonce matches across AAD, RLP, and EIP-712', async () => {
    const { fields, metadata } = decode(vectors.shieldedWrite.raw)
    const account = privateKeyToPqAccount(signer.seed)
    const client = createWalletClient({
      account,
      transport: custom({
        request: async () => {
          throw new Error('unexpected RPC')
        },
      }),
    })

    for (const encryptionNonce of [
      '0x000102030405060708090a0b' as Hex,
      '0x000000000000000000000000' as Hex,
    ]) {
      const tx = {
        type: 'seismic' as const,
        ...metadata.legacyFields,
        ...metadata.seismicElements,
        encryptionNonce,
        messageVersion: 2,
        gasPrice: num(fields[2]),
        gas: num(fields[3]),
        data: fields[13],
      }
      const unsigned = serializeSeismicTransaction(tx)
      const { signature } = await signSeismicTxTypedData(client, tx)
      const raw = appendPqSignature(
        unsigned,
        signature.publicKey,
        signature.signature
      )
      const parsed = parsePqSignedTransaction(raw)
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(account.address)

      const meta: TxSeismicMetadata = {
        ...metadata,
        seismicElements: {
          ...metadata.seismicElements,
          encryptionNonce,
        },
      }
      const aad = encodeSeismicMetadataAsAAD(meta)
      const aes = new AesGcmCrypto(
        deriveAesKey(vectors.shieldedWrite.sharedSecret.slice(2), AesKeyDomain.TxRequest)
      )
      const ct = await aes.encrypt('0x1234', encryptionNonce, aad)
      expect(await aes.decrypt(ct, encryptionNonce, aad)).toBe('0x1234')
    }
  })

  test('CREATE transaction (to: null) serializes and verifies under raw and EIP-712 signing', async () => {
    const { fields, metadata } = decode(vectors.shieldedWrite.raw)
    const account = privateKeyToPqAccount(signer.seed)
    const client = createWalletClient({
      account,
      transport: custom({
        request: async () => {
          throw new Error('unexpected RPC')
        },
      }),
    })

    for (const messageVersion of [0, 2]) {
      const tx = {
        type: 'seismic' as const,
        chainId: metadata.legacyFields.chainId,
        nonce: metadata.legacyFields.nonce,
        gasPrice: num(fields[2]),
        gas: num(fields[3]),
        to: null,
        value: 0n,
        data: fields[13],
        ...metadata.seismicElements,
        messageVersion,
      }
      const unsigned = serializeSeismicTransaction(tx)
      const raw =
        messageVersion >= 2
          ? (() => {
              throw new Error('handled below')
            })
          : await account.signTransaction(tx, {
              serializer: serializeSeismicTransaction,
            })
      if (messageVersion >= 2) {
        const { signature } = await signSeismicTxTypedData(client, tx)
        const signed = appendPqSignature(
          unsigned,
          signature.publicKey,
          signature.signature
        )
        const parsed = parsePqSignedTransaction(signed)
        expect(parsed.valid).toBe(true)
        expect(parsed.from).toBe(account.address)
      } else {
        const parsed = parsePqSignedTransaction(raw as Hex)
        expect(parsed.valid).toBe(true)
        expect(parsed.from).toBe(account.address)
      }
    }
  })

  test('shieldedWriteGas handles empty calldata and zero-heavy plaintext', () => {
    // Empty plaintext encrypts to empty ciphertext: estimate passes through unchanged.
    expect(shieldedWriteGas(105_176n, '0x', '0x', false)).toBe(105_176n)
    // 100 zero plaintext bytes -> 116 nonzero ciphertext bytes: Prague floor dominates.
    const plain = `0x${'00'.repeat(100)}` as Hex
    const ct = `0x${'ff'.repeat(116)}` as Hex
    const plainFloorEstimate = 21_000n + 10n * 100n + TX_SIGNATURE_GAS
    const expectedWireFloor = 21_000n + 10n * (116n * 4n) + TX_SIGNATURE_GAS
    expect(shieldedWriteGas(plainFloorEstimate, plain, ct, false)).toBe(
      expectedWireFloor
    )
  })
})
