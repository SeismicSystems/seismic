import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { Account, Address, Hex } from 'viem'
import {
  bytesToHex,
  concatHex,
  custom,
  fromRlp,
  hexToBytes,
  numberToHex,
  parseTransaction,
  sliceHex,
  toHex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

import { privateKeyToPqAccount } from '@sviem/accounts/pqAccount.ts'
import { sanvil } from '@sviem/chain.ts'
import { createShieldedWalletClient } from '@sviem/client.ts'
import { encodeSeismicResponseAAD } from '@sviem/crypto/aead.ts'
import {
  AesGcmCrypto,
  AesKeyDomain,
  RESPONSE_FORMAT_VERSION,
  deriveAesKey,
} from '@sviem/crypto/aes.ts'
import { txKem } from '@sviem/crypto/pq.ts'
import { TX_SIGNATURE_GAS, seismicPoolGasMinimum } from '@sviem/tx/gas.ts'
import {
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
} from '@sviem/tx/pqCodec.ts'
import { sendShieldedTransaction } from '@sviem/tx/sendShielded.ts'

const vectors = JSON.parse(
  readFileSync(new URL('../fixtures/pq-vectors.json', import.meta.url), 'utf8')
) as {
  signer: {
    seed: Hex
    address: Address
  }
  ecdsaSigner: {
    privateKey: Hex
  }
  tee: { seed: Hex; encapsulationKey: Hex }
}
const { signer, ecdsaSigner, tee } = vectors

const TO = '0x0000000000000000000000000000000000000042' as const
const TX_HASH = `0x${'cd'.repeat(32)}` as Hex
const BLOCK_HASH = `0x${'11'.repeat(32)}` as Hex
const SECP256K1_TEE_KEY = `02${'11'.repeat(32)}`

const shieldedAbi = [
  {
    type: 'function',
    name: 'setSecret',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'secret', type: 'suint256' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'setPublic',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'value', type: 'uint256' }],
    outputs: [],
  },
] as const

const pq = privateKeyToPqAccount(signer.seed)
const ecdsa = privateKeyToAccount(ecdsaSigner.privateKey)
const teeKeys = txKem.keygen(hexToBytes(tee.seed))

const makeMockClient = async (teeKey: string, account: Account | undefined) => {
  const calls: { method: string; params?: readonly unknown[] }[] = []
  const transport = custom(
    {
      request: async ({ method, params }) => {
        calls.push({ method, params })
        switch (method) {
          case 'seismic_getTeePublicKey':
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
              hash: BLOCK_HASH,
              gasLimit: '0x1000000',
              gasUsed: '0x0',
              transactions: [],
              timestamp: '0x1',
              baseFeePerGas: null,
            }
          case 'eth_estimateGas':
            return '0x5208'
          case 'eth_sendRawTransaction':
            return TX_HASH
          case 'eth_signTypedData_v4':
            throw new Error('json-rpc signing rejected in unit mock')
          case 'eth_call': {
            const req = params?.[0] as {
              data: {
                message: {
                  encapsulatedKey: Hex
                  encryptionNonce: Hex | bigint
                  to: Address
                }
              }
            }
            const decapped = bytesToHex(
              txKem.decapsulate(
                hexToBytes(req.data.message.encapsulatedKey),
                teeKeys.secretKey
              )
            ).slice(2)
            const respAes = new AesGcmCrypto(
              deriveAesKey(decapped, AesKeyDomain.TxResponse)
            )
            const respIv = '0x00112233445566778899aabb' as Hex
            const respAad = encodeSeismicResponseAAD(
              {
                sender: account!.address,
                legacyFields: {
                  chainId: sanvil.id,
                  nonce: 0,
                  to: req.data.message.to,
                  value: 0n,
                },
                seismicElements: {
                  encapsulatedKey: req.data.message.encapsulatedKey,
                  encryptionNonce: toHex(
                    BigInt(req.data.message.encryptionNonce),
                    { size: 12 }
                  ),
                  messageVersion: 2,
                  recentBlockHash: BLOCK_HASH,
                  expiresAtBlock: 101n,
                  signedRead: true,
                },
              },
              RESPONSE_FORMAT_VERSION
            )
            const respCt = await respAes.encrypt(
              '0x0000000000000000000000000000000000000000000000000000000000000007',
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
    },
    { retryCount: 0 }
  )
  const client = await createShieldedWalletClient({
    account: account as Account,
    chain: sanvil,
    cacheTime: 0,
    transport,
  })
  return { client, calls }
}

describe('contract shielded writes preserve per-call account and delegations', () => {
  test('swriteContract, writeContract, and dwriteContract sign twin and tx with per-call account and authorizationList', async () => {
    const auth = await ecdsa.experimental_signAuthorization({
      chainId: sanvil.id,
      contractAddress: TO,
      nonce: 1,
    })

    for (const invoke of [
      async (client: Awaited<ReturnType<typeof makeMockClient>>['client']) =>
        client.swriteContract({
          account: ecdsa,
          address: TO,
          abi: shieldedAbi,
          functionName: 'setPublic',
          args: [9n],
          authorizationList: [auth],
        }),
      async (client: Awaited<ReturnType<typeof makeMockClient>>['client']) =>
        client.writeContract({
          type: 'seismic',
          account: ecdsa,
          address: TO,
          abi: shieldedAbi,
          functionName: 'setSecret',
          args: [9n],
          gasPrice: 5n,
          authorizationList: [auth],
        }),
      async (client: Awaited<ReturnType<typeof makeMockClient>>['client']) => {
        const res = await client.dwriteContract({
          account: ecdsa,
          address: TO,
          abi: shieldedAbi,
          functionName: 'setSecret',
          args: [9n],
          maxFeePerGas: 2n,
          maxPriorityFeePerGas: 1n,
          authorizationList: [auth],
        })
        expect(res.shieldedTx.account).toBe(ecdsa)
        return res.txHash
      },
    ]) {
      // Client's default account is PQ, per-call account is ECDSA with delegation.
      const { client, calls } = await makeMockClient(tee.encapsulationKey, pq)
      expect(await invoke(client)).toBe(TX_HASH)

      const twinHex = calls.find(({ method }) => method === 'eth_estimateGas')
        ?.params?.[0] as Hex
      const twin = parseSeismicSignedTransaction(twinHex)
      expect(twin.signatureScheme).toBe('ecdsa')
      expect(twin.from).toBe(ecdsa.address)
      const twinFields = fromRlp(sliceHex(twin.unsigned, 1), 'hex') as Hex[]
      expect(twinFields[14]).toHaveLength(1)

      const rawHex = calls.find(
        ({ method }) => method === 'eth_sendRawTransaction'
      )?.params?.[0] as Hex
      const sent = parseSeismicSignedTransaction(rawHex)
      expect(sent.signatureScheme).toBe('ecdsa')
      expect(sent.from).toBe(ecdsa.address)
      const sentFields = fromRlp(sliceHex(sent.unsigned, 1), 'hex') as Hex[]
      expect(sentFields[14]).toHaveLength(1)
    }
  })
})

describe('bare address account matching client.account signs locally across all actions', () => {
  const fees = { maxFeePerGas: 2n, maxPriorityFeePerGas: 1n }

  test('transparent writes and deploys with checksummed or lowercase bare PQ address sign locally and reserve TX_SIGNATURE_GAS', async () => {
    for (const bareAddr of [pq.address, pq.address.toLowerCase() as Address]) {
      const { client, calls } = await makeMockClient(tee.encapsulationKey, pq)

      expect(
        await client.sendTransaction({
          account: bareAddr,
          to: TO,
          data: '0x1234',
          ...fees,
        })
      ).toBe(TX_HASH)

      expect(
        await client.twriteContract({
          account: bareAddr,
          address: TO,
          abi: shieldedAbi,
          functionName: 'setPublic',
          args: [5n],
          ...fees,
        })
      ).toBe(TX_HASH)

      expect(
        await client.deployContract({
          account: bareAddr,
          abi: shieldedAbi,
          bytecode: '0x600a600c600039600a6000f3',
          ...fees,
        })
      ).toBe(TX_HASH)

      // All three must estimate via a signed Seismic twin and broadcast raw PQ txs
      // (never eth_sendTransaction) with gas >= pool minimum including TX_SIGNATURE_GAS.
      expect(calls.some(({ method }) => method === 'eth_sendTransaction')).toBe(
        false
      )
      const estimates = calls.filter(
        ({ method }) => method === 'eth_estimateGas'
      )
      expect(estimates).toHaveLength(3)
      const sent = calls.filter(
        ({ method }) => method === 'eth_sendRawTransaction'
      )
      expect(sent).toHaveLength(3)
      for (const [idx, call] of sent.entries()) {
        const parsed = parsePqSignedTransaction(call.params![0] as Hex)
        expect(parsed.valid).toBe(true)
        expect(parsed.from).toBe(pq.address)
        const tx = parseTransaction(parsed.unsigned)
        const isCreate = idx === 2
        expect(tx.gas).toBe(
          seismicPoolGasMinimum(tx.data ?? '0x', isCreate, 0, TX_SIGNATURE_GAS)
        )
      }
    }
  })

  test('transparent send on a pre-PQ node with bare address signs locally instead of eth_sendTransaction', async () => {
    const { client, calls } = await makeMockClient(SECP256K1_TEE_KEY, ecdsa)
    expect(
      await client.sendTransaction({
        account: ecdsa.address.toLowerCase() as Address,
        to: TO,
        value: 1n,
      })
    ).toBe(TX_HASH)
    expect(calls.some(({ method }) => method === 'eth_sendTransaction')).toBe(
      false
    )
    const sent = calls.filter(
      ({ method }) => method === 'eth_sendRawTransaction'
    )
    expect(sent).toHaveLength(1)
    expect(parseSeismicSignedTransaction(sent[0].params![0] as Hex).from).toBe(
      ecdsa.address
    )
  })

  test('signedCall accepts a lowercase bare address matching client.account', async () => {
    const { client } = await makeMockClient(tee.encapsulationKey, pq)
    const res = await client.signedCall({
      account: pq.address.toLowerCase() as Address,
      to: TO,
      data: '0x12345678',
    })
    expect(res.data).toBe(
      '0x0000000000000000000000000000000000000000000000000000000000000007'
    )
  })

  test('sendShieldedTransaction does not crash with TypeError when client.account is undefined', async () => {
    const { client } = await makeMockClient(tee.encapsulationKey, undefined)
    await expect(
      sendShieldedTransaction(client, {
        account: ecdsa.address,
        to: TO,
        data: '0x1234',
        gas: 200_000n,
      })
    ).rejects.toThrow('json-rpc signing rejected in unit mock')
  })
})
