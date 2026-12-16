#pragma once
// How many received TCP bytes the netstack's TLS receive BIO (netstack_transport.cpp
// bio_recv) may hand to mbedtls for one read. Pure, host-tested (tls_bio_rx_test.cc).
//
// Why a policy at all: with CONFIG_MBEDTLS_DYNAMIC_BUFFER the ESP-IDF port reads each
// record's 5-byte header (esp_mbedtls_add_rx_buffer, port/dynamic) into `msg_head[5]`, a
// LOCAL of that function, before it allocates the record buffer. mbedtls_ssl_fetch_input
// keeps `in_left` (header bytes read so far) across a WANT_READ, but the bytes themselves
// live in that dead stack frame: the next call points in_hdr at a fresh msg_head and reads
// only the missing tail. A header split across two BIO reads is therefore rebuilt from
// stack garbage: a bogus type/version (the session dies "silently", a bad record) or a
// bogus length (`Dynamic Impl: alloc(16745..62853 bytes) failed`, or a MAC failure).
// Upstream ESP-IDF master still has this.
//
// It only bites when the in-order TCP data ends 1..4 bytes into a record header at the
// moment mbedtls reads. On a clean link each client TLS record tends to ride in its own
// segment, so segment ends line up with record ends. On a lossy link (hitl-rig-4/5:
// 23..34% Wi-Fi retries) the sender coalesces its backlog into MSS-sized segments and
// re-segments retransmits, and in-order data stalls at arbitrary stream offsets behind a
// hole or at the end of a full receive window. ws_pump reads until WANT_READ, so it then
// reads the 1..4 bytes and the next record is corrupted: video_latency_netstack died
// closed_by_device on every run there.
//
// The rule: a read of at most one record header's worth of bytes is all-or-nothing. That
// guarantees the header fetch is never partial (in_left is 0 or 5), and it cannot stall:
// the bytes are already in flight from the peer, and the receive buffer (4 KB) always has
// room for them. Larger reads (record bodies, which land in the heap record buffer) are
// served partially as before.
#include <cstddef>

constexpr size_t kTlsRecordHeaderLen = 5;  // TLS (not DTLS) record header

// Bytes to copy for an mbedtls read of `want` bytes when `avail` are buffered (0 = return
// MBEDTLS_ERR_SSL_WANT_READ and consume nothing).
inline size_t tls_bio_rx_take(size_t want, size_t avail) {
  if (want == 0 || avail == 0) return 0;
  if (want <= kTlsRecordHeaderLen && avail < want) return 0;  // never split a header
  return want < avail ? want : avail;
}
