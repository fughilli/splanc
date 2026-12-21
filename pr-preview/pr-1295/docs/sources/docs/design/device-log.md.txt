# Device log

A lamp keeps a small log across reboots, and the reason each of its wss sessions
closed. The app (or an agent) reads them over the control link with one protocol arm.
Feature `device_log`.

Status: L1 (this) serves the log text and the session closes on the C6 player, the P4's
C6 front end and the P4. The incident ring (L2) and mesh members (L3) come later.

## Protocol

`ClientMessage.get_device_log = 161` and `ServerMessage.device_log = 77`
(`shared/protocol/proto/ledmapper.proto`).

- `part`:
  - `DEVICE_LOG_TEXT`: the retained log text;
  - `DEVICE_LOG_CLOSES`: session-close records and counters;
  - `DEVICE_LOG_INCIDENTS`: the incident ring (L2; until then `error = "unsupported"`).
- Paging:
  - `offset` is a byte position (TEXT) or a record index (CLOSES).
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

- Every byte written to `Log()` also goes to a keep ring (`devlog_keep.h` `KeepRing`,
  tapped in `serial_log.h` under the log's mutex).
  - The ring keeps plain `\n` (no CR).
- Storage:
  - `RTC_NOINIT_ATTR`: survives a software reset, a panic and a watchdog.
  - C6 images: 3072 B. P4: 8192 B.
  - Header `{magic, boot_count, head (u64 absolute position), crc32}`.
- At boot (`lm_devlog::boot()`, the first line of `setup()`):
  - With a valid magic and CRC the content is kept and `boot_count` goes up.
  - Otherwise (a power-on, another image's layout) the ring is cleared.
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
| 13 | takeover | an idle session handed to a newcomer (WS 4001) |
| 14 | tcp rst | the peer's RST, no other reason named |
| 15 | tcp fin | the peer's FIN, no TLS / WS close first |
| 16 | record too big | an inbound frame or request larger than the reassembly buffer |
| 17 | app drop | `lm_ws_dispatch` < 0: the app or the relay asks to drop the session |
| 18 | link lost | deauth / disassoc (err = the 802.11 reason), a re-join, new credentials |
| 19 | served | a one-shot GET (cert page, `/.well-known/splanc.json`) served |
| 20 | reclaim | a served-and-closing slot whose FIN never came (8 s) |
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
| C6 player (`main.cpp` `devlog_reply`, ahead of the player core) | own ring | own store | unsupported (L2) |
| C6 front end (`relay_main.cpp` `devlog_reply`) | source 0: own ring, P4 up or not; source 1: forwarded | source 0: own store | unsupported |
| P4 (`main.cpp`, `LM_LINK`) | own ring (source 0 or 1) | unsupported (its sessions are the front end's) | unsupported |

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
