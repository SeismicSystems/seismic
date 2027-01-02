import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { Address, Hex, RpcTransaction } from 'viem'
import { createPublicClient, custom, formatTransaction, getAddress } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

import { ENCRYPTION_PK } from '@sviem-tests/constants.ts'
import { privateKeyToPqAccount } from '@sviem/accounts/pqAccount.ts'
import {
  getBlockWithPqSignatures,
  getTransactionWithPqSignature,
} from '@sviem/actions/pqLookups.ts'
import {
  createSeismicDevnet,
  localSeismicDevnet,
  sanvil,
} from '@sviem/chain.ts'
import {
  createShieldedPublicClient,
  createShieldedWalletClient,
} from '@sviem/client.ts'
import { TX_PUBLIC_KEY_LENGTH, TX_SIGNATURE_LENGTH } from '@sviem/crypto/pq.ts'
import type { GasPayment } from '@sviem/tx/gasPayment.ts'
import type { RpcSeismicTransaction } from '@sviem/tx/response.ts'
import { seismicChainFormatters } from '@sviem/tx/seismicRpc.ts'

const fixture = JSON.parse(
  readFileSync(
    new URL('../../../../test-vectors/gas-payment.json', import.meta.url),
    'utf8'
  )
) as {
  privateKey: Hex
  vectors: {
    tx: Omit<
      RpcSeismicTransaction,
      | 'type'
      | 'blockHash'
      | 'blockNumber'
      | 'transactionIndex'
      | 'hash'
      | 'from'
      | 'signatureScheme'
      | 'pqPublicKey'
      | 'pqSignature'
      | 'r'
      | 's'
      | 'v'
      | 'yParity'
    >
    txHash: Hex
    signature: { r: Hex; s: Hex; yParity: Hex }
  }[]
}
const blockHash: Hex = `0x${'ab'.repeat(32)}`
const sender: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const samplePqPublicKey = `0x${'11'.repeat(TX_PUBLIC_KEY_LENGTH)}` as Hex
const samplePqSignature = `0x${'22'.repeat(TX_SIGNATURE_LENGTH)}` as Hex

/** Default eth-compat ML-DSA-65 RPC response (sentinel r/s/v/yParity = 0x0, PQ bytes omitted). */
function rawPqCompatTransaction(
  vector: (typeof fixture.vectors)[number]
): RpcSeismicTransaction {
  return {
    ...vector.tx,
    r: '0x0',
    s: '0x0',
    v: '0x0',
    yParity: '0x0',
    type: '0x4A',
    to: vector.tx.to ?? null,
    blockHash,
    blockNumber: '0x1',
    transactionIndex: '0x0',
    hash: vector.txHash,
    from: sender,
  }
}

/** Opt-in (`includePqSignatures: true`) ML-DSA-65 RPC response. */
function rawPqFullTransaction(
  vector: (typeof fixture.vectors)[number]
): RpcSeismicTransaction {
  return {
    ...rawPqCompatTransaction(vector),
    signatureScheme: 'ml-dsa-65',
    pqPublicKey: samplePqPublicKey,
    pqSignature: samplePqSignature,
  }
}

/** Classical ECDSA 0x4A RPC response. */
function rawEcdsaTransaction(
  vector: (typeof fixture.vectors)[number]
): RpcSeismicTransaction {
  return {
    ...vector.tx,
    r: vector.signature.r,
    s: vector.signature.s,
    yParity: vector.signature.yParity,
    v: vector.signature.yParity,
    type: '0x4A',
    to: vector.tx.to ?? null,
    blockHash,
    blockNumber: '0x1',
    transactionIndex: '0x0',
    hash: vector.txHash,
    from: sender,
  }
}

function transportFor(
  raw: RpcSeismicTransaction | RpcTransaction,
  pqFullRaw?: RpcSeismicTransaction | RpcTransaction
) {
  return custom({
    request: async ({ method, params }) => {
      if (method === 'seismic_getTeePublicKey') {
        return ENCRYPTION_PK
      }
      if (
        method === 'eth_getTransactionByHash' ||
        method === 'eth_getTransactionByBlockHashAndIndex' ||
        method === 'eth_getTransactionByBlockNumberAndIndex'
      ) {
        const includePq =
          method === 'eth_getTransactionByHash'
            ? params?.[1] === true
            : params?.[2] === true
        return structuredClone(includePq && pqFullRaw ? pqFullRaw : raw)
      }
      if (
        method === 'eth_getBlockByHash' ||
        method === 'eth_getBlockByNumber'
      ) {
        const includePq = params?.[2] === true
        const txPayload = includePq && pqFullRaw ? pqFullRaw : raw
        return {
          hash: blockHash,
          number: '0x1',
          transactions: params?.[1] ? [structuredClone(txPayload)] : [raw.hash],
        }
      }
      throw new Error(`Unexpected response fixture RPC: ${method}`)
    },
  })
}

const chains = [
  localSeismicDevnet,
  createSeismicDevnet({ nodeHost: 'fixture.invalid' }),
  sanvil,
]

describe('existing transaction lookup and block response surfaces', () => {
  for (const [index, vector] of fixture.vectors.entries()) {
    test(`Rust vector ${index} (${vector.tx.gasPayment.type}): local/remote, ordinary/shielded clients`, async () => {
      const raw = rawPqCompatTransaction(vector)
      for (const chain of chains) {
        for (const client of [
          createPublicClient({ chain, transport: transportFor(raw) }),
          createShieldedPublicClient({ chain, transport: transportFor(raw) }),
        ]) {
          const transactions = [
            await client.getTransaction({ hash: raw.hash }),
            await client.getTransaction({ blockHash, index: 0 }),
            await client.getTransaction({ blockNumber: 1n, index: 0 }),
            (await client.getBlock({ blockHash, includeTransactions: true }))
              .transactions[0],
            (
              await client.getBlock({
                blockNumber: 1n,
                includeTransactions: true,
              })
            ).transactions[0],
          ]
          for (const tx of transactions) {
            expect(tx.type).toBe('seismic')
            // This also verifies discriminated-union inference; no casts/any.
            if (tx.type !== 'seismic')
              throw new Error('Missing Seismic response type')
            const payment: GasPayment = tx.gasPayment
            expect(payment).toEqual(vector.tx.gasPayment)
            expect(tx.typeHex).toBe(raw.type)
            expect(tx.chainId).toBe(Number(raw.chainId))
            expect(tx.gas).toBe(BigInt(raw.gas))
            expect(tx.gasPrice).toBe(BigInt(raw.gasPrice))
            expect(tx.input).toBe(raw.input)
            expect(tx.encapsulatedKey).toBe(raw.encapsulatedKey)
            expect(tx.encryptionNonce).toBe(BigInt(raw.encryptionNonce))
            expect(tx.messageVersion).toBe(Number(raw.messageVersion))
            expect(tx.expiresAtBlock).toBe(BigInt(raw.expiresAtBlock))
            expect(tx.signedRead).toBe(raw.signedRead)
            expect(tx.r).toBe('0x0')
            expect(tx.s).toBe('0x0')
            expect(tx.v).toBe(0n)
            expect(tx.yParity).toBe(0)
            expect(tx.signatureScheme).toBeUndefined()
            expect(tx.pqPublicKey).toBeUndefined()
            expect(tx.pqSignature).toBeUndefined()
            expect(
              (tx.authorizationList ?? []).map((auth) => ({
                chainId: auth.chainId,
                nonce: auth.nonce,
                contractAddress: auth.contractAddress,
              }))
            ).toEqual(
              (raw.authorizationList ?? []).map((auth) => ({
                chainId: Number(auth.chainId),
                nonce: Number(auth.nonce),
                contractAddress: auth.address,
              }))
            )
          }
          expect((await client.getBlock({ blockHash })).transactions).toEqual([
            raw.hash,
          ])
        }
      }
    })
  }

  test('includePqSignatures helpers fetch ML-DSA-65 signatureScheme, pqPublicKey, and pqSignature alongside sentinel r/s/v/yParity', async () => {
    const compat = rawPqCompatTransaction(fixture.vectors[0])
    const full = rawPqFullTransaction(fixture.vectors[0])
    const client = createShieldedPublicClient({
      chain: localSeismicDevnet,
      transport: transportFor(compat, full),
    })

    // Default lookup omits PQ signature fields (Ethereum-compatible).
    const defaultTx = await client.getTransaction({ hash: compat.hash })
    if (defaultTx.type !== 'seismic') throw new Error('Missing Seismic type')
    expect(defaultTx.r).toBe('0x0')
    expect(defaultTx.s).toBe('0x0')
    expect(defaultTx.v).toBe(0n)
    expect(defaultTx.yParity).toBe(0)
    expect(defaultTx.pqPublicKey).toBeUndefined()
    expect(defaultTx.pqSignature).toBeUndefined()

    // Opt-in helpers pass trailing `true` and decode PQ signature fields.
    for (const tx of [
      await getTransactionWithPqSignature(client, { hash: compat.hash }),
      await getTransactionWithPqSignature(client, { blockHash, index: 0 }),
      await getTransactionWithPqSignature(client, {
        blockNumber: 1n,
        index: 0,
      }),
      await getTransactionWithPqSignature(client, {
        blockTag: 'latest',
        index: 0,
      }),
    ]) {
      expect(tx).not.toBeNull()
      if (!tx || tx.type !== 'seismic') throw new Error('Missing Seismic type')
      expect(tx.r).toBe('0x0')
      expect(tx.s).toBe('0x0')
      expect(tx.v).toBe(0n)
      expect(tx.yParity).toBe(0)
      expect(tx.signatureScheme).toBe('ml-dsa-65')
      expect(tx.pqPublicKey).toBe(samplePqPublicKey)
      expect(tx.pqSignature).toBe(samplePqSignature)
    }

    for (const block of [
      await getBlockWithPqSignatures(client, { blockHash }),
      await getBlockWithPqSignatures(client, { blockNumber: 1n }),
      await getBlockWithPqSignatures(client, { blockTag: 'latest' }),
    ]) {
      expect(block).not.toBeNull()
      const embedded = block!.transactions[0]
      if (typeof embedded === 'string' || embedded.type !== 'seismic') {
        throw new Error('Missing embedded Seismic tx')
      }
      expect(embedded.signatureScheme).toBe('ml-dsa-65')
      expect(embedded.pqPublicKey).toBe(samplePqPublicKey)
      expect(embedded.pqSignature).toBe(samplePqSignature)
    }
  })

  test('pending and CREATE responses retain null fields and zero quantities', async () => {
    const base = rawPqCompatTransaction(fixture.vectors[0])
    const raw: RpcSeismicTransaction = {
      ...base,
      blockHash: null,
      blockNumber: null,
      transactionIndex: null,
      to: null,
      encryptionNonce: '0x0',
      messageVersion: '0x0',
      expiresAtBlock: '0x0',
    }
    const tx = await createPublicClient({
      chain: localSeismicDevnet,
      transport: transportFor(raw),
    }).getTransaction({ hash: raw.hash })
    expect(tx.blockHash).toBeNull()
    expect(tx.blockNumber).toBeNull()
    expect(tx.transactionIndex).toBeNull()
    expect(tx.to).toBeNull()
    if (tx.type !== 'seismic') throw new Error('Missing Seismic type')
    expect(tx.encryptionNonce).toBe(0n)
    expect(tx.messageVersion).toBe(0)
    expect(tx.expiresAtBlock).toBe(0n)
  })

  const common = {
    hash: fixture.vectors[0].txHash,
    blockHash,
    blockNumber: '0x1',
    transactionIndex: '0x0',
    from: sender,
    to: sender,
    gas: '0x5208',
    value: '0x0',
    nonce: '0x0',
    chainId: '0x1404',
    input: '0x',
    v: '0x1',
    r: '0x01',
    s: '0x02',
  } as const
  const dynamic = {
    ...common,
    maxFeePerGas: '0x2',
    maxPriorityFeePerGas: '0x1',
    accessList: [],
    yParity: '0x1',
  } as const
  const ordinary: RpcTransaction[] = [
    { ...common, type: '0x0', gasPrice: '0x1' },
    { ...common, type: '0x1', gasPrice: '0x1', accessList: [], yParity: '0x1' },
    { ...dynamic, type: '0x2' },
    {
      ...dynamic,
      type: '0x3',
      maxFeePerBlobGas: '0x1',
      blobVersionedHashes: [],
    },
    { ...dynamic, type: '0x4', authorizationList: [] },
  ]
  for (const raw of ordinary) {
    test(`ordinary Ethereum ${raw.type} keeps stock formatting`, async () => {
      for (const chain of chains) {
        const client = createShieldedPublicClient({
          chain,
          transport: transportFor(raw),
        })
        const tx = await client.getTransaction({ hash: raw.hash })
        if (tx.type === 'seismic')
          throw new Error('Ordinary Ethereum type changed')
        expect(formatTransaction(raw)).toEqual(tx)
        expect(tx.gasPayment).toBeUndefined()
        const embedded = (
          await client.getBlock({ blockHash, includeTransactions: true })
        ).transactions[0]
        expect(embedded).toEqual(tx)
      }
    })
  }

  test('EIP-1559 (0x2) response preserves optional PQ signature fields when present', () => {
    const raw = {
      ...dynamic,
      type: '0x2' as const,
      r: '0x0' as Hex,
      s: '0x0' as Hex,
      v: '0x0' as Hex,
      yParity: '0x0' as Hex,
      signatureScheme: 'ml-dsa-65' as const,
      pqPublicKey: samplePqPublicKey,
      pqSignature: samplePqSignature,
    }
    const tx = seismicChainFormatters.transaction.format(raw)
    expect(tx.type).toBe('eip1559')
    expect(tx.signatureScheme).toBe('ml-dsa-65')
    expect(tx.pqPublicKey).toBe(samplePqPublicKey)
    expect(tx.pqSignature).toBe(samplePqSignature)
  })

  test('pqPublicKey / pqSignature are the only PQ key names; the pre-rename publicKey / signature are not read', () => {
    const sentinels = {
      r: '0x0' as Hex,
      s: '0x0' as Hex,
      v: '0x0' as Hex,
      yParity: '0x0' as Hex,
    }
    const shapes = [
      { ...dynamic, ...sentinels, type: '0x2' as const },
      rawPqCompatTransaction(fixture.vectors[0]),
    ]
    for (const base of shapes) {
      // Current node JSON.
      const tx = seismicChainFormatters.transaction.format({
        ...base,
        signatureScheme: 'ml-dsa-65',
        pqPublicKey: samplePqPublicKey,
        pqSignature: samplePqSignature,
      })
      expect(tx.signatureScheme).toBe('ml-dsa-65')
      expect(tx.pqPublicKey).toBe(samplePqPublicKey)
      expect(tx.pqSignature).toBe(samplePqSignature)
      expect(tx.r).toBe('0x0')
      expect(tx.s).toBe('0x0')
      expect(tx.v).toBe(0n)
      expect(tx.yParity).toBe(0)

      // Only the old key names: there is no alias, so no PQ fields.
      const oldKeys = {
        ...base,
        publicKey: samplePqPublicKey,
        signature: samplePqSignature,
      }
      const old = seismicChainFormatters.transaction.format(oldKeys)
      expect(old.signatureScheme).toBeUndefined()
      expect(old.pqPublicKey).toBeUndefined()
      expect(old.pqSignature).toBeUndefined()
      expect('pqPublicKey' in old).toBe(false)
      expect('pqSignature' in old).toBe(false)

      // The scheme key did not change; the old key names still carry nothing.
      const oldWithScheme = seismicChainFormatters.transaction.format({
        ...oldKeys,
        signatureScheme: 'ml-dsa-65',
      })
      expect(oldWithScheme.signatureScheme).toBe('ml-dsa-65')
      expect(oldWithScheme.pqPublicKey).toBeUndefined()
      expect(oldWithScheme.pqSignature).toBeUndefined()
    }
  })

  test('an unknown signature scheme is passed through, not thrown on', async () => {
    const scheme = 'fn-dsa-1024'
    const dynamicRaw = {
      ...dynamic,
      type: '0x2' as const,
      signatureScheme: scheme,
      pqPublicKey: samplePqPublicKey,
      pqSignature: samplePqSignature,
    }
    const tx = seismicChainFormatters.transaction.format(dynamicRaw)
    expect(tx.type).toBe('eip1559')
    expect(tx.signatureScheme).toBe(scheme)
    expect(tx.pqPublicKey).toBe(samplePqPublicKey)
    expect(tx.pqSignature).toBe(samplePqSignature)

    const seismicRaw = {
      ...rawPqFullTransaction(fixture.vectors[0]),
      signatureScheme: scheme,
    }
    const seismicTx = seismicChainFormatters.transaction.format(seismicRaw)
    expect(seismicTx.type).toBe('seismic')
    expect(seismicTx.signatureScheme).toBe(scheme)

    // One such transaction must not fail a whole full-block lookup.
    const client = createPublicClient({
      chain: localSeismicDevnet,
      transport: custom({
        request: async () => ({
          hash: blockHash,
          number: '0x1',
          transactions: [seismicRaw, dynamicRaw],
        }),
      }),
    })
    const block = await client.getBlock({
      blockHash,
      includeTransactions: true,
    })
    expect(
      block.transactions.map((item) =>
        typeof item === 'string' ? item : item.signatureScheme
      )
    ).toEqual([scheme, scheme])
  })

  for (const kind of ['auto', 'native', 'token'] as const) {
    test(`shielded wallet lookup preserves ${kind} selection (PQ and ECDSA accounts)`, async () => {
      const vector = fixture.vectors.find(
        (item) => item.tx.gasPayment.type === kind
      )
      if (!vector) throw new Error(`Missing ${kind} vector`)
      const raw = rawPqCompatTransaction(vector)
      for (const chain of chains) {
        for (const account of [
          privateKeyToPqAccount(fixture.privateKey),
          privateKeyToAccount(fixture.privateKey),
        ]) {
          const wallet = await createShieldedWalletClient({
            chain,
            transport: transportFor(raw),
            account,
          })
          const tx = await wallet.getTransaction({ hash: raw.hash })
          if (tx.type !== 'seismic') throw new Error('Missing Seismic type')
          const payment: GasPayment = tx.gasPayment
          expect(payment).toEqual(vector.tx.gasPayment)
          const embedded = (
            await wallet.getBlock({ blockHash, includeTransactions: true })
          ).transactions[0]
          expect(embedded).toEqual(tx)
        }
      }
    })
  }

  test('mixed blocks retain ordinary transactions and both PQ & ECDSA Seismic metadata', async () => {
    const pqRaw = rawPqFullTransaction(fixture.vectors[0])
    const ecdsaRaw = rawEcdsaTransaction(fixture.vectors[1])
    const legacy = ordinary[0]
    const client = createPublicClient({
      chain: localSeismicDevnet,
      transport: custom({
        request: async () => ({
          hash: blockHash,
          number: '0x1',
          transactions: [legacy, pqRaw, ecdsaRaw],
        }),
      }),
    })
    const block = await client.getBlock({
      blockHash,
      includeTransactions: true,
    })
    expect(seismicChainFormatters.transaction.format(legacy)).toEqual(
      block.transactions[0]
    )
    expect(seismicChainFormatters.transaction.format(pqRaw)).toEqual(
      block.transactions[1]
    )
    expect(seismicChainFormatters.transaction.format(ecdsaRaw)).toEqual(
      block.transactions[2]
    )
  })

  test('token addresses are normalized', async () => {
    const raw = rawPqCompatTransaction(fixture.vectors[0])
    const address = sender.toLowerCase() as Address
    const tx = await createPublicClient({
      chain: localSeismicDevnet,
      transport: transportFor({
        ...raw,
        gasPayment: { type: 'token' as const, token: address },
      }),
    }).getTransaction({ hash: raw.hash })
    if (tx.type !== 'seismic') throw new Error('Missing Seismic type')
    expect(tx.gasPayment).toEqual({ type: 'token', token: getAddress(address) })
  })

  for (const type of ['0x4a', '0x4A'] as const) {
    test(`${type} PQ full responses carry signatureScheme, pqPublicKey, pqSignature and zero sentinels`, () => {
      const raw = { ...rawPqFullTransaction(fixture.vectors[0]), type }
      const tx = seismicChainFormatters.transaction.format(raw)
      if (tx.type !== 'seismic') throw new Error('Missing Seismic type')
      expect(tx.typeHex).toBe(type)
      expect(tx.r).toBe('0x0')
      expect(tx.s).toBe('0x0')
      expect(tx.v).toBe(0n)
      expect(tx.yParity).toBe(0)
      expect(tx.signatureScheme).toBe('ml-dsa-65')
      expect(tx.pqPublicKey).toBe(samplePqPublicKey)
      expect(tx.pqSignature).toBe(samplePqSignature)
    })

    test(`${type} ECDSA responses retain r/s/v and derive missing yParity from v`, () => {
      const raw = { ...rawEcdsaTransaction(fixture.vectors[0]), type }
      delete raw.yParity
      const tx = seismicChainFormatters.transaction.format(raw)
      if (tx.type !== 'seismic') throw new Error('Missing Seismic type')
      expect(tx.typeHex).toBe(type)
      expect(tx.r).toBe(raw.r)
      expect(tx.s).toBe(raw.s)
      expect(tx.yParity).toBe(Number(raw.v))
      expect(tx.signatureScheme).toBeUndefined()
      expect(tx.pqPublicKey).toBeUndefined()
      expect(tx.pqSignature).toBeUndefined()
    })
  }

  test('missing or malformed Seismic selectors are not defaulted to Auto', () => {
    const raw = rawPqCompatTransaction(fixture.vectors[0])
    for (const gasPayment of [
      undefined,
      { type: 'unknown' },
      { type: 'token', token: '0x' },
    ]) {
      const malformed = {
        ...raw,
        gasPayment,
      } as unknown as RpcSeismicTransaction
      expect(() =>
        seismicChainFormatters.transaction.format(malformed)
      ).toThrow()
    }
  })
})
