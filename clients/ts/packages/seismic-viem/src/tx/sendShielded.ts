import type {
  Account,
  BaseError,
  Chain,
  ExactPartial,
  Hex,
  SendTransactionParameters,
  Transport,
} from 'viem'
import { parseAccount } from 'viem/accounts'
import { prepareTransactionRequest, sendRawTransaction } from 'viem/actions'
import type { AuthorizationList, SignedAuthorization } from 'viem/experimental'
import { assertRequest, getAction, getTransactionError } from 'viem/utils'

import { isPqAccount } from '@sviem/accounts/pqAccount.ts'
import { ShieldedWalletClient } from '@sviem/client.ts'
import {
  AccountNotFoundError,
  AccountTypeNotSupportedError,
} from '@sviem/error/account.ts'
import { EncryptionUnavailableError } from '@sviem/error/encryption.ts'
import { TX_SIGNATURE_GAS, gasLimitFromTwinEstimate } from '@sviem/tx/gas.ts'
import type { GasPayment } from '@sviem/tx/gasPayment.ts'
import { normalizeGasPayment } from '@sviem/tx/gasPayment.ts'
import {
  type TxSeismicMetadata,
  buildTxSeismicMetadata,
} from '@sviem/tx/metadata.ts'
import { decryptRevertError } from '@sviem/tx/revertDecrypt.ts'
import type {
  SeismicSecurityParams,
  TransactionSerializableSeismic,
} from '@sviem/tx/seismicTx.ts'
import { serializeSeismicTransaction } from '@sviem/tx/seismicTx.ts'
import {
  TYPED_DATA_MESSAGE_VERSION,
  signSeismicTxTypedData,
} from '@sviem/tx/signSeismicTypedData.ts'
import type {
  SendSeismicTransactionParameters,
  SendSeismicTransactionRequest,
  SendSeismicTransactionReturnType,
} from '@sviem/tx/types.ts'

/** Build the same signed envelope for a write or its estimation twin. */
async function signRequest<
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
>(
  client: ShieldedWalletClient<TTransport, TChain, TAccount>,
  tx: TransactionSerializableSeismic,
  account: Account
) {
  if (tx.messageVersion !== TYPED_DATA_MESSAGE_VERSION) {
    const payload = await account.signTransaction!(tx, {
      serializer: serializeSeismicTransaction,
    })
    return {
      payload,
      signatureGas: isPqAccount(account) ? TX_SIGNATURE_GAS : 0n,
    }
  }
  const { typedData, signature } = await signSeismicTxTypedData(
    client,
    tx,
    account
  )
  // The typed message contains only the hash of the authorization list.
  // Send signed EIP-2718 bytes to carry its tuples to the node.
  if (tx.authorizationList?.length && 'r' in signature) {
    const payload = serializeSeismicTransaction(tx, {
      r: signature.r,
      s: signature.s,
      yParity: Number(signature.yParity) as 0 | 1,
    })
    return { payload, signatureGas: 0n }
  }
  return {
    payload: { data: typedData, signature },
    signatureGas: 'signatureScheme' in signature ? TX_SIGNATURE_GAS : 0n,
  }
}

/**
 * Sends a shielded transaction on the Seismic network.
 *
 * This function facilitates sending a transaction that includes shielded inputs such as blobs,
 * authorization lists, and encrypted calldata. The transaction is prepared, signed, and
 * submitted to the network based on the provided parameters.
 *
 * @template TChain - The type of the blockchain chain (extends `Chain` or `undefined`).
 * @template TAccount - The type of the account (extends `Account` or `undefined`).
 * @template TRequest - The specific request type for the transaction.
 * @template TChainOverride - The type of the chain override (extends `Chain` or `undefined`).
 *
 * @param client - The client instance used to execute the transaction, including chain, account,
 * and transport configurations.
 * @param parameters - The transaction parameters, including gas, value, blobs, and other details.
 * @param securityParams - Optional advanced Seismic metadata overrides. Most
 * callers should omit these; they are mainly useful for deterministic
 * tests/debugging, explicit expiry control, and low-level interop.
 *
 * @returns A promise that resolves to the result of the shielded transaction submission.
 *
 * @throws {AccountNotFoundError} If no account is provided in the client or parameters.
 * @throws {AccountTypeNotSupportedError} If the account type is unsupported for shielded transactions.
 * @throws {Error} If the `data` is invalid or missing.
 *
 * @remarks
 * - Supports various account types, including `json-rpc` and `local`.
 * - Requires a valid `data` in hexadecimal format.
 * - Throws specific errors for unsupported account types or missing account configurations.
 * - Uses the `sendRawTransaction` method for final transaction submission.
 *
 * @example
 * ```typescript
 * const result = await sendShieldedTransaction(client, {
 *   account: { address: '0x1234...' },
 *   chain: seismicChain,
 *   data: '0xabcdef...',
 *   value: 1000n,
 *   gas: 21000n,
 * });
 * console.log('Transaction hash:', result.hash);
 * ```
 */
export async function sendShieldedTransaction<
  TChain extends Chain | undefined,
  TAccount extends Account,
  const TRequest extends SendSeismicTransactionRequest<TChain, TChainOverride>,
  TChainOverride extends Chain | undefined = undefined,
>(
  client: ShieldedWalletClient<Transport, TChain, TAccount>,
  parameters: SendSeismicTransactionParameters<
    TChain,
    TAccount,
    TChainOverride,
    TRequest
  >,
  {
    blocksWindow,
    encryptionNonce,
    recentBlockHash,
    expiresAtBlock,
  }: SeismicSecurityParams = {}
): Promise<SendSeismicTransactionReturnType> {
  const {
    account: account_ = client.account,
    chain = client.chain,
    accessList,
    authorizationList,
    blobs,
    data: plaintextCalldata,
    gas,
    gasPrice,
    gasPayment: gasPayment_,
    maxFeePerBlobGas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    nonce,
    value,
    ...rest
  } = parameters
  if (typeof account_ === 'undefined')
    throw new AccountNotFoundError({
      // TODO: link this
      // docsPath: '/docs/actions/wallet/sendSeismicTransaction',
    })
  // A bare address matching the configured local signer can be signed locally.
  const account =
    typeof account_ === 'string' &&
    account_.toLowerCase() === client.account.address.toLowerCase()
      ? client.account
      : account_ && parseAccount(account_)
  if (account === null) {
    throw new Error(`Account must not be null to send a Seismic transaction`)
  }

  const gasPayment = normalizeGasPayment(gasPayment_)
  try {
    const assertRequestParams = {
      account,
      gasPrice,
      maxFeePerGas,
      maxPriorityFeePerGas,
      to: parameters.to,
    } as ExactPartial<SendTransactionParameters>
    assertRequest(assertRequestParams)

    const to = await (async () => {
      if (parameters.to) return parameters.to
      return undefined
    })()

    if (
      account === null ||
      account?.type === 'local' ||
      account?.type === 'json-rpc'
    ) {
      const metadata = await buildTxSeismicMetadata(client, {
        account: account_,
        nonce,
        to: to!,
        value,
        blocksWindow,
        signedRead: false,
        encryptionNonce,
        recentBlockHash,
        expiresAtBlock,
      })
      const encryptedCalldata = await client.encrypt(
        plaintextCalldata,
        metadata
      )

      // Resolve gas price: prefer user-supplied values, then fetch from chain.
      // Seismic txs use legacy-style gasPrice, so if viem fills EIP-1559
      // fields we use maxFeePerGas as gasPrice (it includes headroom).
      const resolvedGasPrice =
        gasPrice ?? maxFeePerGas ?? (await client.getGasPrice())

      // When gas is not provided, sign a temporary tx and send it to
      // eth_estimateGas so the node can authenticate the sender.
      // This prevents caller-spoofing against msg.sender-gated state.
      //
      // Estimate with a non-broadcastable signed-read twin: a separate
      // signedRead=true metadata (with a fresh encryptionNonce to avoid
      // AES-GCM nonce reuse against the write) re-encrypts the calldata for
      // the estimate only. The consensus/pooled decoders reject signed reads
      // as state transitions, so an intercepted estimate payload cannot be
      // replayed via eth_sendRawTransaction. The final tx below is still built
      // from `metadata`/`encryptedCalldata` (signedRead=false), unchanged.
      const resolvedGas =
        gas ??
        (await (async () => {
          const estimateMetadata = await buildTxSeismicMetadata(client, {
            account: account_,
            nonce,
            to: to!,
            value,
            blocksWindow,
            signedRead: true,
            recentBlockHash,
            expiresAtBlock,
          })
          const estimateEncryptedCalldata = await client.encrypt(
            plaintextCalldata,
            estimateMetadata
          )
          const { estimate, signatureGas } = await estimateShieldedGas(client, {
            account,
            authorizationList,
            encryptedData: estimateEncryptedCalldata,
            metadata: estimateMetadata,
            gasPrice: resolvedGasPrice,
            gasPayment,
          })
          // The node metered the twin's ciphertext; the write carries its own
          // (already final: the gas limit is not part of the AAD).
          return gasLimitFromTwinEstimate({
            estimate,
            twin: {
              data: estimateEncryptedCalldata,
              create: to == null,
              authorizations: authorizationList?.length ?? 0,
              signatureGas,
            },
            actual: {
              data: encryptedCalldata,
              create: to == null,
              authorizations: authorizationList?.length ?? 0,
              signatureGas,
            },
          })
        })())

      // Fill remaining fee fields via prepareTransactionRequest.
      // Gas is already resolved so viem won't call eth_estimateGas.
      const prepRequest = {
        accessList,
        authorizationList,
        blobs,
        chainId: metadata.legacyFields.chainId,
        data: encryptedCalldata,
        account,
        from: account.address,
        gas: resolvedGas,
        gasPrice,
        maxFeePerBlobGas,
        maxFeePerGas,
        maxPriorityFeePerGas,
        nonce: metadata.legacyFields.nonce,
        to,
        value,
        ...rest,
      } as any

      const viemPreparedTx = (await prepareTransactionRequest(
        client,
        prepRequest
      )) as Record<string, unknown>

      const preparedTx = {
        ...viemPreparedTx,
        ...metadata.seismicElements,
        data: encryptedCalldata,
        gasPrice: resolvedGasPrice,
        gasPayment,
        type: 'seismic',
      } as TransactionSerializableSeismic

      const { payload } = await signRequest(client, preparedTx, account)
      return await getAction(
        client,
        sendRawTransaction,
        'sendRawTransaction'
      )({
        // @ts-ignore viem's base RPC schema types only the standard raw-hex form.
        serializedTransaction: payload,
      })
    }

    if (account?.type === 'smart')
      throw new AccountTypeNotSupportedError({
        metaMessages: ['Consider using the sendUserOperation Action instead.'],
        docsPath: '/docs/actions/bundler/sendUserOperation',
        type: 'smart',
      })

    throw new AccountTypeNotSupportedError({
      docsPath: '/docs/actions/wallet/sendSeismicTransaction',
      type: (account as any)?.type,
    })
  } catch (err) {
    if (
      err instanceof AccountTypeNotSupportedError ||
      err instanceof EncryptionUnavailableError
    )
      throw err
    throw getTransactionError(err as BaseError, {
      ...parameters,
      account,
      chain: chain || undefined,
      // not correct, but not used
      type: 'legacy',
    })
  }
}

/**
 * Signs a temporary shielded transaction and sends it to `eth_estimateGas`
 * so the node can authenticate the sender during simulation.
 */
export async function estimateShieldedGas<
  TTransport extends Transport,
  TChain extends Chain | undefined,
  TAccount extends Account,
>(
  client: ShieldedWalletClient<TTransport, TChain, TAccount>,
  {
    account,
    authorizationList,
    encryptedData,
    metadata,
    gasPrice,
    gasPayment,
  }: {
    account: Account
    authorizationList?: AuthorizationList
    encryptedData: Hex
    metadata: TxSeismicMetadata
    gasPrice: bigint
    gasPayment?: GasPayment
  }
): Promise<{ estimate: bigint; signatureGas: bigint }> {
  const block = await client.getBlock({ blockTag: 'latest' })
  const blockGasLimit = block.gasLimit

  if (
    authorizationList &&
    !authorizationList.every(
      (auth): auth is SignedAuthorization =>
        auth.r !== undefined &&
        auth.s !== undefined &&
        (auth.yParity !== undefined || auth.v !== undefined)
    )
  )
    throw new Error('Seismic transactions require signed authorizations')

  const tempTx: TransactionSerializableSeismic = {
    authorizationList,
    type: 'seismic',
    chainId: metadata.legacyFields.chainId,
    nonce: metadata.legacyFields.nonce,
    gasPrice,
    gas: blockGasLimit,
    gasPayment: normalizeGasPayment(gasPayment),
    to: metadata.legacyFields.to ?? null,
    value: metadata.legacyFields.value,
    data: encryptedData,
    ...metadata.seismicElements,
  }

  try {
    const { payload, signatureGas } = await signRequest(client, tempTx, account)
    const response: Hex = await client.request({
      method: 'eth_estimateGas',
      params: [payload],
    })
    return { estimate: BigInt(response), signatureGas }
  } catch (err) {
    // The node encrypts the revert output of a reverting signed estimate
    // under the caller's key; restore the plaintext so revert reasons
    // decode as usual downstream.
    throw await decryptRevertError(client, err, metadata)
  }
}
