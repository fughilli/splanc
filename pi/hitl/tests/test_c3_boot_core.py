"""c3_boot_core: the verdict of the ESP32-C3 boot HITL test (hitl_c3_boot)."""

from c3_boot_core import advert, verdict

USB = "rst:0x15 (USB_UART_CHIP_RESET),boot:0x8 (SPI_FAST_FLASH_BOOT)\n"
BLE = (
    '[ble] advertising "Led Widget" as ec:00:00:00:00:01 (Improv service, heapless controller=0)\n'
)
GOOD = USB + USB + BLE + "[heap] boot done: internal free 20000\n"


def test_good_boot():
    assert advert(GOOD) == ("Led Widget", "ec:00:00:00:00:01")
    assert verdict(GOOD, True) == []


def test_crash_loop_at_bluetooth():
    # Main at 83267900: 45 of these in 15 s.
    loop = (
        "Guru Meditation Error: Core  0 panic'ed (Load access fault). Exception was unhandled.\n"
        "rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n"
    )
    why = verdict(USB + loop * 3, None)
    assert why[0] == "3 panic(s), first: Load access fault"
    assert "RTC_SW_CPU_RST" in why[1]
    assert "Bluetooth never started" in why


def test_watchdog_loop_without_a_panic():
    # Before #1516: the LED output took the flash's chip select and the watchdog reset it.
    why = verdict(USB + "rst:0x8 (TG1WDT_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n" * 5, None)
    assert why[0] == "5 unexpected reset(s), first: TG1WDT_SYS_RST"


def test_silent_radio_and_hung_setup():
    assert verdict(GOOD, False) == ["not heard over Bluetooth"]
    assert verdict(USB + BLE, True) == ["setup() never finished"]
