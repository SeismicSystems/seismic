import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  createWalletClient,
  custom,
  fromRlp,
  hashTypedData,
  hexToBytes,
  keccak256,
  recoverAddress,
  slice,
  toHex,
  trim,
  zeroAddress,
} from 'viem'
import type { Address, Hex, Signature } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

import { testSignedCallBlockSelection } from '@sviem-tests/tests/signedCallBlockSelection.ts'
import { privateKeyToPqAccount } from '@sviem/accounts/pqAccount.ts'
import { encodeSeismicMetadataAsAAD } from '@sviem/crypto/aead.ts'
import { txKem, txSignatureScheme } from '@sviem/crypto/pq.ts'
import {
  assertAutoGasPayment,
  normalizeGasPayment,
} from '@sviem/tx/gasPayment.ts'
import type { GasPayment } from '@sviem/tx/gasPayment.ts'
import {
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
} from '@sviem/tx/pqCodec.ts'
import { seismicChainFormatters } from '@sviem/tx/seismicRpc.ts'
import { serializeSeismicTransaction } from '@sviem/tx/seismicTx.ts'
import type { TransactionSerializableSeismic } from '@sviem/tx/seismicTx.ts'
import { signSeismicTxTypedData } from '@sviem/tx/signSeismicTypedData.ts'

type Vector = {
  tx: {
    chainId: Hex
    nonce: Hex
    gasPrice: Hex
    gas: Hex
    gasPayment: GasPayment
    to?: Address | null
    value: Hex
    input: Hex
    encapsulatedKey: Hex
    encryptionNonce: Hex
    messageVersion: Hex
    recentBlockHash: Hex
    expiresAtBlock: Hex
    signedRead: boolean
    authorizationList: {
      chainId: Hex
      address: Address
      nonce: Hex
      yParity: Hex
      r: Hex
      s: Hex
    }[]
  }
  unsigned: Hex
  signed: Hex
  signingHash: Hex
  txHash: Hex
  signature: { r: Hex; s: Hex; yParity: Hex }
  typedData: {
    domain: Record<string, unknown>
    primaryType: string
    types: Record<string, { name: string; type: string }[]>
    message: Record<string, unknown>
  }
}
type TypedData = Parameters<typeof hashTypedData>[0]
const fixture = JSON.parse(
  readFileSync(
    new URL('../../../../test-vectors/gas-payment.json', import.meta.url),
    'utf8'
  )
) as { privateKey: Hex; vectors: Vector[] }
const pqSigner = privateKeyToPqAccount(fixture.privateKey)
const ecdsaSigner = privateKeyToAccount(fixture.privateKey)
const noRpcTransport = custom({
  request: async () => {
    throw new Error('Golden-vector signing must not use RPC')
  },
})
const pqClient = createWalletClient({
  account: pqSigner,
  transport: noRpcTransport,
})
const ecdsaClient = createWalletClient({
  account: ecdsaSigner,
  transport: noRpcTransport,
})

function transaction(
  vector: Vector
): Extract<TransactionSerializableSeismic, { type: 'seismic' }> {
  const tx = vector.tx
  return {
    type: 'seismic',
    chainId: Number(tx.chainId),
    nonce: Number(tx.nonce),
    gasPrice: BigInt(tx.gasPrice),
    gas: BigInt(tx.gas),
    gasPayment: tx.gasPayment,
    to: tx.to ?? null,
    value: BigInt(tx.value),
    data: tx.input,
    encapsulatedKey: tx.encapsulatedKey,
    encryptionNonce: toHex(BigInt(tx.encryptionNonce), { size: 12 }),
    messageVersion: Number(tx.messageVersion),
    recentBlockHash: tx.recentBlockHash,
    expiresAtBlock: BigInt(tx.expiresAtBlock),
    signedRead: tx.signedRead,
    authorizationList: tx.authorizationList.map((auth) => ({
      chainId: Number(auth.chainId),
      contractAddress: auth.address,
      nonce: Number(auth.nonce),
      yParity: Number(auth.yParity),
      r: auth.r,
      s: auth.s,
    })),
  }
}

test('RPC authorization scalars use minimal hex quantities', () => {
  const address = '0x2222222222222222222222222222222222222222' as const
  const authorizationList = [
    {
      chainId: 5124,
      contractAddress: address,
      nonce: 0,
      yParity: 0,
      r: toHex(1n, { size: 32 }),
      s: toHex(16n, { size: 32 }),
    },
  ]
  const format = seismicChainFormatters.transactionRequest.format
  const expected = {
    authorizationList: [{ address, r: '0x1', s: '0x10' }],
  }
  expect(
    format({ ...transaction(fixture.vectors[0]), authorizationList })
  ).toMatchObject(expected)
  expect(format({ type: 'eip7702', authorizationList })).toMatchObject(expected)
})

const choices: GasPayment[] = [
  { type: 'auto' },
  { type: 'native' },
  { type: 'token', token: `0x${'11'.repeat(20)}` },
]

describe('Rust/TS gas-payment golden vectors', () => {
  fixture.vectors.forEach((vector, index) => {
    test(`vector ${index}: ${vector.tx.gasPayment.type}, version ${Number(vector.tx.messageVersion)}, nonce ${vector.tx.encryptionNonce}, ${vector.tx.to ? 'call' : 'create/auth'}`, async () => {
      const tx = transaction(vector)
      const typed = Number(vector.tx.messageVersion) === 2
      expect(hexToBytes(tx.encapsulatedKey!)).toHaveLength(
        txKem.lengths.cipherText!
      )

      // Wire bytes and transaction hash.
      const unsigned = serializeSeismicTransaction(tx)
      expect(unsigned).toBe(vector.unsigned)
      const signature: Signature = {
        r: vector.signature.r,
        s: vector.signature.s,
        yParity: Number(vector.signature.yParity) as 0 | 1,
      }
      expect(serializeSeismicTransaction(tx, signature)).toBe(vector.signed)
      expect(keccak256(vector.signed)).toBe(vector.txHash)

      // Signing digest: the SDK derives Rust's digest from the transaction
      // (raw RLP for version 0, EIP-712 for version 2) and, independently,
      // from the signed bytes.
      const changed = {
        ...tx,
        gasPayment: choices[tx.gasPayment?.type === 'auto' ? 1 : 0],
      }
      let digest: Hex
      let changedDigest: Hex
      if (typed) {
        const ecdsaSigned = await signSeismicTxTypedData(ecdsaClient, tx)
        const typedData =
          ecdsaSigned.typedData as unknown as Vector['typedData']
        expect(JSON.stringify(typedData.types)).toBe(
          JSON.stringify(vector.typedData.types)
        )
        expect(typedData.primaryType).toBe(vector.typedData.primaryType)
        digest = hashTypedData(ecdsaSigned.typedData as TypedData)
        // Rust's own JSON rendering of the typed data hashes to the same digest.
        expect(hashTypedData(vector.typedData as TypedData)).toBe(
          vector.signingHash
        )
        // ECDSA signing is deterministic (RFC 6979): same signature as Rust.
        if ('signatureScheme' in ecdsaSigned.signature) {
          throw new Error('Expected ECDSA signature')
        }
        expect(BigInt(ecdsaSigned.signature.r)).toBe(BigInt(vector.signature.r))
        expect(BigInt(ecdsaSigned.signature.s)).toBe(BigInt(vector.signature.s))
        expect(Number(ecdsaSigned.signature.yParity)).toBe(
          Number(vector.signature.yParity)
        )
        changedDigest = hashTypedData(
          (await signSeismicTxTypedData(ecdsaClient, changed))
            .typedData as TypedData
        )
      } else {
        digest = keccak256(unsigned)
        expect(
          await ecdsaSigner.signTransaction(tx, {
            serializer: serializeSeismicTransaction,
          })
        ).toBe(vector.signed)
        changedDigest = keccak256(serializeSeismicTransaction(changed))
      }
      expect(digest).toBe(vector.signingHash)
      expect(changedDigest).not.toBe(digest)
      expect(parseSeismicSignedTransaction(vector.signed)).toMatchObject({
        signatureScheme: 'ecdsa',
        unsigned: vector.unsigned,
        valid: true,
        from: ecdsaSigner.address,
      })
      // The payment selector is signed: Rust's signature does not recover the
      // signer from a digest with another selector.
      expect(
        await recoverAddress({ hash: vector.signingHash, signature })
      ).toBe(ecdsaSigner.address)
      expect(await recoverAddress({ hash: changedDigest, signature })).not.toBe(
        ecdsaSigner.address
      )

      // Post-quantum signatures are randomized: verify them over Rust's
      // digest, never compare bytes. An authorization list cannot be
      // post-quantum signed.
      if (tx.authorizationList?.length) {
        await expect(
          typed
            ? signSeismicTxTypedData(pqClient, tx)
            : pqSigner.signTransaction(tx, {
                serializer: serializeSeismicTransaction,
              })
        ).rejects.toThrow('Authorization lists')
      } else {
        let pqSignature: { publicKey: Hex; signature: Hex }
        if (typed) {
          const signed = await signSeismicTxTypedData(pqClient, tx)
          expect(signed.signature.signatureScheme).toBe('ml-dsa-65')
          expect(hashTypedData(signed.typedData as TypedData)).toBe(
            vector.signingHash
          )
          pqSignature = {
            publicKey: signed.signature.pqPublicKey,
            signature: signed.signature.pqSignature,
          }
        } else {
          const parsed = parsePqSignedTransaction(
            await pqSigner.signTransaction(tx, {
              serializer: serializeSeismicTransaction,
            })
          )
          expect(parsed.unsigned).toBe(vector.unsigned)
          expect(parsed.valid).toBe(true)
          expect(parsed.from).toBe(pqSigner.address)
          pqSignature = parsed
        }
        expect(pqSignature.publicKey).toBe(pqSigner.publicKey)
        const verify = (hash: Hex) =>
          txSignatureScheme.verify(
            hexToBytes(pqSignature.signature),
            hexToBytes(hash),
            hexToBytes(pqSignature.publicKey)
          )
        expect(verify(vector.signingHash)).toBe(true)
        expect(verify(changedDigest)).toBe(false)
      }

      // AAD remains selector-free, and encodes the nonce as a canonical integer.
      const metadata = {
        sender: pqSigner.address,
        legacyFields: {
          chainId: Number(vector.tx.chainId),
          nonce: Number(vector.tx.nonce),
          to: tx.to ?? null,
          value: BigInt(vector.tx.value),
        },
        seismicElements: {
          encapsulatedKey: tx.encapsulatedKey!,
          encryptionNonce: tx.encryptionNonce!,
          messageVersion: Number(vector.tx.messageVersion),
          recentBlockHash: vector.tx.recentBlockHash,
          expiresAtBlock: BigInt(vector.tx.expiresAtBlock),
          signedRead: vector.tx.signedRead,
        },
      }
      const aad = encodeSeismicMetadataAsAAD({
        ...metadata,
        gasPayment: tx.gasPayment,
      } as typeof metadata)
      const changedAad = encodeSeismicMetadataAsAAD({
        ...metadata,
        gasPayment: changed.gasPayment,
      } as typeof metadata)
      expect(aad).toEqual(changedAad)
      const decoded = fromRlp(toHex(aad), 'hex')
      expect(decoded).toHaveLength(11)
      expect(decoded[6]).toBe(
        BigInt(tx.encryptionNonce!) ? trim(tx.encryptionNonce!) : '0x'
      )
    })
  })
})

test('omission is Auto before signing, never an omitted wire field', () => {
  const tx = transaction(fixture.vectors[0])
  const { gasPayment: _payment, ...omitted } = tx
  expect(serializeSeismicTransaction(omitted)).toBe(fixture.vectors[0].unsigned)
  expect(
    fromRlp(slice(serializeSeismicTransaction(omitted), 1), 'hex')[4]
  ).toEqual(['0x', '0x'])
})

for (const invalid of [
  null,
  [],
  {},
  { type: 'unknown' },
  { type: 'auto', token: '0x1111111111111111111111111111111111111111' },
  { type: 'native', token: '0x1111111111111111111111111111111111111111' },
  { type: 'token' },
  { type: 'token', token: 'not-an-address' },
  { type: 'token', token: zeroAddress },
  {
    type: 'token',
    token: '0x1111111111111111111111111111111111111111',
    extra: true,
  },
]) {
  test(`reject malformed gasPayment ${JSON.stringify(invalid)}`, () => {
    expect(() => normalizeGasPayment(invalid as GasPayment)).toThrow()
  })
}

for (const disallowed of [
  { type: 'native' } as const,
  {
    type: 'token',
    token: '0x1111111111111111111111111111111111111111',
  } as const,
]) {
  test(`transparent guard rejects ${disallowed.type}`, () => {
    expect(() => assertAutoGasPayment(disallowed)).toThrow(
      'requires a Seismic transaction'
    )
  })
}

test('transparent guard accepts omitted and explicit Auto', () => {
  expect(() => assertAutoGasPayment(undefined)).not.toThrow()
  expect(() => assertAutoGasPayment({ type: 'auto' })).not.toThrow()
})

for (const mode of ['local', 'json-rpc', 'raw'] as const) {
  for (const gasPayment of choices) {
    test(`${mode} signed call forwards ${gasPayment.type}`, () =>
      testSignedCallBlockSelection(mode, {}, 'latest', 0, gasPayment))
  }
}

test('transactionRequest formatter preserves explicit gasPayment', () => {
  const token = '0x1111111111111111111111111111111111111111' as const
  const formatted = seismicChainFormatters.transactionRequest.format({
    type: 'seismic',
    gasPayment: { type: 'token', token },
    encapsulatedKey: fixture.vectors[0].tx.encapsulatedKey,
    encryptionNonce: '0x01',
    messageVersion: 2,
    recentBlockHash: fixture.vectors[0].tx.recentBlockHash,
    expiresAtBlock: 100n,
    signedRead: false,
  })
  expect(formatted.gasPayment).toEqual({ type: 'token', token })
})
