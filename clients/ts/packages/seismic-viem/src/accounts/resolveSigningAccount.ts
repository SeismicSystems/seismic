import type { Account, Address } from 'viem'
import { parseAccount } from 'viem/accounts'

/** Reuse the configured signer when a caller identifies it by address. */
export function resolveSigningAccount(
  account: Account | Address,
  configured: Account | undefined
): Account {
  if (
    typeof account === 'string' &&
    configured &&
    account.toLowerCase() === configured.address.toLowerCase()
  ) {
    return configured
  }
  return parseAccount(account)
}
