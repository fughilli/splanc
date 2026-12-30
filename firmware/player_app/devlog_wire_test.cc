// Host tests for the device log's wire codec (devlog_wire.h). The golden frames here are the
// same hex web/tests/devlogWire.test.ts checks against protobuf-es (the app's codec), so the
// hand-rolled C++ and the generated TS agree byte for byte.
#include "firmware/player_app/devlog_wire.h"

#include <cassert>
#include <cstdio>
#include <cstring>
#include <string>

#include "rr_case.h"

using namespace lm_devlog;

namespace {

std::string hex(const uint8_t *p, size_t n) {
  static const char *k = "0123456789abcdef";
  std::string s;
  for (size_t i = 0; i < n; i++) s += k[p[i] >> 4], s += k[p[i] & 15];
  return s;
}

size_t unhex(const char *h, uint8_t *out) {
  size_t n = 0;
  auto v = [](char c) { return c <= '9' ? c - '0' : c - 'a' + 10; };
  for (; h[0] && h[1]; h += 2) out[n++] = (uint8_t)(v(h[0]) << 4 | v(h[1]));
  return n;
}

// -- golden frames (web/tests/devlogWire.test.ts holds the same) -------------------------

// ClientMessage{get_device_log: {part: CLOSES, offset: 300, max_bytes: 512, source: 1}}
const char kReqHex[] = "8a0a0a080110ac021880042001";
// ServerMessage{device_log: TEXT page, source 1}
const char kTextHex[] = "ea041b1001206428e42030e41838eb184207626f6f740a6f6b5807608010";
// ServerMessage{device_log: CLOSES page}
const char kClosesHex[] =
    "ea04220801280930053806420c0d0100000a000000e80300004801500c58026a0402000100";
// ServerMessage{device_log: an error}
const char kErrorHex[] = "ea041108021801720b756e737570706f72746564";

std::string strip(const char *s) {
  std::string o;
  for (; *s; s++)
    if (*s != ' ') o += *s;
  return o;
}

void test_parse_golden_request() {
  uint8_t f[64];
  const std::string h = strip(kReqHex);
  const size_t n = unhex(h.c_str(), f);
  Request r;
  assert(parse_request(f, n, &r));
  assert(r.part == kPartCloses);
  assert(r.offset == 300);
  assert(r.max_bytes == 512);
  assert(r.source == 1);
  assert(r.node == 0);
}

void test_parse_rejects_other_arms_and_junk() {
  Request r;
  // ClientMessage{get_tls_info: {}} (field 45).
  const uint8_t tls[] = {0xea, 0x02, 0x00};
  assert(!parse_request(tls, sizeof tls, &r));
  // Truncated: the arm's length runs past the frame.
  const uint8_t cut[] = {0x8a, 0x0a, 0x05, 0x08, 0x01};
  assert(!parse_request(cut, sizeof cut, &r));
  // An over-long varint.
  const uint8_t bad[] = {0x8a, 0x0a, 0x0b, 0x10, 0xff, 0xff, 0xff, 0xff, 0xff,
                         0xff, 0xff, 0xff, 0xff, 0xff, 0x01};
  assert(!parse_request(bad, sizeof bad, &r));
  assert(!parse_request(nullptr, 0, &r));
}

void test_parse_empty_and_unknown_fields() {
  Request r;
  r.part = 9;
  // get_device_log{} : all defaults.
  const uint8_t empty[] = {0x8a, 0x0a, 0x00};
  assert(parse_request(empty, sizeof empty, &r));
  assert(r.part == 0 && r.offset == 0 && r.max_bytes == 0 && r.source == 0 && r.node == 0);
  // A future field 9 (bytes "ab") and field 6 fixed32 are skipped; node = 7 is kept.
  const uint8_t fut[] = {0x8a, 0x0a, 0x0b, 0x4a, 0x02, 'a', 'b', 0x35, 1, 2, 3, 4, 0x28, 0x07};
  assert(parse_request(fut, sizeof fut, &r));
  assert(r.node == 7);
  // A big uint64 offset.
  uint8_t big[32] = {0x8a, 0x0a, 0};
  size_t i = 3;
  big[i++] = 0x10;
  i += put_varint(big + i, 0x123456789abcULL);
  big[2] = (uint8_t)(i - 3);
  assert(parse_request(big, i, &r));
  assert(r.offset == 0x123456789abcULL);
}

void test_encode_golden_text() {
  Reply r;
  r.part = kPartText;
  r.source = 1;
  r.start = 100;
  r.end = 4196;
  r.offset = 3172;
  r.next = 3179;
  // A wrapped ring: two segments.
  static const uint8_t a[] = {'b', 'o', 'o'};
  static const uint8_t b[] = {'t', '\n', 'o', 'k'};
  r.seg[0] = a, r.seg_len[0] = sizeof a;
  r.seg[1] = b, r.seg_len[1] = sizeof b;
  r.boot_count = 7;
  r.boot_start = 2048;
  uint8_t out[128];
  const int n = encode_reply(r, out, sizeof out);
  assert(n > 0 && (size_t)n == reply_size(r));
  printf("text  %s\n", hex(out, (size_t)n).c_str());
  assert(hex(out, (size_t)n) == strip(kTextHex));
  // Too small a buffer: refused, nothing claimed.
  assert(encode_reply(r, out, (size_t)n - 1) == -1);
}

void test_encode_golden_closes() {
  Reply r;
  r.part = kPartCloses;
  r.start = 0;
  r.end = 9;
  r.offset = 5;
  r.next = 6;
  // One 12-byte close record: reason 13 (takeover), session 1, ws up, flags 0, err 10,
  // uptime 1000 ms.
  static const uint8_t rec[12] = {13, 1, 0, 0, 10, 0, 0, 0, 0xe8, 0x03, 0, 0};
  r.seg[0] = rec, r.seg_len[0] = sizeof rec;
  r.layout = 1;
  r.record_size = 12;
  r.boot_count = 2;
  static const uint8_t ctr[4] = {2, 0, 1, 0};
  r.counters = ctr, r.counters_len = sizeof ctr;
  uint8_t out[128];
  const int n = encode_reply(r, out, sizeof out);
  printf("close %s\n", hex(out, (size_t)n).c_str());
  assert(hex(out, (size_t)n) == strip(kClosesHex));
}

void test_encode_golden_error() {
  Request q;
  q.part = kPartIncidents;
  q.node = 1;
  uint8_t out[64];
  const int n = encode_error(q, "unsupported", out, sizeof out);
  printf("error %s\n", hex(out, (size_t)n).c_str());
  assert(hex(out, (size_t)n) == strip(kErrorHex));
}

void test_full_page_fits_the_relay_buffer() {
  // A 1 KiB page with every header field at its widest fits the smallest reply buffer
  // (the front end's 2048 B tx), with room to spare.
  static uint8_t data[kMaxBytesWss];
  static uint8_t ctr[64];
  Reply r;
  r.part = kPartCloses;
  r.source = 1;
  r.node = 0xffffffffu;
  r.start = r.end = r.offset = r.next = r.boot_start = ~0ull;
  r.seg[0] = data, r.seg_len[0] = sizeof data;
  r.layout = r.record_size = r.boot_count = 0xffffffffu;
  r.counters = ctr, r.counters_len = sizeof ctr;
  r.error = "unsupported_source";
  const size_t n = reply_size(r);
  assert(n < 1024 + 192);
  static uint8_t out[2048];
  assert(encode_reply(r, out, sizeof out) == (int)n);
  // The frame decodes as one ServerMessage arm 77 spanning the whole frame.
  const uint8_t *b = nullptr;
  size_t bl = 0;
  assert(envelope_arm(out, n, &b, &bl) == kArmDeviceLog);
  assert(b + bl == out + n);
}

void test_route_by_source() {
  Request q;
  q.source = 0;
  assert(route(q, Chip::kPlayer) == Route::kLocal);
  assert(route(q, Chip::kFrontEnd) == Route::kLocal);  // the front end's own ring, P4 up or not
  assert(route(q, Chip::kP4) == Route::kLocal);
  q.source = 1;
  assert(route(q, Chip::kFrontEnd) == Route::kForwardP4);
  assert(route(q, Chip::kP4) == Route::kLocal);  // what the front end forwarded
  assert(route(q, Chip::kPlayer) == Route::kBadSource);
  // The P4's telemetry: the front end answers from its HEARTBEAT copy (#1424).
  q.part = kPartTelemetry;
  assert(route(q, Chip::kFrontEnd) == Route::kLocal);
  assert(route(q, Chip::kPlayer) == Route::kBadSource);
  q.part = kPartText;
  q.source = 2;
  assert(route(q, Chip::kFrontEnd) == Route::kBadSource);
  assert(route(q, Chip::kP4) == Route::kBadSource);
}

void test_clamp() {
  assert(clamp_max_bytes(0, 1024) == 1024);
  assert(clamp_max_bytes(100, 1024) == 100);
  assert(clamp_max_bytes(5000, 1024) == 1024);
}

}  // namespace

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "devlog_wire",
                      {
                          {"parse_golden_request", test_parse_golden_request},
                          {"parse_rejects_other_arms_and_junk", test_parse_rejects_other_arms_and_junk},
                          {"parse_empty_and_unknown_fields", test_parse_empty_and_unknown_fields},
                          {"encode_golden_text", test_encode_golden_text},
                          {"encode_golden_closes", test_encode_golden_closes},
                          {"encode_golden_error", test_encode_golden_error},
                          {"full_page_fits_the_relay_buffer", test_full_page_fits_the_relay_buffer},
                          {"route_by_source", test_route_by_source},
                          {"clamp", test_clamp},
                      });
}
