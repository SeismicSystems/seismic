"""The SDK test genesis is a pinned copy of reth's production dev genesis."""

import hashlib
import json
from unittest.mock import patch

from tests.integration.conftest import (
    DEV_ADDRESS,
    RETH_TEST_GENESIS,
    _start_reth,
)

# Canonical JSON digest of dev.json at seismic-reth
# 5bb81d89992634aa5c123f7ed4fa33b2b392b568.
# See clients/test-genesis/README.md for provenance and refresh instructions.
PRODUCTION_GENESIS_DIGEST = (
    "a4e6f0365196555d0378eb696564ac362e98ac5cea7820dc378d63d95e0499df"
)

# ML-DSA-65 account zero of the test mnemonic (m/44'/5124'/0'/0'/0'), the
# TypeScript suite's post-quantum signer.
PQ_DEV_ADDRESS = "0xdac2eeA5223bdBAF674052f58B48504D8b4fdC03"


def test_sdk_genesis_is_the_production_dev_genesis():
    genesis = json.loads(RETH_TEST_GENESIS.read_text())
    canonical = json.dumps(genesis, sort_keys=True, separators=(",", ":"))
    assert hashlib.sha256(canonical.encode()).hexdigest() == PRODUCTION_GENESIS_DIGEST


def test_sdk_signers_are_funded():
    alloc = json.loads(RETH_TEST_GENESIS.read_text())["alloc"]
    for address in (DEV_ADDRESS, PQ_DEV_ADDRESS):
        account = alloc[address.lower()]
        assert account == {"balance": "0xD3C21BCECCEDA1000000"}
        assert int(account["balance"], 16) == 1_000_000 * 10**18


def test_python_reth_launcher_uses_shared_genesis(tmp_path, monkeypatch):
    monkeypatch.setenv("SRETH_BIN", "/test/seismic-reth")
    # Fixture resolution must not depend on invoking pytest from clients/py.
    monkeypatch.chdir(tmp_path)
    with (
        patch(
            "tests.integration.conftest.tempfile.mkdtemp",
            return_value=str(tmp_path),
        ),
        patch("tests.integration.conftest.subprocess.Popen") as popen,
    ):
        process, directory = _start_reth(18545)

    assert process is popen.return_value
    assert directory == str(tmp_path)
    command = popen.call_args.args[0]
    assert command[0] == "/test/seismic-reth"
    assert "--dev" in command
    assert command[command.index("--chain") + 1] == str(RETH_TEST_GENESIS)
    assert RETH_TEST_GENESIS.is_absolute()
    assert RETH_TEST_GENESIS.is_file()
