// Records a splanc.mini (build 421f0020:252740:4dea8d8c) logged, what tools/logstrings.py
// renders for them, and the strings they need (from the image). Cut from a capture.
export const BUILD_HEX = "20001f4244db03008c8dea4d";
export const RECORDS: [string, string][] = [
 [
  "0b002df8068018e90c0001",
  "[devlog] keep ring 3072 B: cleared (0 B from before), boot 1\n"
 ],
 [
  "0d002db8ee01d90c070718d007",
  "[incident] ring kept: 7 kept (7 ever), boot 24, 976 B rtc\n"
 ],
 [
  "09002db415c0278010",
  "[boot] WARNING: .rtc_noinit records end at 5056 B but the loader keeps 2048: lost across it\n"
 ],
 [
  "0c002ef816c188019780a106",
  "[flash] auto-suspend off (flash not supported) jedec=c84017\n"
 ],
 [
  "09002ea01791880116",
  "[boot] reset_reason=USB (11)\n"
 ],
 [
  "13002ff4e901e1d20306617070000000046f6b",
  "[ota] layout=loader+app slot=app pending=0 net_required=0 crash_count=0 last=ok\n"
 ],
 [
  "12002f8c18c8016464c8018c31a4be07d508",
  "[led] capacity 200 LEDs (configured 100+100, tx buffer 200) = 6284 B; heap 122660 before, max 1109 LEDs\n"
 ],
 [
  "0b00369819a9f401040000",
  "[led] ws2812 backend=parlio channels=2 ch0_err=0x0 ch1_err=0x0\n"
 ],
 [
  "0b00cc01a811c1209a8f02",
  "littlefs: restored /lfs/map.pb (17357 B, streamed)\n"
 ],
 [
  "0a00e102d411a104a601",
  "littlefs: restored /lfs/fx.pb (83 B)\n"
 ],
 [
  "0a00c903b01b02a99606",
  "[cc] LUT ready (seq=2, flash)\n"
 ],
 [
  "0a00ca03e01bf928a929",
  "[clock] boot cold reset: time not set\n"
 ],
 [
  "5f00ca03d8f202ac015b636c6f636b5d2076616c69643d30207372633d6e6f6e652064726966745f7070623d302067656e3d302073746570733d30206a756d70733d3020747a3d22505354385044542c4d332e322e302c4d31312e312e3022",
  "[clock] valid=0 src=none drift_ppb=0 gen=0 steps=0 jumps=0 tz=\"PST8PDT,M3.2.0,M11.1.0\"\n"
 ],
 [
  "0900cd03881c00b929",
  "[sched] boot: 0 rules, location none\n"
 ],
 [
  "0a00d603b01c00f1c504",
  "[loop] boot: 0 loops\n"
 ],
 [
  "3d00d703cc1d2241443a41453a41463a30383a42313a30411253706c616e632030311853706c616e632030312d41501253706c616e632d30318118893b",
  "[player] identity AD:AE:AF:08:B1:0A / \"Splanc 01\" ap \"Splanc 01-AP\" host Splanc-01.local build 41a72998-dirty\n"
 ],
 [
  "1400d803e81e00020652474206524742c801c801",
  "[hw] boot gpio=0/1 order=RGB/RGB leds=100/100\n"
 ],
 [
  "0f00d9038c64f9af01f9b60bc1ab08",
  "[mini] board driver: rail 5 V requested, ports 01\n"
 ],
 [
  "1300e203ec74b1e80124262880fa01d8368014",
  "[mic] T5848 on SCK 18 WS 19 SD 20: 32000 Hz capture, 7000 B core + 2560 B DMA\n"
 ],
 [
  "0d00e503f04fa1a2010406f00d",
  "[sensor] absent on sda=2 scl=3 (probe 1776 us)\n"
 ],
 [
  "0e00e903805a0202020202029702",
  "[mini] up: ina 1111 expander 1 tmp117 1 (id 0117)\n"
 ],
 [
  "1200ed03c85a0c0000000000001800000000",
  "[mini] pd raw: 0x34[6]=000000000000 0x35[12]=00000000\n"
 ],
 [
  "1000ed03945b81b20188278407f1c504",
  "[mini] pd contract: none (USB default) 5000 mV 900 mA\n"
 ],
 [
  "09008404ac55f1c504",
  "[mini] MMC5603 up: 20 Hz, auto set/reset\n"
 ],
 [
  "0a008704f0564d410d00",
  "[mini] ICM-42670 intf_config1 4d->41 drive_config2 0d->00\n"
 ],
 [
  "0a00b904b45767f1c504",
  "[mini] ICM-42670 up (who 67): \u00b18 g, \u00b11000 dps, 200 Hz\n"
 ],
 [
  "1b00c6049c7b1253706c616e63203031c201aa01bb0101cc010200",
  "[ble] advertising \"Splanc 01\" as c2:aa:bb:01:cc:02 (Improv service, heapless controller=0)\n"
 ],
 [
  "0a00d204845650f1c504",
  "[mini] BMP580 up (id 50): forced mode, 10 Hz, osr_p x4\n"
 ],
 [
  "4b00d604b4e6011020800130313233343536373839616263646566303132333435363738396162636465663031323334353637383961626364656630313233343536373839616263646566",
  "[tls] loaded per-device identity in 16 ms (first-boot keygen+sign took 32 ms); cert sha256=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n"
 ],
 [
  "1000d704e48a01105465737457694669",
  "[wifi] restored stored credentials (ssid=TestWiFi) -> joining\n"
 ]
];
export const STRINGS: Record<number, string> = {
 "888": "[devlog] keep ring %u B: %s (%u B from before), boot %u\n",
 "820": "cleared",
 "30520": "[incident] ring %s: %lu kept (%lu ever), boot %u, %u B rtc\n",
 "812": "kept",
 "2740": "[boot] WARNING: .rtc_noinit records end at %u B but the loader keeps %u: lost across it\n",
 "2936": "[flash] auto-suspend %s jedec=%06lx\n",
 "8736": "off (flash not supported)",
 "2976": "[boot] reset_reason=%s (%d)\n",
 "8712": "USB",
 "29940": "[ota] layout=%s slot=%s pending=%d net_required=%d crash_count=%lu last=%s\n",
 "29872": "loader+app",
 "3084": "[led] capacity %u LEDs (configured %u+%u, tx buffer %u) = %u B; heap %u before, max %u LEDs\n",
 "3224": "[led] ws2812 backend=%s channels=%d ch0_err=0x%x ch1_err=0x%x\n",
 "15636": "parlio",
 "2216": "littlefs: restored %s (%ld B, streamed)\n",
 "2080": "/lfs/map.pb",
 "2260": "littlefs: restored %s (%ld B)\n",
 "272": "/lfs/fx.pb",
 "3504": "[cc] LUT ready (seq=%u, %s)\n",
 "50580": "flash",
 "3552": "[clock] boot %s reset: time %s\n",
 "2620": "cold",
 "2644": "not set",
 "47448": "%s\n",
 "3592": "[sched] boot: %u rules, location %s\n",
 "2652": "none",
 "3632": "[loop] boot: %d loops%s\n",
 "37240": "",
 "3788": "[player] identity %s / \"%s\" ap \"%s\" host %s.local build %s%s\n",
 "1536": "41a72998",
 "3780": "-dirty",
 "3944": "[hw] boot gpio=%d/%d order=%s/%s leds=%d/%d\n",
 "12812": "[mini] board driver: rail %s requested, ports %s%s\n",
 "11260": "5 V",
 "93628": "0",
 "68320": "1",
 "14956": "[mic] %s on SCK %d WS %d SD %d: %lu Hz capture, %lu B core + %lu B DMA\n",
 "14872": "T5848",
 "10224": "[sensor] %s on sda=%d scl=%d (probe %u us)\n",
 "10384": "absent",
 "11520": "[mini] up: ina %d%d%d%d expander %d tmp117 %d (id %04x)\n",
 "11592": "[mini] pd raw: 0x34[%d]=%02x%02x%02x%02x%02x%02x 0x35[%d]=%02x%02x%02x%02x\n",
 "11668": "[mini] pd contract: %s %lu mV %lu mA%s\n",
 "11392": "none (USB default)",
 "10924": "[mini] MMC5603 up: 20 Hz, auto set/reset%s\n",
 "11120": "[mini] ICM-42670 intf_config1 %02x->%02x drive_config2 %02x->%02x\n",
 "11188": "[mini] ICM-42670 up (who %02x): \u00b18 g, \u00b11000 dps, 200 Hz%s\n",
 "15772": "[ble] advertising \"%s\" as %02x:%02x:%02x:%02x:%02x:%02x (Improv service, heapless controller=%d)\n",
 "11012": "[mini] BMP580 up (id %02x): forced mode, 10 Hz, osr_p x4%s\n",
 "29492": "[tls] loaded per-device identity in %u ms (first-boot keygen+sign took %u ms); cert sha256=%s\n",
 "17764": "[wifi] restored stored credentials (ssid=%s) -> joining\n"
};
