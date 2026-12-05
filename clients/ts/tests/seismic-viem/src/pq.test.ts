import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { Account, Address, Hex } from 'viem'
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
  numberToHex,
  parseTransaction,
  recoverAddress,
  serializeTransaction,
  sha256,
  sliceHex,
  toHex,
  toRlp,
} from 'viem'
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'

import {
  isPqAccount,
  mnemonicToPqAccount,
  pqHdPath,
  privateKeyToPqAccount,
  splitPqSignature,
  toPqAccount,
} from '@sviem/accounts/pqAccount.ts'
import {
  encryptionActions,
  isEncryptionAvailable,
} from '@sviem/actions/encryption.ts'
import { sanvil } from '@sviem/chain.ts'
import { createShieldedWalletClient, getEncryption } from '@sviem/client.ts'
import {
  encodeSeismicMetadataAsAAD,
  encodeSeismicResponseAAD,
} from '@sviem/crypto/aead.ts'
import {
  AesGcmCrypto,
  AesKeyDomain,
  RESPONSE_FORMAT_VERSION,
  deriveAesKey,
} from '@sviem/crypto/aes.ts'
import {
  ML_DSA_65_SCHEME_ID,
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  txKem,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'
import { EncryptionUnavailableError } from '@sviem/error/encryption.ts'
import {
  ML_DSA_65_SIGNATURE_GAS,
  TX_SIGNATURE_GAS,
  gasLimitFromTwinEstimate,
  seismicPoolGasMinimum,
} from '@sviem/tx/gas.ts'
import type { TxSeismicMetadata } from '@sviem/tx/metadata.ts'
import {
  appendPqSignature,
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
} from '@sviem/tx/pqCodec.ts'
import { serializeSeismicTransaction } from '@sviem/tx/seismicTx.ts'
import { signSeismicTxTypedData } from '@sviem/tx/signSeismicTypedData.ts'

// Known-answer cross-implementation vectors (Rust <-> TypeScript).
type SeismicVector = {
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

type StandardVector = {
  raw: Hex
  signingHash: Hex
  txHash: Hex
  sender: Address
}

const vectors = JSON.parse(
  readFileSync(new URL('../fixtures/pq-vectors.json', import.meta.url), 'utf8')
) as {
  shieldedWrite: SeismicVector
  signedRead: SeismicVector
  pqEip1559: StandardVector
  ecdsaShieldedWrite: SeismicVector
  ecdsaEip1559: StandardVector
  signer: {
    mnemonic: string
    path: string
    seed: Hex
    publicKey: Hex
    address: Address
  }
  ecdsaSigner: {
    privateKey: Hex
    address: Address
  }
  tee: { seed: Hex; encapsulationKey: Hex }
}
const { signer, ecdsaSigner, tee } = vectors

const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const ANVIL_ECDSA_MNEMONIC =
  'test test test test test test test test test test test junk'

const num = (field: Hex): bigint => (field === '0x' ? 0n : hexToBigInt(field))

/** Decodes a PQ 0x4a vector's envelope into its 15 tx fields and `[0x01, pk, sig]`. */
const decodePq4a = (raw: Hex) => {
  expect(sliceHex(raw, 0, 1)).toBe('0x4a')
  const items = fromRlp(sliceHex(raw, 1), 'hex') as (Hex | Hex[])[]
  expect(items).toHaveLength(16)
  const fields = items.slice(0, 15) as Hex[]
  const [kind, token] = items[4] as Hex[]
  const sigTuple = items[15] as Hex[]
  expect(Array.isArray(sigTuple)).toBe(true)
  expect(sigTuple).toHaveLength(3)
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
    schemeId: sigTuple[0],
    publicKey: sigTuple[1],
    signature: sigTuple[2],
    metadata,
  }
}

for (const name of ['shieldedWrite', 'signedRead'] as const) {
  const vector = vectors[name]
  describe(`PQ known-answer vector: ${name}`, () => {
    const { fields, gasPayment, schemeId, publicKey, signature, metadata } =
      decodePq4a(vector.raw)

    test('envelope: type ‖ rlp([15 fields, [0x01, public_key, signature]])', () => {
      expect(schemeId).toBe(ML_DSA_65_SCHEME_ID)
      expect(hexToBytes(publicKey)).toHaveLength(TX_PUBLIC_KEY_LENGTH)
      expect(hexToBytes(signature)).toHaveLength(TX_SIGNATURE_LENGTH)
      expect(publicKey).toBe(signer.publicKey)
      expect(fields[7]).toBe(vector.encapsulatedKey)
      expect(fields[14]).toEqual([] as unknown as Hex)
      expect(keccak256(vector.raw)).toBe(vector.txHash)
    })

    test('signing hash, signature and sender via both PQ and dual parsers', () => {
      const parsed = parsePqSignedTransaction(vector.raw)
      expect(parsed.signatureScheme).toBe('ml-dsa-65')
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
      expect(parseSeismicSignedTransaction(vector.raw)).toEqual(parsed)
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

const typedWrites: (StandardVector & {
  name: string
  plaintextCalldata: Hex
})[] = JSON.parse(
  readFileSync(
    new URL('../fixtures/pq-typed-writes.json', import.meta.url),
    'utf8'
  )
)

for (const vector of typedWrites) {
  test(`Rust/TS encrypted EIP-712 write: ${vector.name}`, async () => {
    const parsed = parseSeismicSignedTransaction(vector.raw)
    expect(parsed.valid).toBe(true)
    expect(parsed.from).toBe(vector.sender)
    expect(keccak256(vector.raw)).toBe(vector.txHash)
    const fields = fromRlp(sliceHex(parsed.unsigned, 1), 'hex') as Hex[]
    expect(num(fields[9])).toBe(2n)
    if (parsed.signatureScheme === 'ml-dsa-65') {
      expect(fields[5]).toBe('0x') // CREATE
      expect(fields[4] as unknown as Hex[]).toEqual([
        '0x02',
        '0x0000000000000000000000000000000000000021',
      ])
      expect(
        txSignatureScheme.verify(
          hexToBytes(parsed.signature),
          hexToBytes(vector.signingHash),
          hexToBytes(parsed.publicKey)
        )
      ).toBe(true)
    } else {
      expect(fields[14]).toHaveLength(1)
      expect(
        await recoverAddress({
          hash: vector.signingHash,
          signature: {
            r: toHex(num(parsed.r), { size: 32 }),
            s: toHex(num(parsed.s), { size: 32 }),
            yParity: parsed.yParity,
          },
        })
      ).toBe(vector.sender)
    }
    const shared = txKem.decapsulate(
      hexToBytes(fields[7]),
      txKem.keygen(hexToBytes(tee.seed)).secretKey
    )
    const aad = encodeSeismicMetadataAsAAD({
      sender: vector.sender,
      legacyFields: {
        chainId: Number(num(fields[0])),
        nonce: Number(num(fields[1])),
        to: fields[5] === '0x' ? null : fields[5],
        value: num(fields[6]),
      },
      seismicElements: {
        encapsulatedKey: fields[7],
        encryptionNonce: fields[8],
        messageVersion: 2,
        recentBlockHash: fields[10],
        expiresAtBlock: num(fields[11]),
        signedRead: false,
      },
    })
    const aes = new AesGcmCrypto(
      deriveAesKey(bytesToHex(shared).slice(2), AesKeyDomain.TxRequest)
    )
    expect(await aes.decrypt(fields[13], num(fields[8]), aad)).toBe(
      vector.plaintextCalldata
    )
  })
}

describe('Cross-implementation wire vectors: PQ 0x02, ECDSA 0x02, ECDSA 0x4a', () => {
  test('pqEip1559 verifies under PQ and dual parsers with [0x01, pk, sig]', () => {
    const v = vectors.pqEip1559
    expect(sliceHex(v.raw, 0, 1)).toBe('0x02')
    expect(keccak256(v.raw)).toBe(v.txHash)
    const parsed = parsePqSignedTransaction(v.raw)
    expect(parsed.signatureScheme).toBe('ml-dsa-65')
    expect(keccak256(parsed.unsigned)).toBe(v.signingHash)
    expect(parsed.valid).toBe(true)
    expect(parsed.from).toBe(v.sender)
    expect(parseSeismicSignedTransaction(v.raw)).toEqual(parsed)
  })

  test('ecdsaEip1559 verifies under dual parser with standard (yParity, r, s)', () => {
    const v = vectors.ecdsaEip1559
    expect(sliceHex(v.raw, 0, 1)).toBe('0x02')
    expect(keccak256(v.raw)).toBe(v.txHash)
    const parsed = parseSeismicSignedTransaction(v.raw)
    expect(parsed.signatureScheme).toBe('ecdsa')
    expect(keccak256(parsed.unsigned)).toBe(v.signingHash)
    expect(parsed.valid).toBe(true)
    expect(parsed.from).toBe(ecdsaSigner.address)
  })

  test('ecdsaShieldedWrite verifies ML-KEM-768 encryption + ECDSA (yParity, r, s)', async () => {
    const v = vectors.ecdsaShieldedWrite
    expect(sliceHex(v.raw, 0, 1)).toBe('0x4a')
    expect(keccak256(v.raw)).toBe(v.txHash)
    const items = fromRlp(sliceHex(v.raw, 1), 'hex') as Hex[]
    // 15 unsigned fields + yParity, r, s = 18 items
    expect(items).toHaveLength(18)
    expect(items[7]).toBe(v.encapsulatedKey)

    const parsed = parseSeismicSignedTransaction(v.raw)
    expect(parsed.signatureScheme).toBe('ecdsa')
    expect(keccak256(parsed.unsigned)).toBe(v.signingHash)
    expect(parsed.valid).toBe(true)
    expect(parsed.from).toBe(ecdsaSigner.address)

    // Verify TEE ML-KEM-768 decapsulation & AES-GCM decryption of calldata
    const teeKeys = txKem.keygen(hexToBytes(tee.seed))
    const decapped = bytesToHex(
      txKem.decapsulate(hexToBytes(v.encapsulatedKey), teeKeys.secretKey)
    )
    expect(decapped).toBe(v.sharedSecret)
    const aes = new AesGcmCrypto(
      deriveAesKey(decapped.slice(2), AesKeyDomain.TxRequest)
    )
    expect(
      await aes.decrypt(
        items[13],
        toHex(num(items[8]), { size: 12 }),
        hexToBytes(v.aad)
      )
    ).toBe(v.plaintextCalldata)
  })
})

describe('PQ accounts and isPqAccount', () => {
  test('isPqAccount distinguishes PQ accounts from ECDSA and non-accounts', () => {
    const pqPriv = privateKeyToPqAccount(signer.seed)
    const pqMnem = mnemonicToPqAccount(signer.mnemonic)
    const pqCustom = toPqAccount({
      publicKey: signer.publicKey,
      sign: () => bytesToHex(new Uint8Array(TX_SIGNATURE_LENGTH)),
    })
    const ecdsaPriv = privateKeyToAccount(ecdsaSigner.privateKey)
    const ecdsaMnem = mnemonicToAccount(ANVIL_ECDSA_MNEMONIC)

    expect(isPqAccount(pqPriv)).toBe(true)
    expect(isPqAccount(pqMnem)).toBe(true)
    expect(isPqAccount(pqCustom)).toBe(true)
    expect(pqPriv.signatureScheme).toBe('ml-dsa-65')

    expect(isPqAccount(ecdsaPriv)).toBe(false)
    expect(isPqAccount(ecdsaMnem)).toBe(false)
    expect(isPqAccount({ type: 'json-rpc', address: ecdsaPriv.address })).toBe(
      false
    )
    expect(isPqAccount(ecdsaPriv.address)).toBe(false)
    expect(isPqAccount(null)).toBe(false)
    expect(isPqAccount(undefined)).toBe(false)
  })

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

  test('only EIP-2930, EIP-1559 and Seismic txs are PQ signed; Legacy/4844/7702 rejected', async () => {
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
      const signed = await account.signTransaction(tx)
      const rlpItems = fromRlp(sliceHex(signed, 1), 'hex') as (Hex | Hex[])[]
      const last = rlpItems[rlpItems.length - 1]
      expect(Array.isArray(last)).toBe(true)
      expect((last as Hex[])[0]).toBe(ML_DSA_65_SCHEME_ID)

      const parsed = parsePqSignedTransaction(signed)
      expect(parsed.signatureScheme).toBe('ml-dsa-65')
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(account.address)
      expect(parseSeismicSignedTransaction(signed)).toEqual(parsed)
    }
    await expect(
      account.signTransaction({ ...base, type: 'legacy', gasPrice: 1n })
    ).rejects.toThrow('cannot be post-quantum signed')
    await expect(
      account.signTransaction({
        ...base,
        type: 'eip4844',
        maxFeePerGas: 1n,
        maxFeePerBlobGas: 1n,
        blobVersionedHashes: [
          '0x0100000000000000000000000000000000000000000000000000000000000001',
        ],
      })
    ).rejects.toThrow('cannot be post-quantum signed')
    await expect(
      account.signTransaction({
        ...base,
        type: 'eip7702',
        maxFeePerGas: 1n,
        authorizationList: [],
      })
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
    expect(ML_DSA_65_SIGNATURE_GAS).toBe(84_176n)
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

  test('getEncryption names a node that does not serve an ML-KEM-768 key', () => {
    // A pre-PQ node returns a 33-byte compressed secp256k1 key.
    const secp256k1Key = `02${'11'.repeat(32)}`
    for (const key of [secp256k1Key, `0x${secp256k1Key}`]) {
      expect(() => getEncryption(key)).toThrow(
        'node is not ML-KEM-768 enabled (got 33-byte TEE key, expected 1184)'
      )
    }
  })
})

for (const messageVersion of [2, 3]) {
  test(`raw and typed PQ signing agree for message version ${messageVersion}`, async () => {
    const { fields, metadata } = decodePq4a(vectors.shieldedWrite.raw)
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
    expect(signature.signatureScheme).toBe('ml-dsa-65')
    const raw = appendPqSignature(
      unsigned,
      signature.pqPublicKey,
      signature.pqSignature
    )
    expect(parsePqSignedTransaction(raw).from).toBe(account.address)
    const direct = await account.signTransaction(tx, {
      serializer: serializeSeismicTransaction,
    })
    expect(parsePqSignedTransaction(direct).from).toBe(account.address)
    const items = fromRlp(sliceHex(raw, 1), 'hex') as (Hex | Hex[])[]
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

describe('Dual-scheme ECDSA compatibility (shielded KEM 0x4a + all standard tx types)', () => {
  const ecdsa = privateKeyToAccount(ecdsaSigner.privateKey)

  test('ECDSA signs Legacy, EIP-2930, EIP-1559, EIP-4844, EIP-7702 and parses via dual parser', async () => {
    const base = {
      chainId: 31337,
      nonce: 1,
      gas: 21_000n,
      to: ecdsa.address,
      value: 123n,
    }
    const auth = await ecdsa.experimental_signAuthorization({
      contractAddress: '0x0000000000000000000000000000000000000042',
      chainId: 31337,
      nonce: 2,
    })
    for (const tx of [
      { ...base, type: 'legacy' as const, gasPrice: 1n },
      { ...base, type: 'eip2930' as const, gasPrice: 1n, accessList: [] },
      {
        ...base,
        type: 'eip1559' as const,
        maxFeePerGas: 2n,
        maxPriorityFeePerGas: 1n,
      },
      {
        ...base,
        type: 'eip4844' as const,
        maxFeePerGas: 2n,
        maxPriorityFeePerGas: 1n,
        maxFeePerBlobGas: 1n,
        blobVersionedHashes: [
          '0x0100000000000000000000000000000000000000000000000000000000000001' as Hex,
        ],
      },
      {
        ...base,
        type: 'eip7702' as const,
        maxFeePerGas: 2n,
        maxPriorityFeePerGas: 1n,
        authorizationList: [auth],
      },
    ]) {
      const signed = await ecdsa.signTransaction(tx)
      const parsed = parseSeismicSignedTransaction(signed)
      expect(parsed.signatureScheme).toBe('ecdsa')
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(ecdsa.address)
    }
  })

  test('ECDSA Seismic 0x4a supports EIP-712 + non-empty authorizationList with ML-KEM-768', async () => {
    const { fields, metadata } = decodePq4a(vectors.shieldedWrite.raw)
    const auth = await ecdsa.experimental_signAuthorization({
      contractAddress: '0x0000000000000000000000000000000000000042',
      chainId: metadata.legacyFields.chainId,
      nonce: 0,
    })
    const client = createWalletClient({
      account: ecdsa,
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
      messageVersion: 2,
      gasPrice: num(fields[2]),
      gas: num(fields[3]),
      data: fields[13],
      authorizationList: [auth],
    }
    const { signature } = await signSeismicTxTypedData(client, tx)
    expect('signatureScheme' in signature).toBe(false)
    if ('signatureScheme' in signature) throw new Error('Expected ECDSA')
    const raw = serializeSeismicTransaction(tx, {
      r: signature.r,
      s: signature.s,
      yParity: Number(signature.yParity) as 0 | 1,
    })
    const parsed = parseSeismicSignedTransaction(raw)
    expect(parsed.signatureScheme).toBe('ecdsa')
    expect(parsed.valid).toBe(true)
    expect(parsed.from).toBe(ecdsa.address)
  })

  test('createShieldedWalletClient with ECDSA account uses ML-KEM-768 and signs signedCall via EIP-712 ECDSA', async () => {
    const calls: { method: string; params?: readonly unknown[] }[] = []
    const teeKeys = txKem.keygen(hexToBytes(tee.seed))
    const blockHash = `0x${'11'.repeat(32)}` as Hex
    const client = await createShieldedWalletClient({
      account: ecdsa,
      chain: sanvil,
      cacheTime: 0,
      transport: custom({
        request: async ({ method, params }) => {
          calls.push({ method, params })
          switch (method) {
            case 'seismic_getTeePublicKey':
              return tee.encapsulationKey
            case 'eth_chainId':
              return numberToHex(sanvil.id)
            case 'eth_getTransactionCount':
              return '0x0'
            case 'eth_gasPrice':
              return '0x1'
            case 'eth_getBlockByNumber':
              return {
                number: '0x1',
                hash: blockHash,
                gasLimit: '0x1000000',
                gasUsed: '0x0',
                transactions: [],
                timestamp: '0x1',
                baseFeePerGas: null,
              }
            case 'eth_call': {
              const req = params?.[0] as {
                data: { message: { encapsulatedKey: Hex } }
                signature: Record<string, unknown>
              }
              expect(hexToBytes(req.data.message.encapsulatedKey)).toHaveLength(
                txKem.lengths.cipherText!
              )
              expect(req.signature).toHaveProperty('r')
              expect(req.signature).toHaveProperty('s')
              expect(req.signature).toHaveProperty('yParity')
              expect(req.signature).not.toHaveProperty('signatureScheme')
              // Decapsulate on the TEE side to prove ML-KEM-768 matches client
              const decapped = bytesToHex(
                txKem.decapsulate(
                  hexToBytes(req.data.message.encapsulatedKey),
                  teeKeys.secretKey
                )
              ).slice(2)
              expect(deriveAesKey(decapped, AesKeyDomain.TxRequest)).toBe(
                client.getEncryption()
              )
              // Encrypt a signed-read response under TxResponse key
              const respAes = new AesGcmCrypto(
                deriveAesKey(decapped, AesKeyDomain.TxResponse)
              )
              const respIv = '0x00112233445566778899aabb' as Hex
              const respAad = encodeSeismicResponseAAD(
                {
                  sender: ecdsa.address,
                  legacyFields: {
                    chainId: sanvil.id,
                    nonce: 0,
                    to: '0x0000000000000000000000000000000000000042',
                    value: 0n,
                  },
                  seismicElements: {
                    encapsulatedKey: req.data.message.encapsulatedKey,
                    encryptionNonce: toHex(
                      BigInt(
                        (
                          req.data.message as unknown as {
                            encryptionNonce: Hex | bigint
                          }
                        ).encryptionNonce
                      ),
                      { size: 12 }
                    ),
                    messageVersion: 2,
                    recentBlockHash: blockHash,
                    expiresAtBlock: 101n,
                    signedRead: true,
                  },
                },
                RESPONSE_FORMAT_VERSION
              )
              const respCt = await respAes.encrypt(
                '0x000000000000000000000000000000000000000000000000000000000000002a',
                respIv,
                respAad
              )
              return concatHex([
                toHex(RESPONSE_FORMAT_VERSION, { size: 1 }),
                respIv,
                respCt,
              ])
            }
            default:
              throw new Error(`Unexpected RPC ${method}`)
          }
        },
      }),
    })

    const res = await client.signedCall({
      to: '0x0000000000000000000000000000000000000042',
      data: '0x12345678',
    })
    expect(res.data).toBe(
      '0x000000000000000000000000000000000000000000000000000000000000002a'
    )
    expect(calls.some(({ method }) => method === 'eth_call')).toBe(true)
  })
})

describe('PQ edge cases', () => {
  test('parsePqSignedTransaction rejects flat tail and unknown scheme IDs', async () => {
    const account = privateKeyToPqAccount(signer.seed)
    const signed = await account.signTransaction({
      type: 'eip1559',
      chainId: 31337,
      nonce: 0,
      gas: 105_176n,
      maxFeePerGas: 1n,
      to: account.address,
    })
    const parsed = parsePqSignedTransaction(signed)
    const unsignedFields = fromRlp(sliceHex(parsed.unsigned, 1), 'hex') as Hex[]

    // Old flat [..., pk, sig] encoding must be rejected.
    const flatRaw = concatHex([
      '0x02',
      toRlp([...unsignedFields, parsed.publicKey, parsed.signature]),
    ])
    expect(() => parsePqSignedTransaction(flatRaw)).toThrow(
      'Expected post-quantum signature list'
    )

    // Unknown scheme ID 0x02 must be rejected.
    const wrongSchemeRaw = concatHex([
      '0x02',
      toRlp([...unsignedFields, ['0x02', parsed.publicKey, parsed.signature]]),
    ])
    expect(() => parsePqSignedTransaction(wrongSchemeRaw)).toThrow(
      'Unsupported post-quantum signature scheme'
    )
    expect(() => parseSeismicSignedTransaction(wrongSchemeRaw)).toThrow(
      'Unsupported post-quantum signature scheme'
    )
  })

  test('appendPqSignature rejects a wrong unsigned field count', () => {
    const pk = signer.publicKey
    const sig = bytesToHex(new Uint8Array(TX_SIGNATURE_LENGTH))
    const unsigned = serializeTransaction({
      type: 'eip1559',
      chainId: 31337,
      nonce: 0,
      maxFeePerGas: 1n,
      gas: 105_176n,
      to: signer.address,
    })
    const signed = appendPqSignature(unsigned, pk, sig)
    // An already signed transaction must not receive a second signature list.
    expect(() => appendPqSignature(signed, pk, sig)).toThrow(
      'Invalid transaction field count'
    )
    const fields = fromRlp(sliceHex(unsigned, 1), 'hex') as Hex[]
    const truncated = concatHex(['0x02', toRlp(fields.slice(0, -1))])
    expect(() => appendPqSignature(truncated, pk, sig)).toThrow(
      'Invalid transaction field count'
    )
  })

  test('ECDSA blob network wrappers verify the signed payload independently of sidecar data', async () => {
    const commitment = `0xc0${'00'.repeat(47)}` as Hex
    const blob = `0x${'00'.repeat(131072)}` as Hex
    const tx = {
      type: 'eip4844' as const,
      chainId: 5124,
      nonce: 0,
      to: ecdsa.address,
      gas: 21000n,
      maxPriorityFeePerGas: 1n,
      maxFeePerGas: 2n,
      maxFeePerBlobGas: 1n,
      blobVersionedHashes: [`0x01${sha256(commitment).slice(4)}` as Hex],
    }
    const signed = await ecdsa.signTransaction(tx)
    const wrapped = await ecdsa.signTransaction({
      ...tx,
      sidecars: [{ blob, commitment, proof: commitment }],
    })
    const expected = parseSeismicSignedTransaction(signed)
    expect(expected.from).toBe(ecdsa.address)
    expect(parseSeismicSignedTransaction(wrapped)).toEqual(expected)
    const [payload, blobs, commitments, proofs] = fromRlp(
      sliceHex(wrapped, 1),
      'hex'
    ) as Hex[][]
    expect(keccak256(concatHex(['0x03', toRlp(payload)]))).toBe(
      keccak256(signed)
    )
    // The parser authenticates the transaction signature; KZG proofs are
    // verified separately by nodes when they ingest the sidecar.
    const changed = concatHex([
      '0x03',
      toRlp([payload, blobs, commitments, [`0x${'11'.repeat(48)}` as Hex]]),
    ])
    expect(parseSeismicSignedTransaction(changed)).toEqual(expected)
    expect(() =>
      parseSeismicSignedTransaction(
        concatHex(['0x03', toRlp([payload, [], commitments, proofs])])
      )
    ).toThrow('network wrapper')
  })

  test('rejects high-S (malleated) ECDSA signatures like the node does', async () => {
    const ecdsa = privateKeyToAccount(ecdsaSigner.privateKey)
    const base = {
      chainId: 31337,
      nonce: 1,
      gas: 21_000n,
      to: ecdsa.address,
      value: 123n,
    }
    const signedTxs = [
      await ecdsa.signTransaction({ ...base, type: 'legacy', gasPrice: 1n }),
      await ecdsa.signTransaction({
        ...base,
        type: 'eip1559',
        maxFeePerGas: 2n,
        maxPriorityFeePerGas: 1n,
      }),
      vectors.ecdsaEip1559.raw,
    ]
    for (const signed of signedTxs) {
      const typed = Number(sliceHex(signed, 0, 1)) < 0xc0
      const fields = fromRlp(
        typed ? sliceHex(signed, 1) : signed,
        'hex'
      ) as Hex[]
      const [parity, r, s] = fields.slice(-3)
      // (r, n - s) with the recovery bit flipped recovers the same signer.
      const highS = toHex(SECP256K1_N - BigInt(s))
      const v = num(parity)
      const flippedParity = typed
        ? v === 0n
          ? '0x01'
          : '0x'
        : toHex(v % 2n === 0n ? v - 1n : v + 1n)
      const body = toRlp([...fields.slice(0, -3), flippedParity, r, highS])
      const malleated = typed ? concatHex([sliceHex(signed, 0, 1), body]) : body
      expect(malleated).not.toBe(signed)

      expect(parseSeismicSignedTransaction(signed).from).toBe(ecdsa.address)
      const parsed = parseSeismicSignedTransaction(malleated)
      expect(parsed.signatureScheme).toBe('ecdsa')
      expect(parsed.valid).toBe(false)
      expect(parsed.from).toBeUndefined()
    }
  })

  test('rejects PQ list tail on Legacy, EIP-4844, and EIP-7702', () => {
    const fakeSigList = [
      ML_DSA_65_SCHEME_ID,
      signer.publicKey,
      bytesToHex(new Uint8Array(TX_SIGNATURE_LENGTH)),
    ]

    const legacyWithPq = toRlp([
      '0x',
      '0x01',
      '0x5208',
      signer.address,
      '0x',
      '0x',
      fakeSigList,
    ])
    expect(() => parseSeismicSignedTransaction(legacyWithPq)).toThrow(
      'Post-quantum signature not supported'
    )

    const eip4844Unsigned = serializeTransaction({
      type: 'eip4844',
      chainId: 31337,
      nonce: 0,
      maxFeePerGas: 1n,
      maxFeePerBlobGas: 1n,
      gas: 21_000n,
      to: signer.address,
      blobVersionedHashes: [
        '0x0100000000000000000000000000000000000000000000000000000000000001',
      ],
    })
    const eip4844Fields = fromRlp(sliceHex(eip4844Unsigned, 1), 'hex') as Hex[]
    const eip4844WithPq = concatHex([
      '0x03',
      toRlp([...eip4844Fields, fakeSigList]),
    ])
    expect(() => parseSeismicSignedTransaction(eip4844WithPq)).toThrow(
      'Post-quantum signature not supported'
    )

    const eip7702Unsigned = serializeTransaction({
      type: 'eip7702',
      chainId: 31337,
      nonce: 0,
      maxFeePerGas: 1n,
      gas: 21_000n,
      to: signer.address,
      authorizationList: [],
    })
    const eip7702Fields = fromRlp(sliceHex(eip7702Unsigned, 1), 'hex') as Hex[]
    const eip7702WithPq = concatHex([
      '0x04',
      toRlp([...eip7702Fields, fakeSigList]),
    ])
    expect(() => parseSeismicSignedTransaction(eip7702WithPq)).toThrow(
      'Post-quantum signature not supported'
    )
  })

  test('leading-zero encryptionNonce matches across AAD, RLP, and EIP-712', async () => {
    const { fields, metadata } = decodePq4a(vectors.shieldedWrite.raw)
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
        signature.pqPublicKey,
        signature.pqSignature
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
        deriveAesKey(
          vectors.shieldedWrite.sharedSecret.slice(2),
          AesKeyDomain.TxRequest
        )
      )
      const ct = await aes.encrypt('0x1234', encryptionNonce, aad)
      expect(await aes.decrypt(ct, encryptionNonce, aad)).toBe('0x1234')
    }
  })

  test('CREATE transaction (to: null) serializes and verifies under raw and EIP-712 signing', async () => {
    const { fields, metadata } = decodePq4a(vectors.shieldedWrite.raw)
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
      if (messageVersion >= 2) {
        const { signature } = await signSeismicTxTypedData(client, tx)
        const signed = appendPqSignature(
          unsigned,
          signature.pqPublicKey,
          signature.pqSignature
        )
        const parsed = parsePqSignedTransaction(signed)
        expect(parsed.valid).toBe(true)
        expect(parsed.from).toBe(account.address)
      } else {
        const raw = await account.signTransaction(tx, {
          serializer: serializeSeismicTransaction,
        })
        const parsed = parsePqSignedTransaction(raw)
        expect(parsed.valid).toBe(true)
        expect(parsed.from).toBe(account.address)
      }
    }
  })

  // Mirrors the seismic-alloy `gas_limit_from_twin_estimate` tests.
  describe('gasLimitFromTwinEstimate', () => {
    const LEN = 1_000
    const compositions: Hex[] = [
      `0x${'00'.repeat(LEN)}`,
      `0x${'ff'.repeat(LEN)}`,
      `0x${'00ff'.repeat(LEN / 2)}`,
    ]
    const shape = (
      data: Hex,
      create: boolean,
      signatureGas: bigint,
      authorizations = 0
    ) => ({ data, create, authorizations, signatureGas })
    // Independent of the implementation under test.
    const meter = ({
      data,
      create,
      authorizations,
      signatureGas,
    }: ReturnType<typeof shape>) => {
      const bytes = hexToBytes(data)
      const zeros = BigInt(bytes.filter((byte) => byte === 0).length)
      const tokens = zeros + 4n * (BigInt(bytes.length) - zeros)
      const base = create
        ? 53_000n + 2n * BigInt(Math.ceil(bytes.length / 32))
        : 21_000n
      const intrinsic =
        base + 4n * tokens + 25_000n * BigInt(authorizations) + signatureGas
      const floor = 21_000n + 10n * tokens + signatureGas
      return {
        intrinsic,
        floor,
        poolMinimum: intrinsic > floor ? intrinsic : floor,
      }
    }

    test('covers the actual transaction for any byte composition of twin and actual', () => {
      for (const signatureGas of [0n, TX_SIGNATURE_GAS]) {
        for (const create of [false, true]) {
          for (const authorizations of [0, 2]) {
            for (const twinData of compositions) {
              for (const actualData of compositions) {
                // Exercise changes in wire bytes and signature overhead.
                const twin = shape(
                  twinData,
                  create,
                  signatureGas,
                  authorizations
                )
                const actual = shape(
                  actualData,
                  create,
                  signatureGas,
                  authorizations
                )
                const twinGas = meter(twin)
                const actualGas = meter(actual)
                expect(
                  seismicPoolGasMinimum(
                    actualData,
                    create,
                    authorizations,
                    signatureGas
                  )
                ).toBe(actualGas.poolMinimum)

                // An estimate that is exactly what the twin's own bytes require.
                const limit = gasLimitFromTwinEstimate({
                  estimate: twinGas.poolMinimum,
                  twin,
                  actual,
                })
                expect(limit).toBeGreaterThanOrEqual(actualGas.poolMinimum)
                // The estimate is never lowered.
                expect(limit).toBeGreaterThanOrEqual(twinGas.poolMinimum)

                // An estimate that also pays for execution: the actual
                // transaction keeps that execution gas on top of its own
                // intrinsic gas.
                for (const execution of [1n, 30_000n, 5_000_000n]) {
                  const withExecution = gasLimitFromTwinEstimate({
                    estimate: twinGas.intrinsic + execution,
                    twin,
                    actual,
                  })
                  expect(withExecution).toBeGreaterThanOrEqual(
                    actualGas.intrinsic + execution
                  )
                  expect(withExecution).toBeGreaterThanOrEqual(
                    actualGas.poolMinimum
                  )
                }
              }
            }
          }
        }
      }

      // The two extremes, spelled out: a twin of zero bytes against an actual
      // with none (floor 21,000 + 10 * 4,000) ...
      const zeros = shape(compositions[0], false, 0n)
      const nonZeros = shape(compositions[1], false, 0n)
      expect(meter(zeros).poolMinimum).toBe(31_000n)
      expect(meter(nonZeros).poolMinimum).toBe(61_000n)
      expect(
        gasLimitFromTwinEstimate({
          estimate: 31_000n,
          twin: zeros,
          actual: nonZeros,
        })
      ).toBe(61_000n)
      // ... and the reverse, where the estimate already exceeds what the
      // actual bytes need and is kept.
      expect(
        gasLimitFromTwinEstimate({
          estimate: 61_000n,
          twin: nonZeros,
          actual: zeros,
        })
      ).toBe(61_000n)
    })

    test('does not double count wire gas when twin and actual cost the same', () => {
      // Same zero / nonzero counts, different bytes: what two ciphertexts of
      // one plaintext typically look like.
      const twinData = `0x${'0001020304050607'.repeat(125)}` as Hex
      const actualData = `0x${'0706050403020100'.repeat(125)}` as Hex
      for (const signatureGas of [0n, TX_SIGNATURE_GAS]) {
        const twin = shape(twinData, false, signatureGas)
        const actual = shape(actualData, false, signatureGas)
        expect(meter(twin)).toEqual(meter(actual))
        const estimate = meter(twin).poolMinimum + 250_000n
        expect(gasLimitFromTwinEstimate({ estimate, twin, actual })).toBe(
          estimate
        )
      }

      // Only the difference in intrinsic gas is added when the bytes do
      // differ: 10 bytes turning from zero to nonzero cost 10 * (16 - 4).
      expect(
        gasLimitFromTwinEstimate({
          estimate: 1_000_000n,
          twin: shape(`0x${'00'.repeat(100)}`, false, 0n),
          actual: shape(`0x${'ff'.repeat(10)}${'00'.repeat(90)}`, false, 0n),
        })
      ).toBe(1_000_120n)
      // Reconciling different lists still charges each additional tuple.
      expect(
        gasLimitFromTwinEstimate({
          estimate: 1_000_000n,
          twin: shape('0x', false, 0n),
          actual: shape('0x', false, 0n, 2),
        })
      ).toBe(1_050_000n)
    })

    test('ECDSA and ML-DSA-65 differ by exactly the signature gas in the pool-minimum branch', () => {
      const data = `0x${'ab'.repeat(200)}` as Hex
      const ecdsa = shape(data, false, 0n)
      const pq = shape(data, false, TX_SIGNATURE_GAS)
      const ecdsaLimit = gasLimitFromTwinEstimate({
        estimate: 0n,
        twin: ecdsa,
        actual: ecdsa,
      })
      const pqLimit = gasLimitFromTwinEstimate({
        estimate: 0n,
        twin: pq,
        actual: pq,
      })
      // Floor-bound: 21,000 + 10 * 800.
      expect(ecdsaLimit).toBe(29_000n)
      expect(ecdsaLimit).toBe(seismicPoolGasMinimum(data, false, 0, 0n))
      expect(pqLimit).toBe(
        seismicPoolGasMinimum(data, false, 0, TX_SIGNATURE_GAS)
      )
      expect(pqLimit - ecdsaLimit).toBe(TX_SIGNATURE_GAS)
    })

    test('a twin signed with another scheme than the transaction is reconciled', () => {
      // ECDSA-signed twin, ML-DSA-65-signed transaction: the estimate lacks
      // the signature gas the transaction pays before execution.
      const data = `0x${'ab'.repeat(20)}` as Hex
      expect(
        gasLimitFromTwinEstimate({
          estimate: 500_000n,
          twin: shape(data, false, 0n),
          actual: shape(data, false, TX_SIGNATURE_GAS),
        })
      ).toBe(500_000n + TX_SIGNATURE_GAS)
    })
  })
})

const SECP256K1_TEE_KEY = `02${'11'.repeat(32)}`
const NOT_ENABLED =
  'node is not ML-KEM-768 enabled (got 33-byte TEE key, expected 1184)'
const TO = '0x0000000000000000000000000000000000000042' as const
const TX_HASH = `0x${'ab'.repeat(32)}` as Hex
const ecdsa = privateKeyToAccount(ecdsaSigner.privateKey)

const mockNode = (teeKey: string | Error, account: Account = ecdsa) => {
  const calls: { method: string; params?: readonly unknown[] }[] = []
  const transport = custom(
    {
      request: async ({ method, params }) => {
        calls.push({ method, params })
        switch (method) {
          case 'seismic_getTeePublicKey':
            if (teeKey instanceof Error) throw teeKey
            return teeKey
          case 'eth_chainId':
            return numberToHex(sanvil.id)
          case 'eth_getTransactionCount':
            return '0x0'
          case 'eth_gasPrice':
            return '0x1'
          case 'eth_getBlockByNumber':
            return {
              number: '0x1',
              hash: `0x${'11'.repeat(32)}`,
              gasLimit: '0x1000000',
              gasUsed: '0x0',
              transactions: [],
              timestamp: '0x1',
              baseFeePerGas: null,
            }
          case 'eth_estimateGas':
            return '0x5208'
          case 'eth_call':
            return '0x2a'
          case 'eth_sendRawTransaction':
            return TX_HASH
          default:
            throw new Error(`Unexpected RPC ${method}`)
        }
      },
    },
    { retryCount: 0 }
  )
  const create = () =>
    createShieldedWalletClient({
      account,
      chain: sanvil,
      cacheTime: 0,
      transport,
    })
  return { calls, create }
}

// A pre-PQ node serves a 33-byte compressed secp256k1 TEE key. The client can
// then not encrypt (and never falls back to ECDH), but nothing else is lost.
describe('client of a node without an ML-KEM-768 key', () => {
  test('the client is created and reports encryption as unavailable', async () => {
    const { calls, create } = mockNode(SECP256K1_TEE_KEY)
    const client = await create()
    expect(isEncryptionAvailable(client)).toBe(false)
    expect(calls.map(({ method }) => method)).toEqual([
      'seismic_getTeePublicKey',
    ])
  })

  test('transparent sends and reads work, with nothing encrypted', async () => {
    const { calls, create } = mockNode(SECP256K1_TEE_KEY)
    const client = await create()

    expect(
      await client.sendTransaction({ to: TO, value: 1n, data: '0x1234' })
    ).toBe(TX_HASH)
    const sent = calls.filter(
      ({ method }) => method === 'eth_sendRawTransaction'
    )
    expect(sent).toHaveLength(1)
    const parsed = parseSeismicSignedTransaction(sent[0].params![0] as Hex)
    expect(parsed.signatureScheme).toBe('ecdsa')
    expect(parsed.valid).toBe(true)
    expect(parsed.from).toBe(ecdsa.address)
    // A standard transaction, not a Seismic (0x4a) one.
    expect(sliceHex(sent[0].params![0] as Hex, 0, 1)).not.toBe('0x4a')
    // Gas came from an ordinary unsigned estimate carrying the plaintext.
    const estimates = calls.filter(({ method }) => method === 'eth_estimateGas')
    expect(estimates).toHaveLength(1)
    expect(estimates[0].params![0]).toMatchObject({
      from: ecdsa.address,
      to: TO,
      data: '0x1234',
    })

    expect(await client.call({ to: TO, data: '0x12345678' })).toEqual({
      data: '0x2a',
    })
    expect(JSON.stringify(calls)).not.toContain('encapsulatedKey')
  })

  test('everything that needs encryption throws the clear error when used', async () => {
    const { calls, create } = mockNode(SECP256K1_TEE_KEY)
    const client = await create()
    const metadata = decodePq4a(vectors.shieldedWrite.raw).metadata

    for (const use of [
      () => client.getEncryption(),
      () => client.getResponseEncryption(),
      () => client.getEncapsulatedKey(),
    ]) {
      expect(use).toThrow(EncryptionUnavailableError)
      expect(use).toThrow(NOT_ENABLED)
    }
    for (const use of [
      () => client.encrypt('0x1234', metadata),
      () => client.decrypt('0x1234', metadata),
      () => client.sendShieldedTransaction({ to: TO, data: '0x1234' }),
      () => client.sendShieldedTransaction({ to: TO, data: '0x1234', gas: 1n }),
      () => client.signedCall({ to: TO, data: '0x1234' }),
    ]) {
      const error = await use().catch((err: unknown) => err)
      expect(error).toBeInstanceOf(EncryptionUnavailableError)
      expect((error as Error).message).toBe(NOT_ENABLED)
    }
    // Nothing was sent, simulated or estimated on the way to the error.
    const methods = calls.map(({ method }) => method)
    for (const method of [
      'eth_sendRawTransaction',
      'eth_call',
      'eth_estimateGas',
    ]) {
      expect(methods).not.toContain(method)
    }
    expect(JSON.stringify(calls)).not.toContain('encapsulatedKey')
  })

  test('a failure to fetch the TEE key still fails client creation', async () => {
    const { create } = mockNode(new Error('connection refused'))
    await expect(create()).rejects.toThrow('connection refused')
  })

  test('with an ML-KEM-768 key the client encrypts as before', async () => {
    const { calls, create } = mockNode(tee.encapsulationKey)
    const client = await create()
    expect(isEncryptionAvailable(client)).toBe(true)
    expect(hexToBytes(client.getEncapsulatedKey())).toHaveLength(
      txKem.lengths.cipherText!
    )
    // A transparent send still estimates through a signed Seismic request.
    expect(await client.sendTransaction({ to: TO, data: '0x1234' })).toBe(
      TX_HASH
    )
    const estimates = calls.filter(({ method }) => method === 'eth_estimateGas')
    expect(estimates).toHaveLength(1)
    expect(estimates[0].params![0]).toMatchObject({
      data: { message: { encapsulatedKey: client.getEncapsulatedKey() } },
    })
  })
})

// The wallet client's own transparent writes must reach the node through its
// `sendTransaction` override, which estimates gas with the signer known. An
// unsigned estimate (what viem's actions do by themselves) leaves out the
// signature gas of an ML-DSA-65 account, and the pool rejects the transaction.
test('shielded writes preserve ECDSA authorizations and sign the twin with the selected account', async () => {
  const { create, calls } = mockNode(
    tee.encapsulationKey,
    privateKeyToPqAccount(signer.seed)
  )
  const client = await create()
  const auth = await ecdsa.experimental_signAuthorization({
    chainId: sanvil.id,
    contractAddress: TO,
    nonce: 1,
  })
  await client.sendShieldedTransaction({
    account: ecdsa,
    to: TO,
    data: '0x1234',
    maxFeePerGas: 2n,
    maxPriorityFeePerGas: 1n,
    authorizationList: [auth],
  })
  const twin = calls.find(({ method }) => method === 'eth_estimateGas')
    ?.params?.[0] as Hex
  const estimate = parseSeismicSignedTransaction(twin)
  expect(estimate.from).toBe(ecdsa.address)
  const twinFields = fromRlp(sliceHex(estimate.unsigned, 1), 'hex') as Hex[]
  expect(twinFields[12]).toBe('0x01')
  expect(twinFields[14]).toHaveLength(1)
  const raw = calls.find(({ method }) => method === 'eth_sendRawTransaction')
    ?.params?.[0] as Hex
  const parsed = parseSeismicSignedTransaction(raw)
  expect(parsed.from).toBe(ecdsa.address)
  const fields = fromRlp(sliceHex(parsed.unsigned, 1), 'hex') as Hex[]
  expect(fields[14]).toHaveLength(1)
  expect(num(fields[9])).toBe(2n)
})

describe('wallet-client transparent writes are estimated with their signer', () => {
  const abi = [
    {
      type: 'function',
      name: 'setNumber',
      stateMutability: 'nonpayable',
      inputs: [{ name: 'newNumber', type: 'uint256' }],
      outputs: [],
    },
  ] as const
  const pq = privateKeyToPqAccount(signer.seed)
  // The mocked chain has no base fee: name the fees to get an EIP-1559
  // transaction, as on a Seismic chain.
  const fees = { maxFeePerGas: 2n, maxPriorityFeePerGas: 1n }
  type Client = Awaited<ReturnType<ReturnType<typeof mockNode>['create']>>

  const writes = {
    deployContract: {
      create: true,
      send: (client: Client) =>
        client.deployContract({
          abi,
          bytecode: '0x600a600c600039600a6000f3',
          ...fees,
        }),
    },
    writeContract: {
      create: false,
      send: (client: Client) =>
        client.writeContract({
          address: TO,
          abi,
          functionName: 'setNumber',
          args: [7n],
          ...fees,
        }),
    },
    twriteContract: {
      create: false,
      send: (client: Client) =>
        client.twriteContract({
          address: TO,
          abi,
          functionName: 'setNumber',
          args: [7n],
          ...fees,
        }),
    },
  }

  for (const [action, { create, send }] of Object.entries(writes)) {
    test(`${action} from an ML-DSA-65 account`, async () => {
      const { calls, create: createClient } = mockNode(tee.encapsulationKey, pq)
      const client = await createClient()
      expect(await send(client)).toBe(TX_HASH)

      // One estimate, of a signed Seismic twin: never an unsigned request.
      const estimates = calls.filter(
        ({ method }) => method === 'eth_estimateGas'
      )
      expect(estimates).toHaveLength(1)
      expect(estimates[0].params![0]).toMatchObject({
        data: {
          primaryType: 'TxSeismic',
          message: {
            encapsulatedKey: client.getEncapsulatedKey(),
            signedRead: true,
          },
        },
        signature: { signatureScheme: 'ml-dsa-65', pqPublicKey: pq.publicKey },
      })

      // The transaction is a standard one whose gas limit pays for the
      // ML-DSA-65 key and signature. The mocked estimate (21,000) does not.
      const sent = calls.filter(
        ({ method }) => method === 'eth_sendRawTransaction'
      )
      expect(sent).toHaveLength(1)
      const parsed = parsePqSignedTransaction(sent[0].params![0] as Hex)
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(pq.address)
      const tx = parseTransaction(parsed.unsigned)
      expect(tx.type).toBe('eip1559')
      expect(tx.to ?? null).toBe(create ? null : TO)
      expect(tx.gas).toBe(
        seismicPoolGasMinimum(tx.data ?? '0x', create, 0, TX_SIGNATURE_GAS)
      )
    })
  }

  test('an ECDSA account takes the same path, without signature gas', async () => {
    const { calls, create: createClient } = mockNode(tee.encapsulationKey)
    const client = await createClient()
    for (const { send } of Object.values(writes)) await send(client)
    const estimates = calls.filter(({ method }) => method === 'eth_estimateGas')
    expect(estimates).toHaveLength(3)
    for (const { params } of estimates) {
      expect(params![0]).toMatchObject({
        data: { message: { encapsulatedKey: client.getEncapsulatedKey() } },
      })
    }
    expect(
      calls.filter(({ method }) => method === 'eth_sendRawTransaction')
    ).toHaveLength(3)
  })
})
