import type {
  Account,
  Chain,
  Client,
  Hex,
  Prettify,
  PublicActions,
  PublicClientConfig,
  PublicRpcSchema,
  RpcSchema,
  Transport,
  WalletActions,
} from 'viem'
import {
  bytesToHex,
  createClient,
  createPublicClient,
  hexToBytes,
  publicActions,
  walletActions,
} from 'viem'

import {
  EncryptionActions,
  encryptionActions,
  unavailableEncryptionActions,
} from '@sviem/actions/encryption.ts'
import type { ShieldedPublicActions } from '@sviem/actions/public.ts'
import { shieldedPublicActions } from '@sviem/actions/public.ts'
import type { ShieldedWalletActions } from '@sviem/actions/wallet.ts'
import { shieldedWalletActions } from '@sviem/actions/wallet.ts'
import { AesKeyDomain, deriveAesKey } from '@sviem/crypto/aes.ts'
import { TX_ENCAPSULATION_KEY_LENGTH, txKem } from '@sviem/crypto/pq.ts'
import { EncryptionUnavailableError } from '@sviem/error/encryption.ts'
import type {
  DepositContractPublicActions,
  DepositContractWalletActions,
} from '@sviem/extensions/depositContract.ts'
import {
  depositContractPublicActions,
  depositContractWalletActions,
} from '@sviem/extensions/depositContract.ts'
import type {
  SRC20PublicActions,
  SRC20WalletActions,
} from '@sviem/extensions/src20/src20Actions.ts'
import {
  src20PublicActions,
  src20WalletActions,
} from '@sviem/extensions/src20/src20Actions.ts'
import { seismicRpcSchema } from '@sviem/tx/seismicRpc.ts'

/**
 * This is the same as viem's public client, with a few notable differences:
 * - `getNativeBalance`: actual native funds via eth_getAccountInfo; ordinary getBalance returns a compatibility placeholder on updated reth
 * - `getTeePublicKey`: a new function specific to Seismic. It takes no parameters and returns a Promise that resolves to the network's public key
 * - `getStorageAt`: disabled; use contract reads rather than raw storage access
 * - `getTransaction` and full-block transactions: inherited viem actions use the chain's typed Seismic response formatters
 * - `deposit`: deposit into the deposit contract
 * - `getDepositRoot`: get the deposit root from the deposit contract
 * - `getDepositCount`: get the deposit count from the deposit contract
 * - `watchSRC20Events`: watch SRC20 events for the connected wallet
 * - `watchSRC20EventsWithKey`: watch SRC20 events with a viewing key
 */
export type ShieldedPublicClient<
  transport extends Transport = Transport,
  chain extends Chain | undefined = Chain | undefined,
  accountOrAddress extends Account | undefined = undefined,
  rpcSchema extends RpcSchema | undefined = undefined,
> = Prettify<
  Client<
    transport,
    chain,
    accountOrAddress,
    rpcSchema extends RpcSchema
      ? [...PublicRpcSchema, ...rpcSchema]
      : PublicRpcSchema,
    PublicActions<transport, chain> &
      ShieldedPublicActions &
      DepositContractPublicActions &
      SRC20PublicActions
  >
>

/**
 * This has the same API as viem's wallet client, with a few notable differences:
 * - All public RPC requests are called through the provided public client
 * - This client will encrypt the calldata of Seismic transactions
 * - Against a node that does not serve an ML-KEM-768 encapsulation key (a pre-PQ
 *   node) the client is still created: transparent reads and writes work, while
 *   everything that needs the encryption context (shielded writes, signed reads,
 *   `getEncryption`, `getEncapsulatedKey`, `encrypt`, `decrypt`) throws
 *   `EncryptionUnavailableError` when used. Transparent sends then estimate gas
 *   unsigned, as for `json-rpc` accounts. There is no fallback to ECDH.
 * - This exposes the following Seimsic-specific actions:
 *   - `getEncryption`: return the request AES key
 *   - `getEncapsulatedKey`: return the KEM ciphertext sent in every Seismic tx
 *   - `signedCall`: make an eth_call. The `data` parameter should already be encrypted
 *   - `sendShieldedTransaction`: send a Seismic transaction to the network. The `data` parameter should already be encrypted
 *   - `sendTransaction`: transparent transaction path. For `local` accounts, gas estimation is
 *     performed via a signed `eth_estimateGas` request; for `json-rpc` accounts, this currently
 *     falls back to viem's standard behavior.
 *   - `readContract`: smart read — auto-detects shielded params; uses signed read if shielded, transparent read otherwise
 *   - `sreadContract`: force shielded read — always uses signed read. This accepts optional
 *     `securityParams` advanced metadata overrides for deterministic tests/debugging,
 *     expiry control, and low-level Seismic interop.
 *   - `treadContract`: force transparent read — always uses unsigned read (from the zero address)
 *     and rejects `account`. Seismic zeroes out `from` on transparent `eth_call`,
 *     so this prevents silent bugs; use `sreadContract` for sender-aware reads.
 *   - `writeContract`: smart write — auto-detects shielded params; uses shielded write if shielded, transparent write otherwise
 *     Transparent writes inherit the `sendTransaction` behavior above, so `local` accounts also
 *     use signed `eth_estimateGas` there.
 *   - `swriteContract`: force shielded write — always encrypts calldata via seismic transaction.
 *     This accepts optional `securityParams` advanced metadata overrides.
 *   - `twriteContract`: force transparent write — executes via standard ethereum transaction and
 *     also inherits signed `eth_estimateGas` for `local` accounts
 *   - `dwriteContract`: send + inspect write — sends a real shielded tx and returns the submitted
 *     `txHash` together with plaintext and shielded tx views for debugging. This also accepts
 *     optional `securityParams` advanced metadata overrides.
 *   - `deposit`: deposit into the deposit contract. This currently uses the transparent
 *     `writeContract` path, so it inherits the same estimateGas behavior.
 *   - `deployContract`: deploys with a transparent transaction sent through the `sendTransaction`
 *     path above, so `local` accounts also use signed `eth_estimateGas` there.
 *   - `watchSRC20Events`: watch SRC20 events for the connected wallet
 */
export type ShieldedWalletClient<
  transport extends Transport = Transport,
  chain extends Chain | undefined = Chain | undefined,
  account extends Account = Account,
  TRpcSchema extends RpcSchema | undefined = undefined,
> = Client<
  transport,
  chain,
  account,
  RpcSchema,
  PublicActions<transport, chain, account> &
    WalletActions<chain, account> &
    EncryptionActions &
    ShieldedPublicActions<TRpcSchema> &
    ShieldedWalletActions<chain, account> &
    DepositContractPublicActions &
    DepositContractWalletActions &
    SRC20WalletActions
>

type SeismicClients<
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
> = {
  public: ShieldedPublicClient<TTransport, TChain, undefined>
  wallet: ShieldedWalletClient<TTransport, TChain, TAccount>
}

/**
 * @ignore
 * @extends {PublicClientConfig<Transport, Chain>}
 * @property publicClient (optional) - The public client used to serve non-signing requests
 */
export type GetSeismicClientsParameters<
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
> = PublicClientConfig<TTransport, TChain> & {
  account: TAccount
  publicClient?: ShieldedPublicClient<TTransport, TChain, undefined>
}

/**
 * Encapsulates a fresh secret to the network's key and returns
 * direction-separated AES traffic keys derived from it.
 *
 * @param networkPk - The network's encapsulation key (`getTeePublicKey`)
 * @throws {EncryptionUnavailableError} if `networkPk` is not an ML-KEM-768
 *   encapsulation key (e.g. the 33-byte secp256k1 key of a pre-PQ node)
 * @returns {Object} An object with 3 fields:
 *   - `aesKey` (string) - The request AES key used to encrypt calldata
 *   - `responseAesKey` (string) - The response AES key used to decrypt signed-read results
 *   - `encapsulatedKey` (string) - The KEM ciphertext the network decapsulates to the same secret
 */
export const getEncryption = (
  networkPk: string
): {
  aesKey: Hex
  responseAesKey: Hex
  encapsulatedKey: Hex
} => {
  const encapsulationKey = hexToBytes(`0x${networkPk.replace(/^0x/, '')}`)
  if (encapsulationKey.length !== TX_ENCAPSULATION_KEY_LENGTH) {
    // e.g. a pre-PQ node returns a 33-byte compressed secp256k1 key.
    throw new EncryptionUnavailableError(
      `node is not ML-KEM-768 enabled (got ${encapsulationKey.length}-byte TEE key, expected ${TX_ENCAPSULATION_KEY_LENGTH})`
    )
  }
  const { cipherText, sharedSecret } = txKem.encapsulate(encapsulationKey)
  const secret = bytesToHex(sharedSecret).slice(2)
  return {
    aesKey: deriveAesKey(secret, AesKeyDomain.TxRequest),
    responseAesKey: deriveAesKey(secret, AesKeyDomain.TxResponse),
    encapsulatedKey: bytesToHex(cipherText),
  }
}

/**
 * Creates a public client for the Seismic network.
 *
 * @param parameters {@link https://viem.sh/docs/clients/public.html#parameters PublicClientConfig}: The same parameters passed into viem's {@link https://viem.sh/docs/clients/public.html | createPublicClient}. Two common args are:
 *   - `chain` ({@link Chain} | undefined) - The chain configuration to target (e.g., `seismicTestnet`).
 *   - `transport` ({@link Transport}) - The transport layer to use (e.g., an HTTP transport).
 *
 * @returns {ShieldedPublicClient<transport, chain, undefined, rpcSchema>}
 *
 * @example
 * ```typescript
 * import { http } from 'viem'
 * import { seismicTestnet, createShieldedPublicClient } from 'seismic-viem'
 *
 * const client = await createShieldedPublicClient({
 *   transport: http(),
 *   chain: seismicChain,
 * });
 *
 * const teePublicKey = await client.getTeePublicKey();
 * ```
 */
export const createShieldedPublicClient = <
  transport extends Transport,
  chain extends Chain | undefined = undefined,
  rpcSchema extends RpcSchema | undefined = undefined,
>(
  parameters: PublicClientConfig<transport, chain>
): ShieldedPublicClient<transport, chain, undefined, rpcSchema> => {
  const viemPublicClient = createPublicClient<
    transport,
    chain,
    undefined,
    rpcSchema
  >(parameters) as ShieldedPublicClient<transport, chain, undefined, rpcSchema>
  return (
    viemPublicClient
      .extend(shieldedPublicActions as any)
      // @ts-ignore
      .extend(depositContractPublicActions as any)
      // @ts-ignore
      .extend(src20PublicActions as any)
  )
}

export const getSeismicClients = async <
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
>({
  chain,
  transport,
  account,
  publicClient,
  cacheTime,
  pollingInterval,
}: GetSeismicClientsParameters<TTransport, TChain, TAccount>): Promise<
  SeismicClients<TTransport, TChain, TAccount>
> => {
  const pubClient: ShieldedPublicClient<TTransport, TChain, undefined> =
    publicClient ??
    (await createShieldedPublicClient<TTransport, TChain>({
      chain,
      transport,
      cacheTime,
      pollingInterval,
    }))

  // Fetched eagerly: the encryption accessors are synchronous, and a node
  // that cannot be reached (or does not answer this RPC) should fail here.
  const networkPublicKey = await pubClient.getTeePublicKey()
  // A node that answers with a key that is not an ML-KEM-768 encapsulation key
  // (a pre-PQ node) cannot take shielded calldata, but transparent operations
  // need no encryption. Keep the client usable and raise the error from the
  // operations that do need it. Never fall back to another key exchange.
  const encryption = ((): EncryptionActions => {
    try {
      const { aesKey, responseAesKey, encapsulatedKey } =
        getEncryption(networkPublicKey)
      return encryptionActions(aesKey, responseAesKey, encapsulatedKey)
    } catch (err) {
      if (err instanceof EncryptionUnavailableError)
        return unavailableEncryptionActions(err)
      throw err
    }
  })()

  // waitForTransactionReceipt and friends run on pubClient (see the
  // publicActions extension below), but polling-driven actions bound to the
  // wallet client itself read its own pollingInterval — set both.
  const wallet = createClient({
    account,
    chain,
    transport,
    rpcSchema: seismicRpcSchema,
    cacheTime,
    pollingInterval,
  })
    .extend(walletActions)
    // @ts-ignore
    .extend(() => publicActions(pubClient))
    // @ts-ignore
    .extend(() => encryption)
    // @ts-ignore
    .extend(() => shieldedPublicActions(pubClient))
    // @ts-ignore
    .extend(shieldedWalletActions)
    // @ts-ignore
    .extend(depositContractWalletActions as any)
    // @ts-ignore
    .extend(src20WalletActions as any)
  return {
    public: pubClient,
    wallet,
  }
}

/**
 * Creates a wallet client to perform reads & writes on the Seismic network
 *
 * @param {GetSeismicClientsParameters} parameters - The configuration object.
 *   - `chain` ({@link Chain} | undefined) - The chain configuration to target (e.g., `seismicTestnet`).
 *   - `transport` ({@link Transport}) - The transport layer to use (e.g., an HTTP transport).
 *   - `account` ({@link Account}) - The account to use for wallet operations — post-quantum accounts (`privateKeyToPqAccount`, `mnemonicToPqAccount`) are recommended; standard viem ECDSA accounts (`privateKeyToAccount`, `mnemonicToAccount`, JSON-RPC wallets) are also supported.
 *   - `publicClient` (object, optional) - An optional public client instance for additional network interactions.
 *
 * @returns {Promise<ShieldedWalletClient>} A promise that resolves to a shielded wallet client instance.
 * It rejects if the node's TEE key cannot be fetched. A node that serves a key
 * that is not an ML-KEM-768 encapsulation key does not reject: see
 * {@link ShieldedWalletClient} and `isEncryptionAvailable`.
 *
 * @example
 * ```typescript
 * import { http } from 'viem'
 * import {
 *   seismicTestnet,
 *   createShieldedWalletClient,
 *   privateKeyToPqAccount,
 * } from 'seismic-viem'
 *
 * const walletClient = await createShieldedWalletClient({
 *   chain: seismicTestnet,
 *   transport: http(),
 *   account: privateKeyToPqAccount('0x0123...')
 * });
 *
 * // Perform wallet operations
 * const result = await walletClient.writeContract({
 *   address: '0x1234...',
 *   data: '0xdeadbeef...',
 * });
 *
 * // Access shielded-specific actions
 * const { aesKey } = walletClient.getEncryption();
 * console.info('AES Key:', aesKey);
 * ```
 */
export const createShieldedWalletClient = async <
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
>(
  parameters: GetSeismicClientsParameters<TTransport, TChain, TAccount>
): Promise<ShieldedWalletClient<TTransport, TChain, TAccount>> => {
  const clients = await getSeismicClients(parameters)
  return clients.wallet
}
