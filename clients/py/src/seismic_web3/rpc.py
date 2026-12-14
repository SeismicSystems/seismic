"""Seismic custom JSON-RPC methods.

Standalone sync and async functions wrapping the ``seismic_*`` JSON-RPC
methods exposed by Seismic nodes.  These are thin wrappers that can be
called with any ``Web3`` / ``AsyncWeb3`` instance — no special module
attachment required.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from web3.exceptions import BadResponseFormat, MethodUnavailable, Web3RPCError
from web3.types import RPCEndpoint

from seismic_web3._types import CompressedPublicKey

if TYPE_CHECKING:
    from web3 import AsyncWeb3, Web3
    from web3.types import RPCResponse

#: RPC method name for fetching the TEE's secp256k1 public key.
_TEE_PK_METHOD = RPCEndpoint("seismic_getTeePublicKey")

#: Standard JSON-RPC 2.0 error code for an unknown or disabled method.
_METHOD_NOT_FOUND_CODE = -32601


def _extract_rpc_result(response: RPCResponse) -> str:
    """Validate a JSON-RPC response and return its string result.

    Raises:
        MethodUnavailable: If the node returns JSON-RPC error code ``-32601``.
        Web3RPCError: If the node returns any other JSON-RPC error object.
        BadResponseFormat: If the response is malformed or lacks a string
            ``"result"`` field.
    """
    if "error" in response:
        error = response["error"]
        if not isinstance(error, dict):
            raise BadResponseFormat(
                "The response was in an unexpected format and unable to be parsed. "
                'response["error"] must be a valid object. '
                f"The raw response is: {response}"
            )
        code = error.get("code")
        message = error.get("message")
        if not isinstance(code, int) or not isinstance(message, str):
            raise BadResponseFormat(
                "The response was in an unexpected format and unable to be parsed. "
                f"The raw response is: {response}"
            )
        if code == _METHOD_NOT_FOUND_CODE:
            raise MethodUnavailable(
                repr(error),
                rpc_response=response,
                user_message=(
                    "This method is not available. Check your node provider or your "
                    "client's API docs to see what methods are supported and / or "
                    "currently enabled."
                ),
            )
        raise Web3RPCError(repr(error), rpc_response=response)

    result = response.get("result")
    if not isinstance(result, str):
        raise BadResponseFormat(
            "The response was in an unexpected format and unable to be parsed. "
            'Response must include a string "result" field. '
            f"The raw response is: {response}"
        )
    return result


def get_tee_public_key(w3: Web3) -> CompressedPublicKey:
    """Fetch the TEE's compressed secp256k1 public key (sync).

    Calls the ``seismic_getTeePublicKey`` JSON-RPC method on the
    connected Seismic node.

    Args:
        w3: A **sync** ``Web3`` instance connected to a Seismic node.

    Returns:
        The 33-byte compressed public key used for ECDH key exchange.

    Raises:
        MethodUnavailable: If the node reports ``seismic_getTeePublicKey`` is
            unavailable (JSON-RPC ``-32601``).
        Web3RPCError: If the node returns another JSON-RPC error.
        BadResponseFormat: If the JSON-RPC response is malformed.
        ValueError: If the returned key is not a valid 33-byte
            compressed public key.
    """
    response = w3.provider.make_request(_TEE_PK_METHOD, [])
    raw = _extract_rpc_result(response)
    hex_key = raw if raw.startswith("0x") else f"0x{raw}"
    return CompressedPublicKey(hex_key)


async def async_get_tee_public_key(w3: AsyncWeb3) -> CompressedPublicKey:
    """Fetch the TEE's compressed secp256k1 public key (async).

    Calls the ``seismic_getTeePublicKey`` JSON-RPC method on the
    connected Seismic node.

    Args:
        w3: An **async** ``AsyncWeb3`` instance connected to a Seismic node.

    Returns:
        The 33-byte compressed public key used for ECDH key exchange.

    Raises:
        MethodUnavailable: If the node reports ``seismic_getTeePublicKey`` is
            unavailable (JSON-RPC ``-32601``).
        Web3RPCError: If the node returns another JSON-RPC error.
        BadResponseFormat: If the JSON-RPC response is malformed.
        ValueError: If the returned key is not a valid 33-byte
            compressed public key.
    """
    response = await w3.provider.make_request(_TEE_PK_METHOD, [])
    raw = _extract_rpc_result(response)
    hex_key = raw if raw.startswith("0x") else f"0x{raw}"
    return CompressedPublicKey(hex_key)
