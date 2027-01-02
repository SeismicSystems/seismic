use alloy_consensus::transaction::{RlpEcdsaDecodableTx, RlpEcdsaEncodableTx};
use alloy_eips::eip7702::Authorization;
use alloy_primitives::{
    aliases::U96, hex, keccak256, Address, Bytes, Signature, TxKind, B256, U256,
};
use alloy_rlp::{Decodable, Encodable, Header};
use secp256k1::{Message, Secp256k1, SecretKey};
use seismic_alloy_consensus::{GasPayment, TxSeismic, TxSeismicElements};
use serde_json::json;
use std::str::FromStr;

/// Opaque, deterministic bytes of the ML-KEM-768 ciphertext width. These vectors cover
/// encoding and signing, not decapsulation, so the bytes need not be a real ciphertext; the
/// pattern starts with a zero byte and mixes zero and nonzero bytes.
fn encapsulated_key(len: usize) -> Bytes {
    (0..len).map(|i| (i % 251) as u8).collect::<Vec<_>>().into()
}

/// The signed raw bytes of `tx`, `0x4a`-prefixed.
fn signed_raw(tx: &TxSeismic, sig: &Signature) -> Vec<u8> {
    let mut signed = vec![0x4a];
    tx.rlp_encode_signed(sig, &mut signed);
    signed
}

fn main() {
    let secret = SecretKey::from_slice(&hex!(
        "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
    ))
    .unwrap();
    let secp = Secp256k1::new();
    let mut vectors = Vec::new();
    for version in [0, 2] {
        for payment in [
            GasPayment::Auto,
            GasPayment::Native,
            GasPayment::Token(Address::repeat_byte(0x11)),
        ] {
            for nonce in [
                U96::ZERO,
                U96::from_str("0x000101010101010101010101").unwrap(),
                U96::MAX,
            ] {
                for create in [false, true] {
                    let tx = TxSeismic {
                        chain_id: 5124, nonce: 48, gas_price: 360000, gas_limit: 169477,
                        gas_payment: payment,
                        to: if create { TxKind::Create } else { TxKind::Call(Address::from_str("0x3aB946eEC2553114040dE82D2e18798a51cf1e14").unwrap()) },
                        value: U256::from(1000000000000000u64), input: Bytes::from_static(&[1,2]),
                        seismic_elements: TxSeismicElements {
                            encapsulated_key: encapsulated_key(TxSeismicElements::ENCAPSULATED_KEY_LEN),
                            encryption_nonce: nonce, message_version: version,
                            recent_block_hash: B256::repeat_byte(0xab), expires_at_block: 1000000,
                            signed_read: !create,
                        },
                        authorization_list: if create { vec![Authorization {
                            chain_id: U256::from(5124), address: Address::repeat_byte(0x22), nonce: 7,
                        }.into_signed(Signature::new(U256::from(1), U256::from(2), false))] } else { vec![] },
                    };
                    let digest = tx.signature_hash();
                    let sig = secp.sign_ecdsa_recoverable(&Message::from_digest(digest.0), &secret);
                    let (recovery, compact) = sig.serialize_compact();
                    let sig = Signature::new(
                        U256::from_be_slice(&compact[..32]),
                        U256::from_be_slice(&compact[32..]),
                        i32::from(recovery) != 0,
                    );
                    let mut unsigned = vec![0x4a];
                    tx.encode(&mut unsigned);
                    let signed = signed_raw(&tx, &sig);
                    // Rust decoding verifies canonical bytes and mandatory nested selector.
                    assert_eq!(
                        TxSeismic::rlp_decode_signed(&mut signed[1..].as_ref())
                            .unwrap()
                            .tx(),
                        &tx
                    );
                    // The encapsulated key has exactly one valid width: the pre-PQ 33-byte
                    // compressed secp256k1 key in the same position, or any other width, is
                    // rejected on decode.
                    for len in [33, TxSeismicElements::ENCAPSULATED_KEY_LEN - 1] {
                        let mut wrong_width = tx.clone();
                        wrong_width.seismic_elements.encapsulated_key = encapsulated_key(len);
                        let raw = signed_raw(&wrong_width, &sig);
                        assert!(TxSeismic::rlp_decode_signed(&mut raw[1..].as_ref()).is_err());
                        assert!(
                            TxSeismic::eip712_decode(&wrong_width.eip712_to_type_data()).is_err()
                        );
                    }
                    // Build the old raw layout (without a selector); never default it on decode.
                    let mut old_fields = Vec::new();
                    tx.chain_id.encode(&mut old_fields);
                    tx.nonce.encode(&mut old_fields);
                    tx.gas_price.encode(&mut old_fields);
                    tx.gas_limit.encode(&mut old_fields);
                    tx.to.encode(&mut old_fields);
                    tx.value.encode(&mut old_fields);
                    tx.seismic_elements.encode(&mut old_fields);
                    tx.input.encode(&mut old_fields);
                    tx.authorization_list.encode(&mut old_fields);
                    let mut old_raw = Vec::new();
                    Header {
                        list: true,
                        payload_length: old_fields.len(),
                    }
                    .encode(&mut old_raw);
                    old_raw.extend(old_fields);
                    assert!(TxSeismic::decode(&mut old_raw.as_slice()).is_err());
                    let mut old_json = serde_json::to_value(&tx).unwrap();
                    old_json.as_object_mut().unwrap().remove("gasPayment");
                    assert!(serde_json::from_value::<TxSeismic>(old_json).is_err());
                    let typed = tx.eip712_to_type_data();
                    // Typed messages carry only the authorization-list hash, not its tuples, so
                    // decoding cannot reconstruct a nonempty list: the rebuilt transaction would
                    // not match the committed hash, and decoding refuses it.
                    if tx.authorization_list.is_empty() {
                        assert_eq!(TxSeismic::eip712_decode(&typed).unwrap(), tx);
                    } else {
                        assert!(TxSeismic::eip712_decode(&typed).is_err());
                    }
                    if version == 2 {
                        // The EIP-712 digest is the signing hash of a typed-data transaction.
                        assert_eq!(typed.eip712_signing_hash().unwrap(), digest);
                    }
                    let mut old = typed.clone();
                    old.message.as_object_mut().unwrap().remove("gasPayment");
                    assert!(TxSeismic::eip712_decode(&old).is_err());
                    for invalid in [
                        json!({"kind":"3","token":Address::ZERO}),
                        json!({"kind":"2","token":Address::ZERO}),
                        json!({"kind":"0","token":Address::repeat_byte(1)}),
                        json!({"kind":"1","token":Address::ZERO,"extra":true}),
                    ] {
                        let mut bad = typed.clone();
                        bad.message["gasPayment"] = invalid;
                        assert!(TxSeismic::eip712_decode(&bad).is_err());
                    }
                    vectors.push(json!({
                        "tx": tx, "typedData": typed,
                        "unsigned": format!("0x{}", hex::encode(unsigned)),
                        "signingHash": digest, "signature": sig,
                        "signed": format!("0x{}", hex::encode(&signed)), "txHash": keccak256(signed)
                    }));
                }
            }
        }
    }
    println!("{}", serde_json::to_string_pretty(&json!({
        "provenance": "Generated by seismic-alloy-consensus TxSeismic codecs and signature_hash at the git revision pinned in generator.Cargo.toml; see README.",
        "privateKey": format!("0x{}", hex::encode(secret.secret_bytes())),
        "vectors": vectors
    })).unwrap());
}
