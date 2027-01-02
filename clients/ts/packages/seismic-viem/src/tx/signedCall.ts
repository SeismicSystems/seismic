import type {
  Account,
  Address,
  BlockTag,
  CallParameters,
  CallReturnType,
  Chain,
  ExactPartial,
  Hex,
  RpcSchema,
  SendTransactionParameters,
  Transport,
  UnionOmit,
} from 'viem'
import {
  BaseError,
  assertRequest,
  hexToNumber,
  numberToHex,
  offchainLookup,
  offchainLookupSignature,
} from 'viem'
import { prepareTransactionRequest } from 'viem/actions'
import { extract, getCallError, parseAccount } from 'viem/utils'

import { ShieldedWalletClient } from '@sviem/client.ts'
import { EncryptionUnavailableError } from '@sviem/error/encryption.ts'
import { SignedCallError } from '@sviem/error/signedCall.ts'
import { normalizeGasPayment } from '@sviem/tx/gasPayment.ts'
import type { TxSeismicMetadata } from '@sviem/tx/metadata.ts'
import { buildTxSeismicMetadata } from '@sviem/tx/metadata.ts'
import { decryptRevertError } from '@sviem/tx/revertDecrypt.ts'
import {
  type SeismicSecurityParams,
  type SeismicTxExtras,
  type SeismicTxSerializer,
  type TransactionSerializableSeismic,
  serializeSeismicTransaction,
} from '@sviem/tx/seismicTx.ts'
import { signSeismicTxTypedData } from '@sviem/tx/signSeismicTypedData.ts'
import { getRevertErrorData } from '@sviem/viem-internal/call.ts'
import type { ErrorType } from '@sviem/viem-internal/error.ts'

const doSignedCall = async <
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
  TRpcSchema extends RpcSchema | undefined = undefined,
>(
  client: ShieldedWalletClient<TTransport, TChain, TAccount, TRpcSchema>,
  seismicTx: TransactionSerializableSeismic,
  { block }: { block: Hex | BlockTag }
) => {
  if (client.account?.type === 'json-rpc' || client.account?.type === 'local') {
    // sign typed data and then send the typedData and signature to the node
    const { typedData, signature } = await signSeismicTxTypedData(
      client,
      seismicTx
    )
    // @ts-ignore
    const response: Hex = await client.publicRequest({
      method: 'eth_call',
      params: [{ data: typedData, signature }, block],
    })
    return response
  }

  // otherwise, locally sign a normal seismic tx
  // and send it to the node as raw tx bytes
  const serializedTransaction = await client.account!
    .signTransaction!<SeismicTxSerializer>(seismicTx, {
    serializer: serializeSeismicTransaction,
  })

  const response: Hex = await client.request({
    method: 'eth_call',
    params: [serializedTransaction, block],
  })
  return response
}

/**
 * @ignore
 * Represents the parameters for a signed call operation on a blockchain.
 *
 * This type extends the base `CallParameters` type, plus `SeismicTxExtras`. The nonce must also be provided.
 *
 * @template chain - The blockchain chain type (extends `Chain` or `undefined`).
 *
 * @type {SignedCallParameters} - A combination of:
 * - `CallParameters<chain>`: The standard parameters for a blockchain call.
 *
 * @example
 * ```typescript
 * const parameters: SignedCallParameters<MyChain> = {
 *   account: { address: '0x1234...' },
 *   to: '0x5678...',
 *   data: '0xdeadbeef...',
 *   value: 1000n,
 *   gas: 21000n,
 *   data: '0xabcdef123456...',
 * };
 *
 * const result = await signedCall(parameters);
 * console.log('Call result:', result);
 * ```
 */
export type SignedCallParameters<chain extends Chain | undefined> = UnionOmit<
  CallParameters<chain>,
  'type'
> &
  SeismicTxExtras

/**
 * @ignore
 * Represents a signed call operation on a blockchain.
 *
 * A signed call is used to securely interact with blockchain functions that require
 * authentication, such as contract calls or transactions.
 *
 * @template chain - The blockchain chain type (extends `Chain` or `undefined`).
 *
 * @param args - The parameters for the signed call, including details such as:
 * - The blockchain account to use for signing.
 * - The contract address, method, and parameters.
 * - Additional transaction-related options (e.g., gas, value).
 * @param securityParams - Optional advanced Seismic metadata overrides. Most
 * callers should omit these; they are mainly useful for deterministic
 * tests/debugging, explicit expiry control, and low-level interop.
 *
 * @returns {Promise<CallReturnType>} A promise that resolves to the result of the signed call,
 * including any data returned by the contract or transaction.
 *
 * @example
 * ```typescript
 * const signedCall: SignedCall<MyChain> = async (args) => {
 *   const result = await performSignedCall(args);
 *   return result;
 * };
 *
 * const result = await signedCall({
 *   account: { address: '0x1234...' },
 *   to: '0x5678...',
 *   data: '0xdeadbeef...',
 *   value: 1000n,
 *   gas: 21000n,
 * });
 * console.log('Call result:', result);
 * ```
 */
export type SignedCall<chain extends Chain | undefined> = (
  args: SignedCallParameters<chain>,
  securityParams?: SeismicSecurityParams
) => Promise<CallReturnType>

const prepareAccount = (
  paramsAccount: Account | Address,
  clientAccount: Account | undefined
): Account => {
  const account = parseAccount(paramsAccount)
  if (
    clientAccount &&
    account.address.toLowerCase() === clientAccount.address.toLowerCase()
  ) {
    // if they put in an address, and it matches their local account,
    // then we should use their local account because they can sign for it right here
    return clientAccount
  }
  // if not, they will have their JSON-RPC account sign,
  // meaning they will use messageVersion = 2 for signed reads
  return account
}

/**
 * Executes a signed Ethereum call on the Seismic network.
 *
 * This function validates the provided parameters, constructs a Seismic
 * transaction-shaped request, encrypts the calldata, and signs the request with
 * the client's account before sending it to `eth_call`.
 *
 * @template chain - The type of the blockchain chain (extends `Chain` or `undefined`).
 *
 * @param client - {@link ShieldedPublicClient}
 * @param args - {@link SignedCallParameters}
 * @param securityParams - Optional advanced Seismic metadata overrides. Most
 * callers should omit these; they are mainly useful for deterministic
 * tests/debugging, explicit expiry control, and low-level interop.
 *
 * @returns A promise that resolves to the result of the call, including any returned data.
 *
 * @throws {BaseError} If the request is invalid or missing required fields.
 * @throws {SignedCallError} If the client cannot sign for the specified address.
 *
 * @remarks
 * - If `data` is provided, it should be encrypted with the AES key generated by the client's encryption key and server's public key.
 * - Signed calls use Seismic metadata with `signedRead: true`.
 * - `local` and `json-rpc` accounts use the typed-data signing flow; other account types sign a serialized Seismic transaction directly.
 * - The function supports off-chain lookups (CCIP-Read) if enabled on the client.
 * - TODO: deployless signed calls via `code` / `factory` / `factoryData` are not currently supported by this path.
 *
 * @example
 * ```typescript
 * const result = await signedCall(client, {
 *   to: '0x1234...',
 *   data: '0xabcdef...',
 * });
 * console.log(result.data);
 * ```
 */
export async function signedCall<
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
>(
  client: ShieldedWalletClient<TTransport, TChain, TAccount>,
  args: SignedCallParameters<TChain>,
  {
    blocksWindow,
    encryptionNonce,
    recentBlockHash,
    expiresAtBlock,
  }: SeismicSecurityParams = {}
): Promise<CallReturnType> {
  const {
    account: account_ = client.account,
    blockNumber,
    blockTag = 'latest',
    accessList,
    blobs,
    data: plaintextCalldata,
    gas = 30_000_000,
    gasPrice,
    gasPayment,
    maxFeePerBlobGas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    nonce: nonce_,
    to,
    value,
    stateOverride,
    ...rest
  } = args

  const account = prepareAccount(account_, client.account)
  if (!to) {
    throw new BaseError("Signed calls must set 'to' address")
  }

  // Hoisted so the catch block can decrypt signed-read revert data with the
  // same metadata (AES key + AAD) that encrypted the request.
  let metadata: TxSeismicMetadata | undefined

  try {
    const assertRequestParams = {
      account,
      gasPrice,
      maxFeePerGas,
      maxPriorityFeePerGas,
      to: args.to,
    } as ExactPartial<SendTransactionParameters>
    assertRequest(assertRequestParams)

    const block =
      blockNumber !== undefined ? numberToHex(blockNumber) : blockTag

    const chainFormat = client.chain?.formatters?.transactionRequest?.format

    const fromAddress = account?.address
    if (!fromAddress) {
      throw new SignedCallError({
        // TODO: link this
        // docsPath: 'docs/actions/public/signedCall',
        reason: 'Invoked signedCall without an address',
      })
    }
    if (fromAddress.toLowerCase() !== client.account?.address.toLowerCase()) {
      throw new SignedCallError({
        // TODO: link this
        // docsPath: 'docs/actions/public/signedCall',
        reason: `Client cannot sign for address ${fromAddress}`,
      })
    }

    // Signed calls may validate the nonce against the selected block's state.
    // Resolve it before encryption so the AEAD metadata and signature agree.
    // Use the encoded selector directly: viem 2.23's getTransactionCount
    // treats blockNumber: 0n as falsy and would query latest instead.
    const nonce =
      nonce_ ??
      hexToNumber(
        await client.request({
          method: 'eth_getTransactionCount',
          params: [fromAddress, block],
        })
      )

    // nonce and value are part of the AEAD metadata, so the values bound
    // here must be the ones that end up in the signed request below.
    metadata = await buildTxSeismicMetadata(client, {
      account,
      nonce,
      to: to!,
      value,
      blocksWindow,
      encryptionNonce,
      recentBlockHash,
      expiresAtBlock,
      signedRead: true,
    })
    const encryptedCalldata = await client.encrypt(plaintextCalldata, metadata)

    const request = {
      // Pick out extra data that might exist on the chain's transaction request type.
      ...extract(
        { ...rest, ...metadata.seismicElements, type: 'seismic' },
        { format: chainFormat }
      ),
      from: fromAddress,
      accessList,
      blobs,
      data: encryptedCalldata,
      gas,
      gasPrice,
      maxFeePerBlobGas,
      maxFeePerGas,
      maxPriorityFeePerGas,
      nonce: metadata.legacyFields.nonce,
      to,
      value: metadata.legacyFields.value,
      // prepareTransactionRequest will fill the required fields using legacy spec
      type: 'legacy',
    } as any

    // TODO: decide if we ever want to add multicall support
    /*
    const rpcStateOverride = serializeStateOverride(stateOverride)
    if (batch && shouldPerformMulticall({ request }) && !rpcStateOverride) {
      try {
        return await scheduleMulticall(client, {
          ...request,
          blockNumber,
          blockTag,
        } as unknown as ScheduleMulticallParameters<TChain>)
      } catch (err) {
        if (
          !(err instanceof ClientChainNotConfiguredError) &&
          !(err instanceof ChainDoesNotSupportContract)
        )
          throw err
      }
    }
    */

    const preparedTx = await prepareTransactionRequest(client, request)
    // @ts-ignore
    const seismicTx: TransactionSerializableSeismic = {
      ...preparedTx,
      gasPayment: normalizeGasPayment(gasPayment),
      type: 'seismic',
    }

    const response = await doSignedCall(client, seismicTx, { block })
    const decryptedResponse = await client.decrypt(response, metadata)
    return { data: decryptedResponse }
  } catch (rawErr) {
    if (rawErr instanceof EncryptionUnavailableError) throw rawErr
    // The node encrypts signed-read revert output under the caller's key;
    // restore the plaintext so revert reasons decode as usual downstream.
    const err = await decryptRevertError(client, rawErr, metadata)
    const data = getRevertErrorData(err)

    // Check for CCIP-Read offchain lookup signature.
    if (
      client.ccipRead !== false &&
      data?.slice(0, 10) === offchainLookupSignature &&
      to
    )
      return { data: await offchainLookup(client, { data, to }) }

    throw getCallError(err as ErrorType, {
      account,
      chain: client.chain,
      data,
      gas: gas !== undefined ? BigInt(gas) : undefined,
      maxFeePerGas,
      maxPriorityFeePerGas,
      nonce: nonce_,
      to,
      value,
      stateOverride,
    })
  }
}
