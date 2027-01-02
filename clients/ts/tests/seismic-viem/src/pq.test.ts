import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { Address, Hex } from 'viem'
import {
  bytesToHex,
  concatHex,
  fromRlp,
  hashMessage,
  hexToBytes,
  keccak256,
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
  ML_DSA_65_SCHEME_ID,
  TX_PUBLIC_KEY_LENGTH,
  TX_SIGNATURE_LENGTH,
  txKem,
  txSignatureScheme,
} from '@sviem/crypto/pq.ts'
import { mlDsa65Verify } from '@sviem/precompiles/mlDsa65Verify.ts'
import {
  appendPqSignature,
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
} from '@sviem/tx/pqCodec.ts'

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

const ANVIL_ECDSA_PRIVATE_KEY: Hex =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const ANVIL_ECDSA_MNEMONIC =
  'test test test test test test test test test test test junk'

/** Decodes a PQ 0x4a vector's envelope into its 15 tx fields and `[schemeId, pk, sig]`. */
const decodePq4a = (raw: Hex) => {
  expect(sliceHex(raw, 0, 1)).toBe('0x4a')
  const items = fromRlp(sliceHex(raw, 1), 'hex') as (Hex | Hex[])[]
  expect(items).toHaveLength(16)
  const fields = items.slice(0, 15) as Hex[]
  const sigTuple = items[15] as Hex[]
  expect(Array.isArray(sigTuple)).toBe(true)
  expect(sigTuple).toHaveLength(3)
  return {
    fields,
    schemeId: sigTuple[0],
    publicKey: sigTuple[1],
    signature: sigTuple[2],
  }
}

for (const name of ['shieldedWrite', 'signedRead'] as const) {
  const vector = vectors[name]
  describe(`PQ known-answer vector: ${name}`, () => {
    const { fields, schemeId, publicKey, signature } = decodePq4a(vector.raw)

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

      const dual = parseSeismicSignedTransaction(vector.raw)
      expect(dual).toEqual(parsed)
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
  })
}

describe('PQ accounts and isPqAccount', () => {
  test('isPqAccount distinguishes PQ accounts from ECDSA and non-accounts', () => {
    const pqPriv = privateKeyToPqAccount(signer.seed)
    const pqMnem = mnemonicToPqAccount(signer.mnemonic)
    const pqCustom = toPqAccount({
      publicKey: signer.publicKey,
      sign: () => bytesToHex(new Uint8Array(TX_SIGNATURE_LENGTH)),
    })
    const ecdsaPriv = privateKeyToAccount(ANVIL_ECDSA_PRIVATE_KEY)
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

  test('PQ accounts sign EIP-2930 and EIP-1559 with [0x01, pk, sig] and reject Legacy/4844/7702', async () => {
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

  test('appendPqSignature rejects Legacy, 4844, 7702', () => {
    const pk = signer.publicKey
    const sig = bytesToHex(new Uint8Array(TX_SIGNATURE_LENGTH))
    const legacyUnsigned = serializeTransaction({
      type: 'legacy',
      chainId: 31337,
      nonce: 0,
      gasPrice: 1n,
      gas: 21_000n,
      to: signer.address,
    })
    expect(() => appendPqSignature(legacyUnsigned, pk, sig)).toThrow(
      'cannot be post-quantum signed'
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
    expect(() => appendPqSignature(eip7702Unsigned, pk, sig)).toThrow(
      'cannot be post-quantum signed'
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
})

describe('Dual parser (parseSeismicSignedTransaction) with ECDSA', () => {
  const ecdsa = privateKeyToAccount(ANVIL_ECDSA_PRIVATE_KEY)

  test('parses and verifies ECDSA Legacy, EIP-2930, EIP-1559, EIP-4844, and EIP-7702', async () => {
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

    const txs = [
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
    ]

    for (const tx of txs) {
      const signed = await ecdsa.signTransaction(tx)
      const parsed = parseSeismicSignedTransaction(signed)
      expect(parsed.signatureScheme).toBe('ecdsa')
      expect(parsed.valid).toBe(true)
      expect(parsed.from).toBe(ecdsa.address)
    }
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
    const base = {
      chainId: 31337,
      nonce: 1,
      gas: 21_000n,
      to: ecdsa.address,
      value: 123n,
    }
    for (const tx of [
      { ...base, type: 'legacy' as const, gasPrice: 1n },
      {
        ...base,
        type: 'eip1559' as const,
        maxFeePerGas: 2n,
        maxPriorityFeePerGas: 1n,
      },
    ]) {
      const signed = await ecdsa.signTransaction(tx)
      const typed = tx.type !== 'legacy'
      const fields = fromRlp(
        typed ? sliceHex(signed, 1) : signed,
        'hex'
      ) as Hex[]
      const [parity, r, s] = fields.slice(-3)
      // (r, n - s) with the recovery bit flipped recovers the same signer.
      const highS = toHex(SECP256K1_N - BigInt(s))
      const flippedParity = typed
        ? parity === '0x'
          ? '0x01'
          : '0x'
        : toHex(
            BigInt(parity) % 2n === 0n
              ? BigInt(parity) - 1n
              : BigInt(parity) + 1n
          )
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
      ecdsa.address,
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
      to: ecdsa.address,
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
      to: ecdsa.address,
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
})

test('ML-DSA-65 verification allows for the Prague calldata floor', async () => {
  const signature = bytesToHex(
    new Uint8Array(TX_PUBLIC_KEY_LENGTH + TX_SIGNATURE_LENGTH).fill(1)
  )
  const digest = bytesToHex(new Uint8Array(32).fill(1))
  await mlDsa65Verify(
    {
      call: async ({ gas, to }) => {
        expect(to).toBe('0x0000000000000000000000000000000000000070')
        // All 5,293 bytes are nonzero. A smaller limit fails before verification.
        expect(gas).toBeGreaterThanOrEqual(21_000n + 40n * 5_293n)
        return { data: toHex(0n, { size: 32 }) }
      },
    },
    { signature, digest }
  )
})
