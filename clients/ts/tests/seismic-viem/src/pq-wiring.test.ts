import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { Account, Address, Hex } from 'viem'
import {
  custom,
  fromRlp,
  hexToBigInt,
  hexToBytes,
  numberToHex,
  parseTransaction,
  sliceHex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

import { privateKeyToPqAccount } from '@sviem/accounts/pqAccount.ts'
import { isEncryptionAvailable } from '@sviem/actions/encryption.ts'
import { sanvil } from '@sviem/chain.ts'
import { createShieldedWalletClient } from '@sviem/client.ts'
import { txKem } from '@sviem/crypto/pq.ts'
import { EncryptionUnavailableError } from '@sviem/error/encryption.ts'
import {
  TX_SIGNATURE_GAS,
  gasLimitFromTwinEstimate,
  seismicPoolGasMinimum,
} from '@sviem/tx/gas.ts'
import type { TxSeismicMetadata } from '@sviem/tx/metadata.ts'
import {
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
} from '@sviem/tx/pqCodec.ts'

const vectors = JSON.parse(
  readFileSync(new URL('../fixtures/pq-vectors.json', import.meta.url), 'utf8')
) as {
  shieldedWrite: { raw: Hex }
  signer: {
    seed: Hex
    address: Address
  }
  ecdsaSigner: {
    privateKey: Hex
  }
  tee: { encapsulationKey: Hex }
}
const { signer, ecdsaSigner, tee } = vectors

const num = (field: Hex): bigint => (field === '0x' ? 0n : hexToBigInt(field))

const decodePq4aMetadata = (raw: Hex): TxSeismicMetadata => {
  const items = fromRlp(sliceHex(raw, 1), 'hex') as (Hex | Hex[])[]
  const fields = items.slice(0, 15) as Hex[]
  return {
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
}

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
              const twin = shape(twinData, create, signatureGas, authorizations)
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
    const metadata = decodePq4aMetadata(vectors.shieldedWrite.raw)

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
