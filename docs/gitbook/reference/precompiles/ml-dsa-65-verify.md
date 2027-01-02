---
icon: signature
---

# ML-DSA-65 Verify (`0x70`)

Use `ml_dsa_65_verify(signature, digest, expectedSigner)` to check that a specific Seismic account signed a digest. It verifies the ML-DSA-65 signature, derives the address from the embedded public key, and returns `true` only if the address matches `expectedSigner`.

{% hint style="info" %}
This feature requires a PQ-enabled Seismic network and a version of the Seismic Solidity compiler that includes the built-in. The compiler emits a `STATICCALL` to `0x70`. No import is required.
{% endhint %}

## Solidity

The first argument is the packed public key and signature returned by the [TypeScript SDK](../../clients/typescript/viem/precompiles.md#ml-dsa-65-signature-verification). If you have separate fields, use `abi.encodePacked(publicKey, signature)`. The second argument is the exact 32-byte digest that the account signed.

The compiler takes the last 20 bytes of `keccak256(publicKey)` to derive the address. The public key is already in the SDK signature. You do not need to send it twice.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

contract VerifySigner {
    function signedBy(address expectedSigner, bytes calldata signature, bytes32 digest)
        external view returns (bool)
    {
        return ml_dsa_65_verify(signature, digest, expectedSigner);
    }
}
```

For authorization, use a trusted address such as a stored owner. If a relayer submits the call, `msg.sender` is the relayer and the owner can still be the signer. Compute the digest from the intended action. Include the chain ID, contract address and a nonce to prevent replay. For SDK `signMessage` signatures, use the Ethereum-prefixed message hash.

The two-argument form `ml_dsa_65_verify(signature, digest)` checks whether the embedded key signed the digest. Anyone can supply their own key and sign with it, so this check alone cannot authorize an owner-only action.

## Wire format

The precompile reads exactly 5,293 bytes with no ABI offsets, length words or function selector.

| Byte range | Field | Length |
| --- | --- | ---: |
| `[0, 1952)` | ML-DSA-65 public key | 1,952 |
| `[1952, 5261)` | ML-DSA-65 signature | 3,309 |
| `[5261, 5293)` | Signed digest | 32 |

The precompile returns a 32-byte word containing `1` for a valid signature or `0` for an invalid signature or wrong input length. The built-in reverts if the call fails or the verifier is unavailable.

## Gas

Each call costs 12,000 gas for verification. The three-argument form hashes the public key and compares addresses in the contract. Both forms make one precompile call. Normal calldata and memory costs also apply. A transaction signed with ML-DSA-65 separately pays 84,176 gas for its own public key and signature, once per transaction.
