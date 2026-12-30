// The device log's INCIDENTS part (docs/design/device-log.md): one GetDeviceLog page of the
// incident ring as a ServerMessage{device_log}, written straight into the reply buffer from
// the ring (no staging copy). Pure, host-tested (incident_ring_test.cc).
#ifndef FIRMWARE_PLAYER_APP_INCIDENT_DEVLOG_H_
#define FIRMWARE_PLAYER_APP_INCIDENT_DEVLOG_H_

#include "devlog_wire.h"
#include "incident_ring.h"

namespace lm_incident {

// Records are paged by ABSOLUTE index, as the CLOSES part is: record n is the n-th captured
// since the last power-on (its seq is n's low 16 bits). start = the oldest kept, end = the
// records ever captured; an offset below start reads from start (0 = the oldest kept), and
// next == end when done. A new record evicting the oldest never shifts a page under a slow
// reader. `cap_bytes`: the transport's data cap (wss: kMaxBytesWss, or less to fit `cap`).
inline int encode_incidents(const Ring &ring, const lm_devlog::Request &q, uint32_t cap_bytes, uint8_t *out,
                            size_t cap) {
  lm_devlog::Reply r;
  r.part = lm_devlog::kPartIncidents;
  r.source = q.source;
  r.node = q.node;
  const uint32_t max = lm_devlog::clamp_max_bytes(q.max_bytes, cap_bytes);
  const uint32_t end = ring.count(), first_kept = end - ring.stored();
  const uint64_t from = q.offset < first_kept ? first_kept : q.offset > end ? end : q.offset;
  uint32_t first = 0;
  const uint32_t next = ring.segments((uint32_t)(from - first_kept), max, r.seg, r.seg_len, &first);
  r.start = first_kept;
  r.end = end;
  r.offset = first_kept + first;
  r.next = first_kept + next;
  r.layout = kLayout;
  r.record_size = kRecordSize;
  r.boot_count = ring.boot_count();
  return lm_devlog::encode_reply(r, out, cap);
}

}  // namespace lm_incident

#endif  // FIRMWARE_PLAYER_APP_INCIDENT_DEVLOG_H_
