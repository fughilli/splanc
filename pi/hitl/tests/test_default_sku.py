"""hitl_client.default_sku: a chip-less plain-player request means a C6, never a same-caps C3."""

from hitl_client import Reservation, default_sku


def test_plain_player_caps_without_a_chip_default_to_the_c6():
    assert default_sku(None, None, ["wss-app"]) == "esp32c6"
    assert default_sku(None, None, ["flash", "improv", "wss-app", "led-strip"]) == "esp32c6"
    assert default_sku(None, None, []) == "esp32c6"
    assert default_sku(None, None, ["logic-analyzer-led-strip"]) == "esp32c6"


def test_an_explicit_target_is_kept():
    assert default_sku("esp32c3", None, ["wss-app"]) == "esp32c3"
    assert default_sku("esp32p4-c6", None, []) == "esp32p4-c6"
    assert default_sku(None, "c3-7ecc90", ["wss-app"]) is None


def test_a_chip_cap_or_other_hardware_is_left_alone():
    assert default_sku(None, None, ["chip:esp32c3", "wss-app"]) is None
    assert default_sku(None, None, ["wss-app", "p4"]) is None
    assert default_sku(None, None, ["spi-fpga"]) is None
    assert default_sku(None, None, ["ethernet"]) is None


def test_reservation_applies_it(monkeypatch):
    monkeypatch.delenv("HITL_SKU", raising=False)
    monkeypatch.delenv("HITL_DEVICE", raising=False)
    assert Reservation(require_caps=["wss-app"]).sku == "esp32c6"
    assert Reservation(require_caps=["spi-fpga"]).sku is None
    monkeypatch.setenv("HITL_SKU", "esp32c3")
    assert Reservation(require_caps=["wss-app"]).sku == "esp32c3"
