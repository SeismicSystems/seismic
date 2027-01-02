---
icon: key
---

# seismic\_getTeePublicKey

Returns the TEE’s current transaction encryption key. On a PQ network the client encapsulates to this ML-KEM-768 public key and puts the resulting ciphertext in the transaction’s `encapsulatedKey` field. [Calldata encryption](../../clients/typescript/viem/encryption.md)

## Parameters

None.

## Returns

| Field  | Type     | Description                                            |
| ------ | -------- | ------------------------------------------------------ |
| result | hex string (1,184 bytes) | ML-KEM-768 encapsulation key |

## Example Request

Set `RPC_URL` to your PQ node’s endpoint.

```bash
curl -X POST "$RPC_URL" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "method": "seismic_getTeePublicKey",
    "params": [],
    "id": 1
  }'
```

The result contains the complete key encoded as `0x` followed by 2,368 hexadecimal digits. Earlier nodes returned a 33-byte compressed secp256k1 public key.

## Related

* [The Seismic Transaction](../seismic-transaction/README.md) — how this key is used in transaction encryption
* [Encryption (seismic-viem)](../../clients/typescript/viem/encryption.md) — client-side key exchange

## Try It

{% embed url="https://codesandbox.io/embed/github/SeismicSystems/seismic/tree/gh-pages?view=preview&hidenavigation=1&initialpath=%2Frpc-terminal%2Findex.html%3Fmethod%3Dseismic_getTeePublicKey%26embed%3Dtrue" %}
