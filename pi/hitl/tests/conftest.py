"""Shared fixtures for the HITL pure-logic tests."""

import sys

import pytest

# Environment knobs hitl_client reads when it builds a Reservation or the runner
# pool: a developer shell (or a CI step) that exports any of them would otherwise
# change which unit/host the selection logic under test picks.
_SELECTION_ENV = (
    "HITL_SKU",
    "HITL_EXCLUDE_HOSTS",
    "HITL_TEST_EXCLUDE_HOSTS",
    "HITL_TAG",
    "HITL_HOSTS",
    "HITL_SERVERS",
    "HITL_SERVER",
)


@pytest.fixture
def clean_hitl_env(monkeypatch):
    """Clear every hitl_client selection knob from the environment for one test."""
    for name in _SELECTION_ENV:
        monkeypatch.delenv(name, raising=False)
    return monkeypatch


@pytest.fixture(autouse=True)
def _rigs_serve_an_ap(monkeypatch):
    """The routing tests' fake rigs don't model the provisioning AP, so turn off the
    AP-only routing (hitl_client.needs_rig_ap) by default; test_rig_ap_routing.py
    clears this to test it."""
    monkeypatch.setenv("HITL_NEEDS_AP", "0")


@pytest.fixture(autouse=True)
def _no_rig_metrics(monkeypatch):
    """A waiting client reads its rig's /metrics (hitl_client.was_released): never a real
    rig's from a test. Unknown counters = book again after a 404, as an old daemon."""
    client = sys.modules.get("hitl_client")
    if client:
        monkeypatch.setattr(client, "_read_counters", lambda server: None)
