"""Tests for seismic_web3.rpc — custom Seismic JSON-RPC methods."""

from unittest.mock import AsyncMock, MagicMock

import pytest
from web3 import AsyncWeb3, Web3
from web3.exceptions import BadResponseFormat, MethodUnavailable, Web3RPCError
from web3.providers import BaseProvider
from web3.providers.async_base import AsyncBaseProvider

from seismic_web3._types import CompressedPublicKey
from seismic_web3.rpc import async_get_tee_public_key, get_tee_public_key

# A valid 33-byte compressed public key (02 prefix + 32 bytes).
MOCK_TEE_PK_HEX = "0x02" + "ab" * 32
# Same key without the 0x prefix (some nodes return it this way).
MOCK_TEE_PK_NO_PREFIX = "02" + "ab" * 32


class TestGetTeePublicKeySync:
    def test_returns_compressed_public_key(self):
        w3 = MagicMock(spec=Web3)
        w3.provider.make_request.return_value = {"result": MOCK_TEE_PK_HEX}

        pk = get_tee_public_key(w3)

        assert isinstance(pk, CompressedPublicKey)
        assert len(pk) == 33
        assert pk[0] == 0x02
        w3.provider.make_request.assert_called_once_with("seismic_getTeePublicKey", [])

    def test_handles_no_0x_prefix(self):
        w3 = MagicMock(spec=Web3)
        w3.provider.make_request.return_value = {"result": MOCK_TEE_PK_NO_PREFIX}

        pk = get_tee_public_key(w3)

        assert isinstance(pk, CompressedPublicKey)
        assert len(pk) == 33

    def test_invalid_key_raises(self):
        w3 = MagicMock(spec=Web3)
        # Return a key that's too short.
        w3.provider.make_request.return_value = {"result": "0x02" + "ab" * 16}

        with pytest.raises(ValueError, match="expected 33 bytes"):
            get_tee_public_key(w3)

    def test_preserves_method_unavailable_rpc_error(self):
        class ErrorProvider(BaseProvider):
            def make_request(self, method, params):
                return {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "error": {
                        "code": -32601,
                        "message": "fixture method unavailable",
                    },
                }

        w3 = Web3(ErrorProvider())
        with pytest.raises(
            MethodUnavailable, match="fixture method unavailable"
        ) as exc:
            get_tee_public_key(w3)

        assert exc.value.rpc_response is not None
        assert exc.value.rpc_response["error"]["code"] == -32601

    def test_preserves_generic_rpc_error(self):
        w3 = MagicMock(spec=Web3)
        w3.provider.make_request.return_value = {
            "jsonrpc": "2.0",
            "id": 1,
            "error": {"code": -32000, "message": "enclave unavailable"},
        }

        with pytest.raises(Web3RPCError, match="enclave unavailable") as exc:
            get_tee_public_key(w3)

        assert exc.value.rpc_response is not None
        assert exc.value.rpc_response["error"]["code"] == -32000

    def test_missing_result_raises_bad_response_format(self):
        w3 = MagicMock(spec=Web3)
        w3.provider.make_request.return_value = {"jsonrpc": "2.0", "id": 1}

        with pytest.raises(BadResponseFormat):
            get_tee_public_key(w3)


class TestGetTeePublicKeyAsync:
    @pytest.mark.asyncio
    async def test_returns_compressed_public_key(self):
        w3 = MagicMock(spec=AsyncWeb3)
        w3.provider.make_request = AsyncMock(return_value={"result": MOCK_TEE_PK_HEX})

        pk = await async_get_tee_public_key(w3)

        assert isinstance(pk, CompressedPublicKey)
        assert len(pk) == 33
        assert pk[0] == 0x02
        w3.provider.make_request.assert_awaited_once_with("seismic_getTeePublicKey", [])

    @pytest.mark.asyncio
    async def test_handles_no_0x_prefix(self):
        w3 = MagicMock(spec=AsyncWeb3)
        w3.provider.make_request = AsyncMock(
            return_value={"result": MOCK_TEE_PK_NO_PREFIX}
        )

        pk = await async_get_tee_public_key(w3)

        assert isinstance(pk, CompressedPublicKey)
        assert len(pk) == 33

    @pytest.mark.asyncio
    async def test_preserves_method_unavailable_rpc_error(self):
        class AsyncErrorProvider(AsyncBaseProvider):
            async def make_request(self, method, params):
                return {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "error": {
                        "code": -32601,
                        "message": "fixture method unavailable",
                    },
                }

        w3 = AsyncWeb3(AsyncErrorProvider())
        with pytest.raises(
            MethodUnavailable, match="fixture method unavailable"
        ) as exc:
            await async_get_tee_public_key(w3)

        assert exc.value.rpc_response is not None
        assert exc.value.rpc_response["error"]["code"] == -32601

    @pytest.mark.asyncio
    async def test_preserves_generic_rpc_error(self):
        w3 = MagicMock(spec=AsyncWeb3)
        w3.provider.make_request = AsyncMock(
            return_value={
                "jsonrpc": "2.0",
                "id": 1,
                "error": {"code": -32000, "message": "enclave unavailable"},
            }
        )

        with pytest.raises(Web3RPCError, match="enclave unavailable") as exc:
            await async_get_tee_public_key(w3)

        assert exc.value.rpc_response is not None
        assert exc.value.rpc_response["error"]["code"] == -32000

    @pytest.mark.asyncio
    async def test_missing_result_raises_bad_response_format(self):
        w3 = MagicMock(spec=AsyncWeb3)
        w3.provider.make_request = AsyncMock(return_value={"jsonrpc": "2.0", "id": 1})

        with pytest.raises(BadResponseFormat):
            await async_get_tee_public_key(w3)
