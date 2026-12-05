/**
 * Thrown when an operation needs the client's ML-KEM-768 encryption context
 * but the node did not serve an ML-KEM-768 encapsulation key (e.g. a pre-PQ
 * node, which serves a 33-byte secp256k1 key).
 *
 * `createShieldedWalletClient` still succeeds against such a node, so
 * transparent operations keep working. Shielded writes, signed reads and the
 * encryption accessors throw this error when they are used. The SDK never
 * falls back to another key exchange.
 */
export class EncryptionUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EncryptionUnavailableError'
  }
}
