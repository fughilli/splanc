"""c3_boot_core: the verdict of the ESP32-C3 boot HITL test (hitl_c3_boot)."""

from c3_boot_core import advert, effects_verdict, verdict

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


STEPS = [
    ("start", {"type": "hello"}),
    ("solid", {"type": "submit_effect"}),
    ("solid", {"type": "get_perf_report"}),
    ("rainbow", {"type": "submit_effect"}),
    ("rainbow", {"type": "get_perf_report"}),
]
OK = [
    {"type": "welcome"},
    {"type": "effect_state"},
    {"type": "perf_report", "frameCyclesMean": 90000},
    {"type": "effect_state"},
    {"type": "perf_report", "frameCyclesMean": 120000},
]


def test_effects_play():
    assert effects_verdict(STEPS, OK, None, "[heap] free 20000\n") == []


def test_effect_crashes_the_board():
    # An atomic instruction in the effect engine (#2292).
    console = (
        "Guru Meditation Error: Core  0 panic'ed (Illegal instruction). Exception was unhandled.\n"
        "rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)\n"
    )
    why = effects_verdict(STEPS, OK[:2], "BLE link dropped", console)
    assert why[0] == "1 panic(s), first: Illegal instruction"
    assert "RTC_SW_CPU_RST" in why[1]
    assert why[2] == "solid: no answer to get_perf_report: BLE link dropped"


def test_effect_refused_or_never_drawn():
    refused = [*OK[:3], {"type": "error", "message": "no room"}, {"type": "perf_report"}]
    assert effects_verdict(STEPS, refused, None, "x") == [
        "rainbow: submit_effect refused: no room",
        "rainbow: no frame was drawn",
    ]
