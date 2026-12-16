// Host repro for the lossy-link TLS stream corruption (hitl-rig-4/5 video_latency_netstack,
// closed_by_device + `Dynamic Impl: alloc(16745.. bytes) failed`). See tls_bio_rx.h.
//
// The reader below models exactly what the C6 runs for each record: the ESP-IDF dynamic
// buffer port (esp_mbedtls_add_rx_buffer) fetching the 5-byte header into a stack local
// through mbedtls_ssl_fetch_input, then the body into the heap record buffer, driven like
// netstack_transport.cpp's ws_pump (read until WANT_READ after every arrival). The TCP
// side delivers the client's records in arbitrary chunks (re-segmented retransmits, holes,
// a full window), from a fixed-seed PRNG: deterministic, no timing.
#include "firmware/player_app/tls_bio_rx.h"

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <vector>

#include "rr_case.h"

namespace {

struct Rng {
  uint32_t s;
  uint32_t next() {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return s;
  }
  uint32_t below(uint32_t n) { return n ? next() % n : 0; }
};

constexpr size_t kMaxRecord = 16384 + 256;  // MBEDTLS_SSL_IN_CONTENT_LEN + expansion

// The client's byte stream: TLS application-data records (header + opaque body).
struct Stream {
  std::vector<uint8_t> bytes;
  std::vector<size_t> lens;  // body length of each record
};

Stream make_stream(Rng &rng, int records) {
  Stream s;
  for (int i = 0; i < records; ++i) {
    // ~1.2 KB video records (#832's probe) mixed with small control frames.
    const size_t len = rng.below(4) == 0 ? 20 + rng.below(100) : 1000 + rng.below(400);
    s.lens.push_back(len);
    const uint8_t hdr[5] = {0x17, 0x03, 0x03, uint8_t(len >> 8), uint8_t(len)};
    s.bytes.insert(s.bytes.end(), hdr, hdr + 5);
    for (size_t k = 0; k < len; ++k) s.bytes.push_back(uint8_t(i * 31 + k * 7));
  }
  return s;
}

// The TCP receive buffer the BIO reads from, and the BIO itself.
struct Bio {
  std::deque<uint8_t> rx;
  bool gated;
  // Returns bytes copied; 0 = WANT_READ.
  size_t recv(uint8_t *dst, size_t want) {
    const size_t n = gated ? tls_bio_rx_take(want, rx.size()) : (want < rx.size() ? want : rx.size());
    for (size_t i = 0; i < n; ++i) {
      dst[i] = rx.front();
      rx.pop_front();
    }
    return n;
  }
};

enum class Rd { kRecord, kWantRead, kBadRecord, kAllocFailed };

// One mbedtls_ssl_read's record fetch under CONFIG_MBEDTLS_DYNAMIC_BUFFER.
struct DynamicRx {
  bool have_buf = false;  // ssl->in_buf allocated (header complete)
  size_t in_left = 0;     // ssl->in_left: survives a WANT_READ
  size_t msglen = 0;
  std::vector<uint8_t> buf = std::vector<uint8_t>(5 + kMaxRecord);

  Rd read(Bio &bio, Rng &stack) {
    if (!have_buf) {
      // esp_mbedtls_add_rx_buffer: `unsigned char msg_head[5];` on a fresh stack frame,
      // whatever the previous calls left there.
      uint8_t msg_head[5];
      for (uint8_t &b : msg_head) b = uint8_t(stack.next());
      // mbedtls_ssl_fetch_input(ssl, 5): reads to ssl->in_hdr + ssl->in_left.
      while (in_left < 5) {
        const size_t r = bio.recv(msg_head + in_left, 5 - in_left);
        if (r == 0) return Rd::kWantRead;  // in_left kept, msg_head's bytes lost
        in_left += r;
      }
      // esp_mbedtls_parse_record_header takes the length as is and the record buffer is
      // allocated from it; mbedtls validates type/version only afterwards.
      msglen = (size_t(msg_head[3]) << 8) | msg_head[4];
      if (msglen > kMaxRecord) return Rd::kAllocFailed;  // "Dynamic Impl: alloc(..) failed"
      if (msg_head[0] != 0x17 || msg_head[1] != 0x03 || msg_head[2] != 0x03) return Rd::kBadRecord;
      std::memcpy(buf.data(), msg_head, 5);
      have_buf = true;
    }
    while (in_left < 5 + msglen) {
      const size_t r = bio.recv(buf.data() + in_left, 5 + msglen - in_left);
      if (r == 0) return Rd::kWantRead;
      in_left += r;
    }
    have_buf = false;
    in_left = 0;
    return Rd::kRecord;
  }
};

struct Result {
  int records = 0;     // delivered intact
  int corrupted = 0;   // bad record / alloc failure / wrong body: the device would close
  int big_alloc = 0;   // of those, a bogus length over 16 KB
};

// Stream `records` records through a lossy link into the reader; stops at the first
// corruption (the device closes the connection there).
Result run(uint32_t seed, int records, bool gated) {
  Rng rng{seed};
  Rng stack{seed ^ 0x5bd1e995u};
  const Stream s = make_stream(rng, records);
  Bio bio{{}, gated};
  DynamicRx rx;
  Result res;
  size_t sent = 0, rec = 0, rec_off = 0;
  int steps = 0;
  while (rec < s.lens.size()) {
    RR_CHECK(++steps < 4 * records + 100000);
    // TCP: the next in-order chunk becomes readable. Its end falls at an arbitrary stream
    // offset: an MSS-sized coalesced or re-segmented retransmit, the edge of a hole that a
    // later retransmit fills, or the end of a full 4 KB window.
    if (sent < s.bytes.size() && bio.rx.size() < 4096) {
      size_t n = 1 + rng.below(rng.below(3) == 0 ? 8 : 1400);
      n = std::min({n, s.bytes.size() - sent, 4096 - bio.rx.size()});
      bio.rx.insert(bio.rx.end(), s.bytes.begin() + long(sent), s.bytes.begin() + long(sent + n));
      sent += n;
    }
    // ws_pump: read records until WANT_READ.
    for (;;) {
      const Rd r = rx.read(bio, stack);
      if (r == Rd::kWantRead) break;
      if (r != Rd::kRecord) {
        res.corrupted++;
        if (r == Rd::kAllocFailed) res.big_alloc++;
        return res;
      }
      const bool same = rx.msglen == s.lens[rec] &&
                        std::memcmp(rx.buf.data(), s.bytes.data() + rec_off, 5 + rx.msglen) == 0;
      if (!same) {
        res.corrupted++;
        return res;
      }
      rec_off += 5 + rx.msglen;
      rec++;
      res.records++;
    }
  }
  return res;
}

void policy_table() {
  RR_CHECK(tls_bio_rx_take(5, 0) == 0);
  RR_CHECK(tls_bio_rx_take(5, 4) == 0);  // a partial header waits
  RR_CHECK(tls_bio_rx_take(5, 5) == 5);
  RR_CHECK(tls_bio_rx_take(5, 900) == 5);
  RR_CHECK(tls_bio_rx_take(3, 2) == 0);  // a header tail (or tiny body tail) waits too
  RR_CHECK(tls_bio_rx_take(3, 3) == 3);
  RR_CHECK(tls_bio_rx_take(1200, 700) == 700);  // bodies are served partially
  RR_CHECK(tls_bio_rx_take(6, 1) == 1);
  RR_CHECK(tls_bio_rx_take(0, 10) == 0);
}

// Without the policy the model reproduces the field failure: the partial header read
// corrupts the stream (and some of those are the >16 KB bogus lengths seen on rig-4/5).
void ungated_bio_corrupts_the_stream() {
  int corrupt_runs = 0, big = 0;
  for (uint32_t seed = 1; seed <= 50; ++seed) {
    const Result r = run(seed * 0x9e3779b1u | 1, 3000, false);
    corrupt_runs += r.corrupted;
    big += r.big_alloc;
  }
  std::printf("ungated: %d/50 runs corrupted, %d with a >16 KB bogus length\n", corrupt_runs, big);
  RR_CHECK(corrupt_runs >= 45);
  RR_CHECK(big > 0);
}

// With it, every record of every run arrives intact.
void gated_bio_delivers_every_record() {
  for (uint32_t seed = 1; seed <= 50; ++seed) {
    const Result r = run(seed * 0x9e3779b1u | 1, 3000, true);
    RR_CHECK(r.corrupted == 0);
    RR_CHECK(r.records == 3000);
  }
}

}  // namespace

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "tls_bio_rx", {
    {"policy_table", policy_table},
    {"ungated_bio_corrupts_the_stream", ungated_bio_corrupts_the_stream},
    {"gated_bio_delivers_every_record", gated_bio_delivers_every_record},
  });
}
