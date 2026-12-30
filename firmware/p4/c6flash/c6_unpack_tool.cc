// The lamp's own unpacking code on a host, for c6_bundle_test.py. Reads records from stdin,
// each "u32 op, u32 a, u32 b, a bytes, b bytes", answers each with "u32 ok, u32 n, n bytes":
//   op 0: rv_addr::decode of the first bytes, the second ones being the keep list
//   op 1: c6b::store around the first bytes
//   op 2: c6b::valid of the first bytes, held in a buffer of exactly that size
#include <cstdint>
#include <cstdio>
#include <vector>

#include "firmware/p4/c6flash/c6_bundle_format.h"
#include "firmware/p4/c6flash/rv_addr.h"

static std::vector<uint8_t> take(uint32_t n) {
  std::vector<uint8_t> v(n);
  if (n && fread(v.data(), 1, n, stdin) != n) v.clear();
  return v;
}

int main() {
  uint32_t head[3];
  while (fread(head, 4, 3, stdin) == 3) {
    std::vector<uint8_t> a = take(head[1]), b = take(head[2]);
    uint32_t ok = 1;
    if (head[0] == 0) {
      ok = rv_addr::decode(a.data(), a.size(), b.data(), b.size() / 4);
    } else if (head[0] == 1) {
      std::vector<uint8_t> out(c6b::stored_len(a.size()), 0xEE);
      if (!a.empty()) memcpy(out.data() + out.size() - a.size(), a.data(), a.size());
      c6b::store(out.data(), a.size());
      a = out;
    } else {
      ok = c6b::valid(a.data(), a.size());
      a.clear();
    }
    const uint32_t reply[2] = {ok, (uint32_t)a.size()};
    fwrite(reply, 4, 2, stdout);
    if (!a.empty()) fwrite(a.data(), 1, a.size(), stdout);
    fflush(stdout);
  }
  return 0;
}
