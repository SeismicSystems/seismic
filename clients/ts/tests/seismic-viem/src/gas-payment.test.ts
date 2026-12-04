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
import {
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
  privateKeyToPqAccount,
} from '@sviem/accounts/pqAccount.ts'
import { encodeSeismicMetadataAsAAD } from '@sviem/crypto/aead.ts'
import { txKem, txSignatureScheme } from '@sviem/crypto/pq.ts'
import {
  assertAutoGasPayment,
  normalizeGasPayment,
} from '@sviem/tx/gasPayment.ts'
import type { GasPayment } from '@sviem/tx/gasPayment.ts'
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
    encryptionPubkey: string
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
  typedData: { types: Record<string, { name: string; type: string }[]> }
}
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
    encapsulatedKey: `0x${tx.encryptionPubkey}`,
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

const choices: GasPayment[] = [
  { type: 'auto' },
  { type: 'native' },
  { type: 'token', token: `0x${'11'.repeat(20)}` },
]

describe('Rust/TS gas-payment golden vectors', () => {
  fixture.vectors.forEach((vector, index) => {
    test(`vector ${index}: ${vector.tx.gasPayment.type}, version ${Number(vector.tx.messageVersion)}, nonce ${vector.tx.encryptionNonce}, ${vector.tx.to ? 'call' : 'create/auth'}`, async () => {
      const tx = transaction(vector)
      const unsigned = serializeSeismicTransaction(tx)
      expect(unsigned).toBe(vector.unsigned)
      const signature: Signature = {
        r: vector.signature.r,
        s: vector.signature.s,
        yParity: Number(vector.signature.yParity) as 0 | 1,
      }
      expect(serializeSeismicTransaction(tx, signature)).toBe(vector.signed)
      expect(keccak256(vector.signed)).toBe(vector.txHash)
      let digest: Hex
      let changedDigest: Hex
      // Post-quantum signatures are randomized: verify them, never compare.
      let pqSignature: { publicKey: Hex; signature: Hex } | undefined
      // The historical fixture uses a 33-byte secp256k1 key and can include ECDSA authorizations.
      // Keep its serialization checks above; sign the same payment with current KEM wire fields.
      const kemKey = `0x${'a5'.repeat(txKem.lengths.cipherText!)}` as Hex
      const pqTx = {
        ...tx,
        encapsulatedKey: kemKey,
        authorizationList: [],
      }
      const ecdsaKemTx = {
        ...tx,
        encapsulatedKey: kemKey,
      }
      const changed = {
        ...pqTx,
        gasPayment: choices[tx.gasPayment?.type === 'auto' ? 1 : 0],
      }
      if (Number(vector.tx.messageVersion) === 2) {
        const signed = await signSeismicTxTypedData(pqClient, pqTx)
        expect(signed.signature.signatureScheme).toBe('ml-dsa-65')
        // The frozen fixture predates the encryptionPubkey → encapsulatedKey
        // rename, which also changes the EIP-712 digest.
        expect(JSON.stringify(signed.typedData.types)).toBe(
          JSON.stringify(vector.typedData.types).replace(
            '"encryptionPubkey"',
            '"encapsulatedKey"'
          )
        )
        pqSignature = signed.signature
        digest = hashTypedData(
          signed.typedData as Parameters<typeof hashTypedData>[0]
        )
        changedDigest = hashTypedData(
          (await signSeismicTxTypedData(pqClient, changed))
            .typedData as Parameters<typeof hashTypedData>[0]
        )

        // Also verify ECDSA EIP-712 signing with KEM key (and authorizationList when present!)
        const ecdsaSigned = await signSeismicTxTypedData(
          ecdsaClient,
          ecdsaKemTx
        )
        if ('signatureScheme' in ecdsaSigned.signature) {
          throw new Error('Expected ECDSA signature')
        }
        const ecdsaDigest = hashTypedData(
          ecdsaSigned.typedData as Parameters<typeof hashTypedData>[0]
        )
        expect(
          (
            await recoverAddress({
              hash: ecdsaDigest,
              signature: {
                r: ecdsaSigned.signature.r,
                s: ecdsaSigned.signature.s,
                yParity: Number(ecdsaSigned.signature.yParity) as 0 | 1,
              },
            })
          ).toLowerCase()
        ).toBe(ecdsaSigner.address.toLowerCase())
      } else {
        expect(keccak256(unsigned)).toBe(vector.signingHash)
        digest = keccak256(serializeSeismicTransaction(pqTx))
        const signing = pqSigner.signTransaction(pqTx, {
          serializer: serializeSeismicTransaction,
        })
        if (tx.authorizationList?.length) {
          await expect(
            pqSigner.signTransaction(tx, {
              serializer: serializeSeismicTransaction,
            })
          ).rejects.toThrow('Authorization lists')
        }
        pqSignature = parsePqSignedTransaction(await signing)
        changedDigest = keccak256(serializeSeismicTransaction(changed))

        // Also verify ECDSA raw 0x4a signing with KEM key (including authorizationList!)
        const ecdsaRaw = await ecdsaSigner.signTransaction(ecdsaKemTx, {
          serializer: serializeSeismicTransaction,
        })
        const parsedEcdsa = parseSeismicSignedTransaction(ecdsaRaw)
        expect(parsedEcdsa.signatureScheme).toBe('ecdsa')
        expect(parsedEcdsa.valid).toBe(true)
        expect(parsedEcdsa.from).toBe(ecdsaSigner.address)
      }
      if (pqSignature) {
        const { publicKey, signature: sig } = pqSignature
        const verify = (hash: Hex) =>
          txSignatureScheme.verify(
            hexToBytes(sig),
            hexToBytes(hash),
            hexToBytes(publicKey)
          )
        expect(verify(digest)).toBe(true)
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
    encapsulatedKey: `0x${fixture.vectors[0].tx.encryptionPubkey}`,
    encryptionNonce: '0x01',
    messageVersion: 2,
    recentBlockHash: fixture.vectors[0].tx.recentBlockHash,
    expiresAtBlock: 100n,
    signedRead: false,
  })
  expect(formatted.gasPayment).toEqual({ type: 'token', token })
})
