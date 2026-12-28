# Device log

A lamp keeps a small log across reboots, and the reason each of its wss sessions
closed. The app (or an agent) reads them over the control link with one protocol arm.
Feature `device_log`.

Status: L1 (this) serves the log text and the session closes on the C6 player, the P4's
C6 front end and the P4. L2 adds the incident ring (below). Mesh members (L3) come later.

## Protocol

`ClientMessage.get_device_log = 161` and `ServerMessage.device_log = 77`
(`shared/protocol/proto/ledmapper.proto`).

- `part`:
  - `DEVICE_LOG_TEXT`: the retained log text;
  - `DEVICE_LOG_CLOSES`: session-close records and counters;
  - `DEVICE_LOG_INCIDENTS`: the incident ring ("Incident ring (L2)" below);
  - `DEVICE_LOG_RECORDS`: the kept log as deferred records, with the image's build id in
    `build` ("Deferred records" below). Feature `device_log_records`. `TEXT` still works
    on such a lamp: it renders the records itself.
- Paging:
  - `offset` is a byte position (TEXT) or an absolute record index (CLOSES, INCIDENTS).
  - The reply's `next` is the offset to ask for next. The client is done when
    `next == end`.
  - An offset below `start` (aged out of the ring) reads from `start`.
- `max_bytes`: the device caps it at 1024. 0 means the cap.
- `source`:
  - 0 = the chip the client talks to.
  - 1 = the P4 behind a C6 front end. The front end forwards it over the link, and the
    P4 answers from its own log.
  - A plain C6 player answers source 1 with `error = "unsupported_source"`.
- `node`: a mesh member (L3). Today anything but 0 gets `error = "unsupported"`.
- Kiosk: owner only. A locked kiosk refuses it with `kiosk_locked`.
- The firmware parses the request and encodes the reply by hand
  (`firmware/player_app/devlog_wire.h`):
  - the firmware micropb profile has no encoder for `device_log`;
  - the data is copied from the ring straight into the reply buffer.
- Golden frames shared by `//firmware/player_app:devlog_wire_test` and
  `web/tests/devlogWire.test.ts` pin the C++ to protobuf-es.
- In the web app the arm pair goes through `web/src/net/proto.ts`:
  - uint64 fields arrive as decimal strings;
  - `data` and `counters` arrive as base64 (`b64ToBytes`).

## Retained log text (keep ring)

- Every record written to `Log()` also goes to a keep ring (`devlog_keep.h` `KeepRing`,
  tapped in `serial_log.h` under the log's mutex).
  - It keeps whole records ("Deferred records" below). TEXT renders them on the device;
    RECORDS serves them as they are. Text records keep plain `\n` (no CR).
- Storage:
  - `RTC_NOINIT_ATTR`: survives a software reset, a panic and a watchdog.
  - C6 images: 3072 B. P4: 8192 B.
  - Header (32 B): `{magic "DGLR", boot_count, head (u64 absolute position), start (the
    oldest whole record), build (the image's build-id CRC), crc32}`.
- At boot (`lm_devlog::boot()`, the first line of `setup()`):
  - With a valid magic and CRC the content is kept and `boot_count` goes up.
  - Otherwise (a power-on, another image, another layout) the ring is cleared.
  - Then the marker `--- boot N (reset: <reason>) ---` is written. Its position is
    `boot_start` in the reply.
- Noisy status lines are sampled: at most one line per 60 s per prefix (`kNoisyPrefixes`:
  `[net] t=`, `[relay] heap`, `[link] p4=`, `[mt] st`, `[stack] free`, ...). The serial
  console still gets every line.
- Torn writes: the head and its CRC are written together after each line. A reset
  between those two stores loses the ring (the CRC fails) but never yields garbage.
- What reaches it: everything through `Log()` / `Console()`, including ESP-IDF's own
  log lines (`idf_log_vprintf`). Since #1065 the netstack logs through `Console()`. This
  change moved its last three direct `Serial.printf` lines too, among them the close line.
  Lines printed before the drain task starts, and panic output (ROM printf), don't reach
  it.

## Deferred records

The C6 player logs records instead of text (`firmware/player_app/deflog.h`). A
`Log().printf` stores the format string's offset into the image's read-only data and the
raw arguments. Formatting happens later: on the host, or on the device only when someone
asks for text.

- Why: the logging task's cost. It used to run newlib's `vsnprintf` and push the text
  byte by byte under the log's mutex. `LOG BENCH 500` on a splanc.mini (C6, 160 MHz), per
  line, over five lines shaped like the firmware's:
  - encode a record: 29 µs;
  - `vsnprintf` (the old path, before the copy): 90 µs;
  - the device's own renderer (`LOG TEXT`, `get_device_log` TEXT): 125 µs;
  - size: 158 B as records vs 370 B as text.
- Flash isn't the reason: the strings stay in the image (they are what `LOGSTR` and
  `get_log_strings` serve).

### Record layout

All varints are LEB128.

- `u8 len` (the whole record, ≤ 192) | `u8 kind` (0 fmt, 1 text) | `uvarint t_ms`.
- fmt: `uvarint` format offset, then one value per conversion:
  - `*` width or precision: zigzag;
  - `d i`: zigzag; `u x X o c p`: uvarint;
  - `s`: uvarint `h`. `h & 1`: a string in read-only data at offset `h >> 1`. Otherwise
    `h >> 1` inline bytes follow (a string from RAM).
  - floats: 8-byte little-endian double.
- text: raw bytes (`Log().write`, `textf`, the boot marker, lines from the netstack's
  print path).

### Build id

Records only mean something with the strings of the image that wrote them. The build id
is `(base, size, crc)` of the read-only data (`_rodata_start` … `_rodata_end`):

- `crc` is CRC-32 of those bytes after the first 256. Those 256 hold the app
  descriptor, whose ELF hash the image tool writes into the `.bin` after linking.
- The device prints it at boot and on `LOG ID`:
  `[log] build=421f0020:252788:94fa5cee (records; LOG TEXT for text)`.
- `DeviceLog.build` and `LogStrings.build` carry it as 12 little-endian bytes.
- The keep ring records it too: a ring from another image is cleared at boot.

### Where the strings come from

In order, for every reader:

1. A table on the host. `bazel build -c opt //firmware/player_app:<image>.logstrings`
   (`tools/log_strings.bzl`), or `tools/logstrings.py table <elf> -o x.logstrings`.
2. The release. Release CI publishes the shipping image's table as
   `logstrings-<base>-<size>-<crc>.bin`. The agent fetches it for a release build and
   caches it (`$SPLANC_CONFIG_DIR/logstrings/`).
3. The device:
   - over the control link, `get_log_strings = 176` → `log_strings = 90`, up to 32
     offsets a request;
   - on the serial console, `LOGSTR <off>...` → `[logstr] <off> <hex>` text lines.

The web app asks the lamp and caches the answers per build id in `localStorage`
(`web/src/net/logRecords.ts`). The agent's `read_device_log` takes
`$SPLANC_LOG_STRINGS` (files or directories), then the release, then the player
(`agent/src/logStrings.ts`). If the app can't decode (no strings, another image's
strings), the device sheet reads TEXT instead.

### One decoder

Every reader runs the same decoder, `shared/deflog` (Rust; a `no_std` core with a `std`
layer for tables and the streaming serial decoder). It prints exactly what C's `printf`
prints: floats come from their exact decimal expansion, ties round half-even, `%a` follows
glibc. `shared/deflog/testdata/vectors.txt` (from the C library's `snprintf` and real
captures) is the conformance set every binding is tested against.

| reader | binding |
| --- | --- |
| firmware (`lm_deflog::render`: LOG TEXT, the drain, LOG BENCH) | the `no_std` core, linked through `firmware/player_app/deflog_ffi.rs` |
| `tools/logstrings.py`, `pi/hitl/harness/deflog_live.py`, flash_server, hitl-monitor | ctypes over the C ABI library (`//shared/deflog:deflog_abi`; on rigs the image builds it, `$SPLANC_DEFLOG_LIB`) |
| web app, agent (`web/src/net/logRecords.ts`) | wasm (`//shared/deflog:deflog_wasm`), loaded lazily |
| Go | cgo (`//shared/deflog:deflog_go`) |
| table files (`tools/log_strings.bzl`) | `//shared/deflog:deflog_cli table` |

### Serial console

- Default: records, each framed as `0x02, record, crc8` (poly 0x07). Everything else on
  the port stays plain text: ROM and loader output, direct `Serial.printf`, panic dumps.
- `tools/logstrings.py decode -t <table> capture.raw` decodes a capture.
  `tools/logstrings.py monitor <port>` decodes a live port, asking the board for strings
  it has no table for.
- Console commands:
  - `LOG TEXT` / `LOG BIN`: device-rendered text / records. The P4 defaults to text.
  - `LOG ID`: the build line, the ring's high-water mark and its drops.
  - `LOGSTR <off>...`: strings by offset.
  - `LOG BENCH [iters]`: the costs above, plus a check that the device renderer prints
    what `vsnprintf` prints (`mismatches=`). HITL's single text-formatting smoke test
    reads it.
- The log ring holds 4096 B of records. When nobody reads the console the drain waits,
  and the ring drops its oldest records. Where that happened the console shows
  `[log] <n> records lost here (log ring full)`. Measured: 30 s unread lost 211 records,
  the board's normal ~7 lines/s. A reader keeps up with no drops.

### Formatting caveats

The device renderer and the host decoders (Python, TypeScript) follow C's printf for
`diouxXcsp%`, flags, width, precision, `*` and `f e g`. Differences from newlib:
- an exactly representable tie (`0.125` as `%.2f`) may round up instead of to even;
- `%a` prints as `%e`.

## Session close reasons

`netstack_transport.cpp` names the reason at every site that decides to close a wss or
TLS session (`close_note`; the first one wins). It records the close when the slot is
re-listened (`session_clear` → `close_record`). Codes (`devlog_keep.h` `CloseReason`,
append-only):

| code | name | where |
|---|---|---|
| 1 | peer close_notify | `mbedtls_ssl_read` returned 0 / PEER_CLOSE_NOTIFY |
| 2 | tls read | any other read error (err = the mbedtls code) |
| 3 | ws protocol | a malformed WS frame (err = the parser's code) |
| 4 | reply write stall | `tls_write_all` saw no ACK for 3 s (err = reply length) |
| 5 | reply write | `tls_write_all` failed (err = the mbedtls code) |
| 6 | pong write | the pong could not be written |
| 7 | peer ws close | the client's WS close (err = its close code) |
| 8 | peer gone | snd_una frozen 6 s (err = bytes unacked), or TCP gave up after its RTOs |
| 9 | handshake timeout | silent before the upgrade for 4 s (err = -1 SynRcvd, else the TLS state) |
| 10 | handshake fail | `mbedtls_ssl_handshake` error (err = the code) |
| 11 | alloc fail | MBEDTLS_ERR_SSL_ALLOC_FAILED in the handshake or a read |
| 12 | idle | reserved (no idle timeout closes a session today; takeover is 13) |
| 13 | takeover | an idle session, or one whose client is gone, handed to a newcomer (WS 4001) |
| 14 | tcp rst | the peer's RST, no other reason named |
| 15 | tcp fin | the peer's FIN, no TLS / WS close first |
| 16 | record too big | an inbound frame or request larger than the reassembly buffer |
| 17 | app drop | `lm_ws_dispatch` < 0: the app or the relay asks to drop the session |
| 18 | link lost | deauth / disassoc (err = the 802.11 reason), a re-join, new credentials |
| 19 | served | a one-shot GET (cert page, `/.well-known/splanc.json`) served |
| 20 | reclaim | a closing slot whose FIN never came: a served one-shot GET (8 s), a WS goodbye (2.5 s) |
| 21 | ip changed | the lease's IP changed under the session |

- Codes 14, 15 and 8 (from the RTO give-up) come from the TCP layer
  (`ns_tcp_done_why`, `tcp::DoneWhy`). They are read just before the re-listen, and the
  record's flags mark them `derived`.
- Code 17 is new behaviour. `netstack_transport.h` always said a negative dispatch
  result drops the connection, but `ws_pump` ignored it. Now it closes the session
  (the relay's "P4 reply undelivered" and the player's upload errors).
- Before this change, a frame larger than the WS buffer read as a "peer close_notify".
  It is now code 16.

Record (12 B, little-endian): `{u8 reason, u8 session, u8 was_ws_up, u8 flags, i32 err,
u32 uptime_ms}`.

- flags, low nibble: 1 TLS up, 2 serving a GET, 4 our close_notify already sent,
  8 derived.
- flags, high nibble: `boot_count & 15` of the close store (which boot it happened in).

Close store (`CloseStore`, 176 B of RTC no-init RAM, magic + CRC32):

- `count`: records ever kept.
- A ring of the last 8 records.
- `u16 counters[32]`: per reason, saturating, cumulative until a power-on.

Which closes go where:

- The ring keeps a close when the session had a client (TLS or WS up) or a site named
  the reason.
- Served GETs (19) and derived pre-TLS closes only count, so an agent polling the
  manifest can't flush the ring.
- A slot that never held a connection records nothing.

Each close logs one line:

- `[wss] closing: <name> (<err>) ...` when `ws_pump` decides, with the write details;
- `[wss] closed: <name> (<err>) session N ...` otherwise.

The OTA loader links the same transport but keeps no store: `lm_devlog_closes` is weak,
and only the app's `devlog.h` defines it.

## Where it is served

| image | TEXT | CLOSES | INCIDENTS |
|---|---|---|---|
| C6 player (`main.cpp` `devlog_reply`, ahead of the player core) | own ring | own store | own ring |
| C6 front end (`relay_main.cpp` `devlog_reply`) | source 0: own ring, P4 up or not; source 1: forwarded | source 0: own store | source 0: own ring |
| P4 (`main.cpp`, `LM_LINK`) | own ring (source 0 or 1) | unsupported (its sessions are the front end's) | own ring (source 0 or 1) |

## Cost

Measured from the `-c opt` ELFs, against main:

| image | `.rtc_noinit` | `.bss` | flash (text + rodata) |
|---|---|---|---|
| C6 player (`esp32c6_netstack`) | +3,276 B | +120 B | +5.9 KB |
| C6 front end (`esp32c6_frontend`) | +3,272 B | +128 B | +5.7 KB |
| P4 (`esp32p4_player_c6`) | +8,220 B | +144 B | +8.1 KB |

- On the C6 the LP SRAM is HP heap today (docs/design/lp-core.md §2): the RTC heap
  shrinks by exactly the `.rtc_noinit` growth. That is **about 3.3 KB less free heap**
  on the player and the front end, and in the minimum free heap too.
- The keep ring's size is `LM_DEVLOG_KEEP_BYTES` (devlog.h).
- The P4's 8 KB comes out of its 32 KB LP SRAM.

## Incident ring (L2)

### What it is

A small ring of fixed-size records, each a snapshot of the device at the moment
something went wrong. It survives a panic, a watchdog reset and `esp_restart`, and log
spam can never evict it: only the triggers below write to it, and at most one record per
trigger kind every 10 s. A power-on clears it.

Code: `firmware/player_app/incident_ring.h` (the pure core: layout, CRCs, ring, rate
limit, storm window), `incident_devlog.h` (the `get_device_log` part), `incident.cpp`
(the firmware half: storage, snapshot, panic and shutdown hooks), `incident.h` (the C ABI
the transports call through weak symbols, so the OTA loader links none of it).

### Storage

`RTC_NOINIT_ATTR`, 976 B: a 16 B header and 12 records of 80 B.

| Header field | Type | Meaning |
|---|---|---|
| magic | u32 | `0x31434e49` ("INC1") |
| count | u32 | records captured since the last power-on |
| head | u16 | the slot the next record takes (`count % 12`) |
| boot_count | u16 | boots since the last power-on (this ring's own count) |
| crc32 | u32 | CRC-32 over the 12 bytes above |

At boot:

- **Header valid**: a soft reset. The records are kept and `boot_count` goes up.
- **Magic right, CRC wrong**: a reset tore the header mid-update. `count` is rebuilt
  from the newest valid record's `seq`.
- **Magic wrong**: a power-on (random RAM). The ring is cleared.

Each record carries a CRC-16/CCITT-FALSE over its first 78 bytes, written last. A reset
in the middle of a record's copy costs that record only. A zeroed slot never checks
out.

### Capture

A capture:

1. checks the rate limit for its kind (a panic skips it);
2. builds the record on the caller's stack, from the trigger and the snapshot sources;
3. claims a slot with one atomic add on a counter in ordinary RAM;
4. copies the record in, and writes its CRC last.

It allocates nothing and takes no blocking lock, so it runs from any task, the shutdown
handler and the panic handler. The claim counter is not in LP SRAM: atomic
read-modify-write instructions on the C6's LP SRAM are not something to rely on in the
panic path. `incident_noalloc_test` counts malloc and `new` on the host across
thousands of captures, page reads and reply encodings: zero.

The snapshot sources:

| Source | Fields | Where |
|---|---|---|
| heap | free, largest block, minimum ever free (internal RAM) | `incident.cpp`. The largest-block walk takes the heap's spinlock, so the panic path skips it (0). |
| clock | `wall_s` (0 while the wall clock is unsynced), `uptime_ms` | `lm_clock_wall_get` (players), `esp_timer` |
| firmware | `fw` = major, minor, patch, first byte of the git hash | `build_info.h` |
| loop | `loop_stall_ms`: the longest loopTask gap since the previous record | `lm_incident_loop_gap`, from `loop()` in `main.cpp` / `relay_main.cpp` |
| task | the triggering task's name (3 chars) and its stack high-water mark | FreeRTOS |
| wss sessions | TLS record slots in use; per session: TCP state and flags, unacked bytes, ms since the peer last acknowledged | `lm_incident_fill_net` (`netstack_transport.cpp`). `ns_tcp_slot_inflight` reads a slot without selecting it. |
| Wi-Fi | RSSI, channel, BSSID bytes 4 and 5, ms since our AP's last beacon and last frame | the RX drain. RSSI is known only while frames are reaped with their RX vector (the mesh is on, or an NTP request is out); otherwise it is 0. Beacons the coex shedder frees before the drain sees them don't count. |
| mesh | role (0 off, 1 listening, 2 member, 3 gateway), neighbours heard, backhaul frames waiting | `ns_mesh_get` 12 to 14 (`mesh_ffi.rs`) |
| P4 link | 1 up / 2 down, ms since the P4 was last heard (front end only) | `lm_incident_fill_link` (`frontend_link.cpp`) |

### Triggers

| Kind | Trigger | code | arg |
|---|---|---|---|
| 1 session_close | a session closed (`close_record`, with the close reasons above) with a reason the client didn't choose: 2 tls read, 3 ws protocol, 4 reply write stall, 5 reply write error, 6 pong write, 8 peer gone, 10 handshake fail, 11 alloc fail, 16 record too big | close reason | the error |
| 2 panic | a CPU exception or abort (`-Wl,--wrap=esp_panic_handler`) | `panic_exception_t` | PC |
| 3 watchdog | the task or interrupt watchdog (the same hook; the exception or the reset hint says which) | `panic_exception_t` | PC |
| 4 restart | `esp_restart` (`esp_register_shutdown_handler`): an OTA, a rename, a reboot request | | |
| 5 alloc_fail | an mbedtls allocation the heap refused (`tls_region.cpp`) | | bytes |
| 6 p4_lost | front end: the P4 went quiet on a link that was up | | P4 up edges so far |
| 7 gw_busy | more than 8 BUSY refusals (gateway sends, shares, visitor plays, admin operations, relayed controls) within 10 s | | refusals |
| 8 wifi_lost | our AP deauthenticated or disassociated us while joined | 802.11 reason | |
| 9 loop_stall | one loopTask pass over 500 ms, unless excused (a TLS handshake's ECDHE step runs that long by design) | | ms |
| 10 boot_died | the previous boot died before it finished (the boot mark, `boot_mark.h`): taken once, early in `setup()`; tag `boot@<step>` (6 chars of the step name; the decoder restores it: "Boot died at <step>") | `esp_reset_reason_t` | PC (the panic handler's, or the ROM's saved PC) |
| 15 test | the console's `INCIDENT TEST` | | |

The panic hook runs in IRAM. It takes a record only if the flash cache is on, because
the capture code runs from flash. It also needs 1 KB of headroom on the faulting task's
stack, so a stack overflow can't fault again inside it. It fires once per boot, and then
the real handler runs. Before the ring's record it calls the boot mark's hook
(`lm_bootmark_on_panic`, `main.cpp`), so the next boot's "died at" report carries the
faulting PC and exception (`lm_incident::panic_dispatch`, host-tested).

### Record layout v1 (80 B, little-endian)

The app decodes these records, so the layout is append-only. A new field goes into a new
layout version.

| Offset | Type | Field |
|---|---|---|
| 0 | u8 | kind (0 = empty) |
| 1 | char[11] | tag (NUL-padded, not terminated): `close:8`, `deauth`, `task_wdt`, ... |
| 12 | u32 | uptime_ms |
| 16 | u32 | wall_s (unix seconds; 0 = unsynced) |
| 20 | u32 | fw (major << 24, minor << 16, patch << 8, the git hash's first byte) |
| 24 | u32 | heap_free |
| 28 | u32 | heap_largest (0 = not read: the panic path) |
| 32 | u32 | heap_min (minimum ever free) |
| 36 | i32 | arg (per kind) |
| 40 | u16 | boot_count |
| 42 | u16 | seq (the record's absolute index, low 16 bits) |
| 44 | u16 | loop_stall_ms |
| 46 | u16 | stack_wm (bytes) |
| 48 | u16 | s0_inflight (session 1: unacked bytes) |
| 50 | u16 | s0_ms_since_ack |
| 52 | u16 | s1_inflight (session 2: the front end) |
| 54 | u16 | s1_ms_since_ack |
| 56 | u16 | bssid_suffix (BSSID[4] << 8, BSSID[5]) |
| 58 | u16 | ms_since_beacon |
| 60 | u16 | ms_since_rx |
| 62 | u16 | ms_since_p4 |
| 64 | i8 | rssi (dBm; 0 = unknown) |
| 65 | u8 | channel |
| 66 | u8 | s0_state |
| 67 | u8 | s1_state |
| 68 | u8 | tls_slots |
| 69 | u8 | mesh_role |
| 70 | u8 | mesh_members |
| 71 | u8 | mesh_queue |
| 72 | u8 | p4_link (0 n/a, 1 up, 2 down) |
| 73 | u8 | code (per kind) |
| 74 | char[3] | task |
| 77 | u8 | flags: 1 panic path, 2 mesh on, 4 joined |
| 78 | u16 | crc16 |

- Every ms field saturates at 0xFFFF, which means "65 s or more, or never".
- The session state's low 3 bits are the TCP state. Bit 4 is TLS up, bit 5 WS up, bit 6
  closing, and bit 7 serving a one-shot GET.

### Reading it

`get_device_log{part: DEVICE_LOG_INCIDENTS}` returns `device_log` with these fields:

- `layout` 1 and `record_size` 80.
- `boot_count`: the ring's own count.
- `data`: whole records, oldest first.

Records are paged by absolute index, as `DEVICE_LOG_CLOSES` is. Record `n` is the n-th
captured since the power-on, so `start` is the oldest kept and `end` is the count ever
captured. An `offset` below `start` reads from `start`, and `next == end` means done. A
new record that evicts the oldest never shifts a page under a slow reader. A torn
record ends a page, and the next page skips it.

On the USB console, `INCIDENT` (or `INCIDENT LIST`) prints every record kept, one line
each. `INCIDENT TEST` takes a test record. `INCIDENT PANIC` aborts, which checks the
panic hook on the bench.

### Placement: inside what the OTA loader keeps

The OTA loader keeps only the first 2048 B of the app's RTC no-init block out of its heap
(`boot_mark.h` `kKeepBytes`). Anything past that is overwritten on every loader boot: an
update, a crash-loop recovery, a rollback. The records that must survive one are therefore
pinned at the start of `.rtc_noinit`, in this order, by an `.rtc_noinit.lm_kept.N` section
and the `rtc-first:` rule in `firmware/player_app/ld/esp32c6_iram_to_flash.txt`:

| Offset (C6 player) | Object |
|---|---|
| 0 | boot mark (24 B) |
| 24 | incident ring (976 B) |
| 1000 | safe start count (12 B) |
| 1012 | clock carry (28 B) |
| 1040 | close store (176 B) |
| 1216 .. 4312 | retained device log (3096 B): not kept across a loader stay |

The retained device log is too big for the kept prefix, so it comes back cold after a
loader stay (its CRC rejects it). `//firmware/player_app:rtc_keep_test` reads the player
and loader ELFs and fails if any other RTC no-init object ends past the prefix.

### Cost

Measured on the `-c opt` ELFs, on top of L1:

| | C6 player | C6 front end |
|---|---|---|
| RTC no-init (LP SRAM) | +976 B (3312 → 4288) | +976 B (3280 → 4256) |
| HP heap | -976 B (the LP SRAM is HP heap, `lp-core.md`) | -976 B |
| .bss | about +120 B (rate limiter 68, storm window 20, counters and clocks; Session +8 B) | about +128 B (two sessions) |
| IRAM | 68 B (the panic wrapper) | 68 B |
| flash | about 2.6 KB of code | about 2.7 KB |

The P4 player links the same `:incident`. It has 32 KB of LP SRAM, and no netstack of its
own, so its records carry the heap, the loop, the task and the clock.
