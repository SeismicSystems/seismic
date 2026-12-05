import type {
  Account,
  BaseError,
  Chain,
  SendTransactionParameters,
  SendTransactionRequest,
  SendTransactionReturnType,
  Transport,
} from 'viem'
import { parseAccount } from 'viem/accounts'
import {
  prepareTransactionRequest,
  sendRawTransaction,
  sendTransaction as viemSendTransaction,
} from 'viem/actions'
import { assertRequest, getAction, getTransactionError } from 'viem/utils'

import { isPqAccount } from '@sviem/accounts/pqAccount.ts'
import { isEncryptionAvailable } from '@sviem/actions/encryption.ts'
import { ShieldedWalletClient } from '@sviem/client.ts'
import { AccountNotFoundError } from '@sviem/error/account.ts'
import { TX_SIGNATURE_GAS, gasLimitFromTwinEstimate } from '@sviem/tx/gas.ts'
import type { GasPaymentOptions } from '@sviem/tx/gasPayment.ts'
import { assertAutoGasPayment } from '@sviem/tx/gasPayment.ts'
import { buildTxSeismicMetadata } from '@sviem/tx/metadata.ts'
import { estimateShieldedGas } from '@sviem/tx/sendShielded.ts'

/**
 * Executes the transparent transaction path for Seismic wallet clients.
 *
 * This is still an Ethereum-style send, but Seismic needs authenticated gas
 * estimation for some transactions. When the account is `local`, the client
 * estimates gas via a provisional Seismic (0x4a) transaction carrying the
 * same sender, to, value, and (encrypted) calldata, so the node simulates
 * execution with the real caller context.
 *
 * For `json-rpc` accounts, the SDK does not have the signing key locally, so
 * this falls back to viem's standard `sendTransaction` flow and its unsigned
 * gas-estimation behavior.
 *
 * The same fallback applies when the client has no encryption context (its
 * node did not serve an ML-KEM-768 key, e.g. a pre-PQ node): the provisional
 * Seismic transaction cannot be encrypted, and the SDK never encrypts with
 * anything else, so a transparent send only needs the node to accept the
 * standard transaction. Pass `gas` where an unsigned estimate is not enough.
 */
export async function sendTransparentTransaction<
  TChain extends Chain | undefined,
  TAccount extends Account,
  TChainOverride extends Chain | undefined = undefined,
>(
  client: ShieldedWalletClient<Transport, TChain, TAccount>,
  parameters: SendTransactionParameters<TChain, TAccount, TChainOverride> &
    GasPaymentOptions
): Promise<SendTransactionReturnType> {
  const { gasPayment, ...standardParameters } = parameters
  assertAutoGasPayment(gasPayment)
  const {
    account: account_ = client.account,
    chain = client.chain,
    accessList,
    authorizationList,
    blobs,
    data,
    gas,
    gasPrice,
    maxFeePerBlobGas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    nonce,
    value,
    ...rest
  } = standardParameters
  if (typeof account_ === 'undefined')
    throw new AccountNotFoundError({
      docsPath: '/docs/actions/wallet/sendTransaction',
    })
  const account = account_ ? parseAccount(account_) : null

  try {
    assertRequest(parameters)

    const to = await (async () => {
      if (parameters.to) return parameters.to
      return undefined
    })()

    // Only `local` accounts can do signed transparent gas estimation because
    // the SDK can produce a provisional signed raw transaction locally.
    // For `json-rpc` accounts (e.g. external wallets), we do not have the
    // private key in-process, so we currently fall back to viem's standard
    // unsigned `sendTransaction` behavior. Likewise without an encryption
    // context, which the provisional Seismic transaction below needs.
    if (account?.type !== 'local' || !isEncryptionAvailable(client)) {
      return await viemSendTransaction<
        TChain,
        TAccount,
        SendTransactionRequest<TChain, TChainOverride>,
        TChainOverride
      >(
        client,
        standardParameters as SendTransactionParameters<
          TChain,
          TAccount,
          TChainOverride
        >
      )
    }

    // Fill nonce / fees / type using viem, but intentionally skip viem's gas
    // estimation step. On Seismic, unsigned `eth_estimateGas` sanitizes caller
    // context (notably `from`, and for some request shapes related fields), so
    // unsigned estimation is not equivalent to the final authenticated tx.
    const request = await prepareTransactionRequest(client, {
      account,
      // Post-quantum accounts cannot sign legacy transactions: with `gasPrice`,
      // an access list makes viem pick EIP-2930 instead. ECDSA accounts support
      // all transaction types (including legacy), so leave `accessList` as passed.
      accessList: isPqAccount(account) ? (accessList ?? []) : accessList,
      authorizationList,
      blobs,
      chain,
      data,
      gasPrice,
      maxFeePerBlobGas,
      maxFeePerGas,
      maxPriorityFeePerGas,
      nonce,
      nonceManager: account.nonceManager,
      parameters: [
        'blobVersionedHashes',
        'chainId',
        'fees',
        'nonce',
        'type',
        'sidecars',
      ],
      value,
      ...rest,
      to,
    } as any)

    const serializer = chain?.serializers?.transaction

    // Estimate gas via a provisional Seismic (0x4a) transaction carrying the
    // same sender, to, value, and calldata (encrypted), so the node simulates
    // with authenticated caller context. The node's raw-bytes estimate path
    // only accepts Seismic envelopes (signed reads must carry
    // seismic_elements), so a signed *plain* tx is rejected there; unsigned
    // estimation is no substitute because the node strips `from` and `value`
    // from unsigned requests, which breaks payable and sender-dependent
    // calls. The node meters the twin's ciphertext, as it would in a block; the
    // final transparent transaction carries the plaintext calldata instead, so
    // the estimate is reconciled with those bytes below. Seismic ignores access
    // lists for both intrinsic gas and warming on the final transaction.
    const gasEstimate =
      gas ??
      (await (async () => {
        // signedRead: true makes the provisional tx a non-broadcastable
        // simulation: the consensus/pooled decoders reject signed reads as
        // state transitions, so an intercepted estimate payload cannot be
        // replayed via eth_sendRawTransaction. The gas result is unchanged
        // (the flag never reaches EVM execution); the final transparent tx
        // below is a separate standard transaction.
        const metadata = await buildTxSeismicMetadata(client, {
          account,
          nonce: request.nonce,
          to: to!,
          value,
          signedRead: true,
        })
        const encryptedData = await client.encrypt(data, metadata)
        const gasPrice_ = (request.gasPrice ??
          request.maxFeePerGas ??
          (await client.getGasPrice())) as bigint
        const estimate = await estimateShieldedGas(client, {
          encryptedData,
          metadata,
          gasPrice: gasPrice_,
          gasPayment: { type: 'auto' },
        })
        // The twin is signed by `client.account` (see `estimateShieldedGas`),
        // the transparent transaction by `account`.
        return gasLimitFromTwinEstimate({
          estimate,
          twin: {
            data: encryptedData,
            create: to == null,
            authorizations: 0,
            signatureGas: isPqAccount(client.account) ? TX_SIGNATURE_GAS : 0n,
          },
          actual: {
            data: data ?? '0x',
            create: to == null,
            authorizations: authorizationList?.length ?? 0,
            signatureGas: isPqAccount(account) ? TX_SIGNATURE_GAS : 0n,
          },
        })
      })())

    // Re-sign the final transparent transaction with the resolved gas limit
    // and submit it normally as a raw transaction.
    const serializedTransaction = await account.signTransaction(
      {
        ...request,
        gas: gasEstimate,
      },
      { serializer }
    )

    return await getAction(
      client,
      sendRawTransaction,
      'sendRawTransaction'
    )({
      serializedTransaction,
    })
  } catch (err) {
    throw getTransactionError(err as BaseError, {
      ...parameters,
      account,
      chain: parameters.chain || undefined,
    })
  }
}
