import { expect, spyOn, test } from 'bun:test'
import {
  createShieldedWalletClient,
  getShieldedContract,
  parsePqSignedTransaction,
  parseSeismicSignedTransaction,
  privateKeyToPqAccount,
  sanvil,
} from 'seismic-viem'
import type { GasPayment, ShieldedWalletClient } from 'seismic-viem'
import { custom, numberToHex, serializeTransaction } from 'viem'
import type { Account, Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

import {
  ENCRYPTION_PK,
  TEST_ACCOUNT_PRIVATE_KEY,
  TEST_ECDSA_ACCOUNT_PRIVATE_KEY,
} from '@sviem-tests/constants.ts'
import { TX_SIGNATURE_GAS, seismicPoolGasMinimum } from '@sviem/tx/gas.ts'
import { sendShieldedTransaction } from '@sviem/tx/sendShielded.ts'
import { sendTransparentTransaction } from '@sviem/tx/sendTransparent.ts'

type ShieldedSendClient = Parameters<typeof sendShieldedTransaction>[0]
type TransparentSendClient = Parameters<typeof sendTransparentTransaction>[0]

const abi = [
  {
    type: 'function',
    name: 'setNumber',
    inputs: [{ name: 'number', type: 'suint256' }],
    outputs: [],
    stateMutability: 'nonpayable',
  },
  {
    type: 'function',
    name: 'increment',
    inputs: [],
    outputs: [],
    stateMutability: 'nonpayable',
  },
] as const
const pinned = {
  recentBlockHash: `0x${'11'.repeat(32)}` as Hex,
  expiresAtBlock: 100n,
}
const address = `0x${'33'.repeat(20)}` as const
const choices: (GasPayment | undefined)[] = [
  undefined,
  { type: 'auto' },
  { type: 'native' },
  { type: 'token', token: `0x${'22'.repeat(20)}` },
]

async function setup(
  estimateGas = 21_000n,
  account: Account = privateKeyToPqAccount(TEST_ACCOUNT_PRIVATE_KEY)
) {
  const calls: { method: string; params?: readonly unknown[] }[] = []
  const client = await createShieldedWalletClient({
    account,
    chain: sanvil,
    cacheTime: 0,
    transport: custom(
      {
        request: async ({ method, params }) => {
          calls.push({ method, params })
          switch (method) {
            case 'seismic_getTeePublicKey':
              return ENCRYPTION_PK
            case 'eth_chainId':
              return numberToHex(sanvil.id)
            case 'eth_getTransactionCount':
              return '0x0'
            case 'eth_gasPrice':
              return '0x1'
            case 'eth_getBlockByNumber':
              return {
                number: '0x1',
                hash: pinned.recentBlockHash,
                gasLimit: '0x1000000',
                gasUsed: '0x0',
                transactions: [],
                timestamp: '0x1',
                baseFeePerGas: null,
              }
            case 'eth_estimateGas':
              return numberToHex(estimateGas)
            case 'eth_sendRawTransaction':
              return `0x${'55'.repeat(32)}`
            default:
              throw new Error(`Unexpected RPC ${method}`)
          }
        },
      },
      { retryCount: 0 }
    ),
  })
  // Match the shared test clients' erased chain/account boundary.
  return { client: client as unknown as ShieldedWalletClient, calls }
}

for (const gasPayment of choices) {
  for (const route of [
    'send',
    'wallet',
    'contract',
    'debug',
    'smart',
  ] as const) {
    test(`${route} write and signed estimate retain ${gasPayment?.type ?? 'omitted Auto'}`, async () => {
      const { client, calls } = await setup()
      const options = { chain: undefined, gasPayment, nonce: 0, gasPrice: 1n }
      const contract = getShieldedContract({ abi, address, client })
      if (route === 'send')
        await client.sendShieldedTransaction(
          { to: address, data: '0x1234', ...options },
          pinned
        )
      else if (route === 'wallet')
        await client.swriteContract(
          { abi, address, functionName: 'setNumber', args: [1n], ...options },
          pinned
        )
      else if (route === 'contract')
        await contract.swrite.setNumber([1n], options)
      else if (route === 'smart') await contract.write.setNumber([1n], options)
      else {
        const debug = await client.dwriteContract(
          { abi, address, functionName: 'setNumber', args: [1n], ...options },
          pinned
        )
        expect(debug.plaintextTx.gasPayment).toEqual(
          gasPayment ?? { type: 'auto' }
        )
        expect(debug.shieldedTx.gasPayment).toEqual(
          gasPayment ?? { type: 'auto' }
        )
      }
      const expected = {
        kind:
          !gasPayment || gasPayment.type === 'auto'
            ? 0
            : gasPayment.type === 'native'
              ? 1
              : 2,
        token:
          gasPayment?.type === 'token'
            ? gasPayment.token
            : `0x${'00'.repeat(20)}`,
      }
      const estimates = calls.filter(
        ({ method }) => method === 'eth_estimateGas'
      )
      const sends = calls.filter(
        ({ method }) => method === 'eth_sendRawTransaction'
      )
      expect(estimates).toHaveLength(1)
      expect(sends).toHaveLength(1)
      expect(estimates[0].params?.[0]).toMatchObject({
        data: { message: { gasPayment: expected, signedRead: true } },
        signature: { signatureScheme: 'ml-dsa-65' },
      })
      expect(sends[0].params?.[0]).toMatchObject({
        data: { message: { gasPayment: expected, signedRead: false } },
        signature: { signatureScheme: 'ml-dsa-65' },
      })
      const submitted = sends[0].params?.[0] as {
        data: { message: { input: Hex; gasLimit: bigint } }
      }
      // The mocked estimate (21,000) is below what the pool requires of a
      // post-quantum write, so the limit is that minimum.
      expect(submitted.data.message.gasLimit).toBe(
        seismicPoolGasMinimum(
          submitted.data.message.input,
          false,
          0,
          TX_SIGNATURE_GAS
        )
      )
    })
  }
}

for (const gasPayment of choices.slice(2)) {
  test(`transparent routes reject ${gasPayment?.type} before estimate/send`, async () => {
    const { client, calls } = await setup()
    const contract = getShieldedContract({ abi, address, client })
    await expect(
      client.sendTransaction({ chain: undefined, to: address, gasPayment })
    ).rejects.toThrow('requires a Seismic transaction')
    await expect(
      client.writeContract({
        chain: undefined,
        abi,
        address,
        functionName: 'increment',
        gasPayment,
      })
    ).rejects.toThrow('requires a Seismic transaction')
    await expect(
      contract.write.increment({ chain: undefined, gasPayment })
    ).rejects.toThrow('requires a Seismic transaction')
    await expect(
      contract.twrite.increment({ chain: undefined, gasPayment })
    ).rejects.toThrow('requires a Seismic transaction')
    expect(
      calls.filter(
        ({ method }) =>
          method === 'eth_estimateGas' || method === 'eth_sendRawTransaction'
      )
    ).toHaveLength(0)
  })
}

test('PQ ordinary Ethereum signed bytes are unchanged with omitted or explicit Auto', async () => {
  const { client, calls } = await setup()
  const request = {
    type: 'eip2930' as const,
    to: address,
    nonce: 0,
    gas: 21_000n + TX_SIGNATURE_GAS,
    gasPrice: 1n,
    value: 1n,
  }
  // Signatures are randomized: compare what was signed.
  const expected = serializeTransaction({
    ...request,
    accessList: [],
    chainId: sanvil.id,
  })
  await client.sendTransaction({ ...request, chain: undefined })
  await client.sendTransaction({
    ...request,
    chain: undefined,
    gasPayment: { type: 'auto' },
  })
  const sends = calls.filter(
    ({ method }) => method === 'eth_sendRawTransaction'
  )
  expect(sends).toHaveLength(2)
  expect(
    sends.map(({ params }) => parsePqSignedTransaction(params?.[0] as Hex))
  ).toMatchObject([
    { signatureScheme: 'ml-dsa-65', unsigned: expected, valid: true },
    { signatureScheme: 'ml-dsa-65', unsigned: expected, valid: true },
  ])
  expect(
    calls.filter(({ method }) => method === 'eth_estimateGas')
  ).toHaveLength(0)
})

test('ECDSA ordinary Legacy signed bytes are unchanged with omitted or explicit Auto', async () => {
  const ecdsa = privateKeyToAccount(TEST_ECDSA_ACCOUNT_PRIVATE_KEY)
  const { client, calls } = await setup(21_000n, ecdsa)
  const request = {
    type: 'legacy' as const,
    to: address,
    nonce: 0,
    gas: 21_000n,
    gasPrice: 1n,
    value: 1n,
  }
  const expected = await ecdsa.signTransaction({
    ...request,
    chainId: sanvil.id,
  })
  await client.sendTransaction({ ...request, chain: undefined })
  await client.sendTransaction({
    ...request,
    chain: undefined,
    gasPayment: { type: 'auto' },
  })
  const sends = calls.filter(
    ({ method }) => method === 'eth_sendRawTransaction'
  )
  expect(sends).toHaveLength(2)
  expect(sends.map(({ params }) => params?.[0])).toEqual([expected, expected])
  expect(
    parseSeismicSignedTransaction(sends[0].params?.[0] as Hex)
  ).toMatchObject({
    signatureScheme: 'ecdsa',
    valid: true,
    from: ecdsa.address,
  })
  expect(
    calls.filter(({ method }) => method === 'eth_estimateGas')
  ).toHaveLength(0)
})

test('transparent estimates retain the signed access list without charging for it', async () => {
  const base = 21_000n + TX_SIGNATURE_GAS
  const { client, calls } = await setup(base)
  const request = {
    type: 'eip2930' as const,
    to: address,
    nonce: 0,
    gasPrice: 1n,
    accessList: [{ address, storageKeys: [pinned.recentBlockHash] }],
  }
  await client.sendTransaction({ ...request, chain: undefined })
  const send = calls.find(({ method }) => method === 'eth_sendRawTransaction')
  expect(parsePqSignedTransaction(send!.params?.[0] as Hex)).toMatchObject({
    signatureScheme: 'ml-dsa-65',
    unsigned: serializeTransaction({
      ...request,
      chainId: sanvil.id,
      gas: base,
    }),
    valid: true,
  })
})

// The twin is metered on its ciphertext, the transparent transaction on its
// calldata. [label, estimate, calldata, twin ciphertext, expected]
const transparentCases: [string, bigint, Hex, Hex, bigint][] = [
  // Calldata costlier than the twin's ciphertext: 1,136 more intrinsic gas
  // (100 * 16 - 116 * 4) does not reach the calldata's floor (21,000 + 4,000).
  [
    'pool minimum of the calldata',
    22_160n,
    `0x${'ff'.repeat(100)}`,
    `0x${'00'.repeat(116)}`,
    25_000n,
  ],
  [
    'intrinsic difference added',
    100_000n,
    `0x${'ff'.repeat(100)}`,
    `0x${'00'.repeat(116)}`,
    101_136n,
  ],
  // The usual case, zero-heavy calldata under a ciphertext with few zero
  // bytes: the estimate already covers it and is kept.
  [
    'estimate kept',
    25_640n,
    `0x${'00'.repeat(100)}`,
    `0x${'ff'.repeat(116)}`,
    25_640n,
  ],
]
for (const scheme of ['ml-dsa-65', 'ecdsa'] as const) {
  for (const [label, estimate, data, twin, expected] of transparentCases) {
    test(`${scheme} transparent write gas ${expected} (${label}), estimate=${estimate}`, async () => {
      const signatureGas = scheme === 'ml-dsa-65' ? TX_SIGNATURE_GAS : 0n
      const { client, calls } = await setup(
        estimate + signatureGas,
        scheme === 'ml-dsa-65'
          ? privateKeyToPqAccount(TEST_ACCOUNT_PRIVATE_KEY)
          : privateKeyToAccount(TEST_ECDSA_ACCOUNT_PRIVATE_KEY)
      )
      const encrypt = spyOn(client, 'encrypt').mockImplementation(
        async () => twin
      )
      try {
        const request = {
          type: 'eip2930' as const,
          to: address,
          nonce: 0,
          gasPrice: 1n,
          data,
        }
        await sendTransparentTransaction(
          client as unknown as TransparentSendClient,
          { ...request, chain: undefined }
        )
        const estimates = calls.filter(
          ({ method }) => method === 'eth_estimateGas'
        )
        expect(estimates).toHaveLength(1)
        expect(estimates[0].params?.[0]).toMatchObject({
          data: { message: { input: twin, signedRead: true } },
        })
        const send = calls.find(
          ({ method }) => method === 'eth_sendRawTransaction'
        )
        expect(
          parseSeismicSignedTransaction(send!.params?.[0] as Hex)
        ).toMatchObject({
          signatureScheme: scheme,
          unsigned: serializeTransaction({
            ...request,
            accessList: [],
            chainId: sanvil.id,
            gas: expected + signatureGas,
          }),
          valid: true,
        })
      } finally {
        encrypt.mockRestore()
      }
    })
  }
}

for (const encryptionNonce of [undefined, `0x${'07'.repeat(12)}`] as const) {
  test(`the estimate twin never reuses the write's AES-GCM nonce (${encryptionNonce ? 'pinned' : 'random'} write nonce)`, async () => {
    const { client, calls } = await setup()
    const encrypt = spyOn(client, 'encrypt')
    try {
      await sendShieldedTransaction(
        client as unknown as ShieldedSendClient,
        {
          chain: undefined,
          to: address,
          data: '0x1234',
          nonce: 0,
          gasPrice: 1n,
        },
        { ...pinned, encryptionNonce }
      )
      // Both ciphertexts are made under the client's one request key.
      expect(encrypt).toHaveBeenCalledTimes(2)
      const [write, twin] = encrypt.mock.calls.map(
        ([, metadata]) => metadata.seismicElements
      )
      expect(write.signedRead).toBe(false)
      expect(twin.signedRead).toBe(true)
      expect(twin.encapsulatedKey).toBe(write.encapsulatedKey)
      if (encryptionNonce) expect(write.encryptionNonce).toBe(encryptionNonce)
      expect(BigInt(twin.encryptionNonce)).not.toBe(
        BigInt(write.encryptionNonce)
      )
      // And what goes to the node carries those two distinct nonces.
      const nonceOf = (method: string) =>
        (
          calls.find((call) => call.method === method)?.params?.[0] as {
            data: { message: { encryptionNonce: Hex } }
          }
        ).data.message.encryptionNonce
      expect(BigInt(nonceOf('eth_estimateGas'))).toBe(
        BigInt(twin.encryptionNonce)
      )
      expect(BigInt(nonceOf('eth_sendRawTransaction'))).toBe(
        BigInt(write.encryptionNonce)
      )
    } finally {
      encrypt.mockRestore()
    }
  })
}

const minimumCases: [Hex, boolean, number, bigint][] = [
  ['0x', false, 0, 21_000n],
  [`0x${'00'.repeat(20)}`, false, 0, 21_200n],
  [`0x${'ff'.repeat(20)}`, false, 0, 21_800n],
  [`0x${'ff'.repeat(19)}00`, false, 0, 21_770n],
  ['0x', true, 0, 53_000n],
  [`0x${'ff'.repeat(32)}`, true, 0, 53_514n],
  [`0x${'ff'.repeat(33)}`, true, 0, 53_532n],
  [`0x${'ff'.repeat(2_000)}`, true, 0, 101_000n],
  [`0x${'ff'.repeat(20)}`, false, 2, 71_320n],
]
for (const [data, create, authorizations, expected] of minimumCases) {
  test(`Prague encrypted minimum ${expected}, create=${create}, auth=${authorizations}`, () => {
    expect(
      seismicPoolGasMinimum(data, create, authorizations, TX_SIGNATURE_GAS)
    ).toBe(expected + TX_SIGNATURE_GAS)
    expect(seismicPoolGasMinimum(data, create, authorizations, 0n)).toBe(
      expected
    )
  })
}

// The mocked node estimate is for the twin and, like a node that meters the
// signed ciphertext, never below the twin's own minimum (21,200 for 20 zero
// bytes, 21,800 for 20 nonzero bytes). Signature gas is added on top for PQ.
// [label, estimate, explicit gas, write ciphertext, twin ciphertext, expected]
const gasCases: [string, bigint, bigint | undefined, Hex, Hex, bigint][] = [
  // The write costs more than the twin: 240 more intrinsic gas does not reach
  // the write's own floor, so the limit is the write's pool minimum.
  [
    'pool minimum of the write',
    21_200n,
    undefined,
    `0x${'ff'.repeat(20)}`,
    `0x${'00'.repeat(20)}`,
    21_800n,
  ],
  // The write costs less than the twin: the estimate is kept, never lowered.
  [
    'estimate kept, one zero byte',
    21_800n,
    undefined,
    `0x${'ff'.repeat(19)}00`,
    `0x${'ff'.repeat(20)}`,
    21_800n,
  ],
  [
    'estimate kept, all zero bytes',
    21_800n,
    undefined,
    `0x${'00'.repeat(20)}`,
    `0x${'ff'.repeat(20)}`,
    21_800n,
  ],
  // Execution dominates: only the write's extra intrinsic gas is added
  // (20 bytes * (16 - 4)).
  [
    'intrinsic difference added',
    100_000n,
    undefined,
    `0x${'ff'.repeat(20)}`,
    `0x${'00'.repeat(20)}`,
    100_240n,
  ],
  // Same byte composition, different bytes: nothing is added to the estimate.
  [
    'no double count',
    100_000n,
    undefined,
    `0x${'ff'.repeat(20)}`,
    `0x${'ee'.repeat(20)}`,
    100_000n,
  ],
  // Preserve explicit gas, even below the minimum; never estimate it.
  [
    'explicit gas',
    21_200n,
    21_000n,
    `0x${'ff'.repeat(20)}`,
    `0x${'00'.repeat(20)}`,
    21_000n,
  ],
]
for (const gasPayment of choices) {
  for (const [label, estimate, gas, write, twin, expected] of gasCases) {
    test(`PQ write gas ${expected} (${label}), estimate=${estimate}, explicit=${gas}, payment=${gasPayment?.type ?? 'omitted'}`, async () => {
      const { client, calls } = await setup(estimate + TX_SIGNATURE_GAS)
      const encrypt = spyOn(client, 'encrypt').mockImplementation(
        async (_data, metadata) =>
          metadata.seismicElements.signedRead ? twin : write
      )
      try {
        await sendShieldedTransaction(
          client as unknown as ShieldedSendClient,
          {
            chain: undefined,
            to: address,
            data: '0x313ce567',
            nonce: 0,
            gasPrice: 1n,
            gas,
            gasPayment,
          },
          pinned
        )
        const sends = calls.filter(
          ({ method }) => method === 'eth_sendRawTransaction'
        )
        expect(sends).toHaveLength(1)
        expect(sends[0].params?.[0]).toMatchObject({
          data: {
            message: {
              gasLimit: gas ?? expected + TX_SIGNATURE_GAS,
              input: write,
              signedRead: false,
            },
          },
          signature: { signatureScheme: 'ml-dsa-65' },
        })
        const estimates = calls.filter(
          ({ method }) => method === 'eth_estimateGas'
        )
        expect(estimates).toHaveLength(gas === undefined ? 1 : 0)
        if (gas === undefined) {
          expect(estimates[0].params?.[0]).toMatchObject({
            data: { message: { input: twin, signedRead: true } },
            signature: { signatureScheme: 'ml-dsa-65' },
          })
        }
      } finally {
        encrypt.mockRestore()
      }
    })
  }
}

test('PQ client with account passed as an address still reserves signature gas', async () => {
  // 1016 nonzero ciphertext bytes: the EIP-7623 floor (plus signature gas) is
  // the pool minimum, above the mocked estimate.
  const plaintext = `0x${'00'.repeat(1000)}` as Hex
  const write = `0x${'ff'.repeat(1016)}` as Hex
  const twin = `0x${'ee'.repeat(1016)}` as Hex
  const minimum = seismicPoolGasMinimum(write, false, 0, TX_SIGNATURE_GAS)
  expect(minimum).toBe(145_816n)
  const { client, calls } = await setup(25_000n + 3_000n + TX_SIGNATURE_GAS)
  const encrypt = spyOn(client, 'encrypt').mockImplementation(
    async (_data, metadata) =>
      metadata.seismicElements.signedRead ? twin : write
  )
  try {
    await sendShieldedTransaction(
      client as unknown as ShieldedSendClient,
      {
        account: client.account.address,
        chain: undefined,
        to: address,
        data: plaintext,
        nonce: 0,
        gasPrice: 1n,
      },
      pinned
    )
    const sends = calls.filter(
      ({ method }) => method === 'eth_sendRawTransaction'
    )
    expect(sends).toHaveLength(1)
    expect(sends[0].params?.[0]).toMatchObject({
      data: { message: { gasLimit: minimum, input: write } },
      signature: { signatureScheme: 'ml-dsa-65' },
    })
  } finally {
    encrypt.mockRestore()
  }
})

for (const [label, estimate, gas, write, twin, expected] of gasCases) {
  test(`ECDSA write gas ${expected} (${label}) adds 0 signature gas, estimate=${estimate}, explicit=${gas}`, async () => {
    const ecdsa = privateKeyToAccount(TEST_ECDSA_ACCOUNT_PRIVATE_KEY)
    const { client, calls } = await setup(estimate, ecdsa)
    const encrypt = spyOn(client, 'encrypt').mockImplementation(
      async (_data, metadata) =>
        metadata.seismicElements.signedRead ? twin : write
    )
    try {
      await sendShieldedTransaction(
        client as unknown as ShieldedSendClient,
        {
          chain: undefined,
          to: address,
          data: '0x313ce567',
          nonce: 0,
          gasPrice: 1n,
          gas,
        },
        pinned
      )
      const sends = calls.filter(
        ({ method }) => method === 'eth_sendRawTransaction'
      )
      expect(sends).toHaveLength(1)
      const submitted = sends[0].params?.[0] as {
        data: { message: { gasLimit: bigint; input: Hex; signedRead: boolean } }
        signature: Record<string, unknown>
      }
      expect(submitted.data.message).toMatchObject({
        gasLimit: gas ?? expected,
        input: write,
        signedRead: false,
      })
      expect(submitted.signature).not.toHaveProperty('signatureScheme')
      expect(submitted.signature).toHaveProperty('r')
      expect(submitted.signature).toHaveProperty('s')
      expect(submitted.signature).toHaveProperty('yParity')
    } finally {
      encrypt.mockRestore()
    }
  })
}
