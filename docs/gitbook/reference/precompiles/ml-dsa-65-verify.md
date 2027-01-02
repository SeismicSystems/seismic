---
icon: signature
---

# ML-DSA-65 Verify (`0x70`)

Use `ml_dsa_65_verify(signature, digest)` to check an ML-DSA-65 signature in a Solidity contract. It returns `true` only when the signature matches the supplied public key and digest.

{% hint style="info" %}
This feature requires a PQ-enabled Seismic network and a version of the Seismic Solidity compiler that includes the built-in. The compiler emits a `STATICCALL` to `0x70`. No import is required.
{% endhint %}

## Solidity

The first argument is the packed public key and signature returned by the [TypeScript SDK](../../clients/typescript/viem/precompiles.md#ml-dsa-65-signature-verification). If you have separate fields, use `abi.encodePacked(publicKey, signature)`. The second argument is the exact 32-byte digest that the account signed.

A valid signature proves control of the included key. To check **who** signed, compare the address derived from that key with the address you expect.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.23;

contract VerifySigner {
    function signedBy(address expected, bytes calldata signature, bytes32 digest)
        external view returns (bool)
    {
        if (!ml_dsa_65_verify(signature, digest)) return false;
        bytes32 keyHash = keccak256(signature[:1952]);
        return address(uint160(uint256(keyHash))) == expected;
    }
}
```

For authorization, take the expected signer from trusted contract state and compute the digest from the intended action. Include the chain ID, contract address and a nonce to prevent replay. An SDK `signMessage` signature uses the Ethereum message prefix, so use the corresponding message hash.

## Wire format

The precompile reads exactly 5,293 bytes with no ABI offsets, length words or function selector.

| Byte range | Field | Length |
| --- | --- | ---: |
| `[0, 1952)` | ML-DSA-65 public key | 1,952 |
| `[1952, 5261)` | ML-DSA-65 signature | 3,309 |
| `[5261, 5293)` | Signed digest | 32 |

The precompile returns a 32-byte word containing `1` for a valid signature or `0` for an invalid signature or wrong input length. The built-in reverts if the call fails or the verifier is unavailable.

## Gas

Each call costs 12,000 gas for verification. Normal calldata and memory costs also apply. A transaction signed with ML-DSA-65 separately pays 84,176 gas for its own public key and signature, once per transaction.
