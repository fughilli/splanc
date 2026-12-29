// c6_wipe.h: no erase may touch the bootloader, the table or the flasher; the wipe blanks
// everything else; and a power cut at any sector, or in the middle of one, leaves a C6 that
// boots.
#include "firmware/p4/c6flash/c6_wipe.h"

#include <cstring>
#include <vector>

#include "rr_case.h"

namespace {

constexpr uint32_t kApp0 = 0x70000, kOtadata = 0xE000;

// 4 MB of NOR flash, erased sector by sector upwards. `cut` sectors land, then the power
// goes: the next one is left half erased, and nothing works from then on.
struct Sim {
  std::vector<uint8_t> flash = std::vector<uint8_t>(C6_WIPE_FLASH_END, 0x5a);
  int cut = -1;
  int erased = 0;
  bool off = false;
  bool flasher_answers = true;
  int restarts = 0;
  uint32_t stuck_at = 0;  // a byte that doesn't erase (0 = none)
  std::vector<uint32_t> order;

  Sim() {
    // otadata as the flasher writes it for ota_0 (seq 1), once per sector.
    for (uint32_t s : {kOtadata, kOtadata + 0x1000}) {
      memset(&flash[s], 0xff, 0x1000);
      flash[s] = 1;
    }
  }
  bool same(uint32_t off_, uint32_t len, uint8_t v) const {
    // The first byte is v and every byte equals the one before it.
    return flash[off_] == v && memcmp(&flash[off_], &flash[off_ + 1], len - 1) == 0;
  }
};

int sim_erase(void* c, uint32_t off, uint32_t len) {
  Sim& s = *static_cast<Sim*>(c);
  if (s.off) return -1;
  s.order.push_back(off);
  for (uint32_t at = off; at < off + len; at += C6_WIPE_SECTOR) {
    const bool last = s.cut >= 0 && s.erased == s.cut;
    memset(&s.flash[at], 0xff, last ? C6_WIPE_SECTOR / 2 : C6_WIPE_SECTOR);
    if (last) {
      s.off = true;
      return -1;
    }
    s.erased++;
  }
  if (s.stuck_at >= off && s.stuck_at < off + len) s.flash[s.stuck_at] = 0;
  return 0;
}

// Any function of the bytes that tells blank from not blank does for MD5 here.
void digest(const uint8_t* p, uint32_t len, uint8_t out[16]) {
  uint64_t h = 1469598103934665603ull;
  for (uint32_t i = 0; i < len; i += sizeof h) {
    uint64_t w = ~0ull;
    if (p) memcpy(&w, p + i, sizeof w);
    h = (h ^ w) * 1099511628211ull;
  }
  memset(out, 0, 16);
  memcpy(out, &h, sizeof h);
}

int sim_md5(void* c, uint32_t off, uint32_t len, uint8_t out[16]) {
  Sim& s = *static_cast<Sim*>(c);
  if (s.off) return -1;
  digest(&s.flash[off], len, out);
  return 0;
}

void sim_blank(void*, uint32_t len, uint8_t out[16]) { digest(nullptr, len, out); }

int sim_restart(void* c) {
  Sim& s = *static_cast<Sim*>(c);
  s.restarts++;
  return s.flasher_answers && s.same(kOtadata, 0x2000, 0xff) ? 0 : -300;
}

C6WipeOps ops(Sim& s) { return {&s, sim_erase, sim_md5, sim_blank, sim_restart, nullptr}; }

bool kept_intact(const Sim& s) {
  for (const C6Range& k : kC6WipeKeep)
    if (!s.same(k.off, k.len, 0x5a)) return false;
  return true;
}

enum Boot { FLASHER, FRONT_END, UNSURE };

// What the bootloader starts. Blank otadata: the factory app. Otherwise it may pick ota_0,
// or not (a torn entry): sure to boot only while ota_0 is whole. This doesn't count on the
// bootloader noticing a torn ota_0 and falling back.
Boot boots(const Sim& s) {
  if (s.same(kOtadata, 0x2000, 0xff)) return FLASHER;
  return s.same(kApp0, 0x2A0000, 0x5a) ? FRONT_END : UNSURE;
}

}  // namespace

RR_CASE(an_erase_that_touches_a_kept_range_is_refused) {
  for (const C6Range& k : kC6WipeKeep) {
    RR_CHECK(!c6_wipe_allowed(k.off, k.len));
    RR_CHECK(!c6_wipe_allowed(k.off, 0x1000));                  // its first sector
    RR_CHECK(!c6_wipe_allowed(k.off + k.len - 0x1000, 0x1000));  // its last
    RR_CHECK(!c6_wipe_allowed(k.off + k.len - 0x1000, 0x2000));  // running out of it
    if (k.off) RR_CHECK(!c6_wipe_allowed(k.off - 0x1000, 0x2000));  // running into it
  }
  RR_CHECK(!c6_wipe_allowed(0, C6_WIPE_FLASH_END));  // the whole flash
  RR_CHECK(!c6_wipe_allowed(0xE000, 0x70000));       // right across the flasher
}

RR_CASE(an_odd_or_overlong_range_is_refused) {
  RR_CHECK(!c6_wipe_allowed(0xE000, 0));
  RR_CHECK(!c6_wipe_allowed(0xE001, 0x1000));
  RR_CHECK(!c6_wipe_allowed(0xE000, 0x800));
  RR_CHECK(!c6_wipe_allowed(0x3FF000, 0x2000));
  RR_CHECK(!c6_wipe_allowed(0xFFFFF000u, 0x2000));  // wraps 32 bits
}

RR_CASE(a_refused_erase_never_reaches_the_flash) {
  Sim s;
  for (const C6Range& k : kC6WipeKeep) RR_CHECK(c6_wipe_erase(ops(s), k.off, 0x1000) == C6_WIPE_REFUSED);
  RR_CHECK(s.order.empty());
}

RR_CASE(the_two_lists_cover_the_flash_without_overlap) {
  std::vector<int> seen(C6_WIPE_FLASH_END / C6_WIPE_SECTOR, 0);
  for (const C6Range& r : kC6WipeKeep)
    for (uint32_t a = r.off; a < r.off + r.len; a += C6_WIPE_SECTOR) seen[a / C6_WIPE_SECTOR]++;
  for (const C6Range& r : kC6WipeErase) {
    RR_CHECK(c6_wipe_allowed(r.off, r.len));
    for (uint32_t a = r.off; a < r.off + r.len; a += C6_WIPE_SECTOR) seen[a / C6_WIPE_SECTOR]++;
  }
  bool once = true;
  for (int n : seen) once &= n == 1;
  RR_CHECK(once);
}

RR_CASE(a_wipe_blanks_everything_else_and_leaves_the_flasher_to_boot) {
  Sim s;
  RR_CHECK(c6_wipe(ops(s)) == C6_WIPE_OK);
  for (const C6Range& r : kC6WipeErase) RR_CHECK(s.same(r.off, r.len, 0xff));
  RR_CHECK(kept_intact(s));
  RR_CHECK(boots(s) == FLASHER);
  RR_CHECK(s.order.front() == kOtadata);
}

RR_CASE(nothing_but_otadata_goes_if_the_flasher_does_not_start_from_it) {
  Sim s;
  s.flasher_answers = false;
  RR_CHECK(c6_wipe(ops(s)) == -300);
  RR_CHECK(s.restarts == 1);
  RR_CHECK(kept_intact(s));
  for (const C6Range& r : kC6WipeErase)
    if (r.off != kOtadata) RR_CHECK(s.same(r.off, r.len, 0x5a));
}

RR_CASE(a_byte_that_stays_is_reported) {
  for (const C6Range& r : kC6WipeErase) {
    Sim s;
    s.stuck_at = r.off + r.len - 1;
    RR_CHECK(c6_wipe(ops(s)) == C6_WIPE_NOT_BLANK);
  }
}

RR_CASE(a_power_cut_at_any_sector_leaves_a_c6_that_boots) {
  int sectors = 0;
  for (const C6Range& r : kC6WipeErase) sectors += r.len / C6_WIPE_SECTOR;
  int unsure = 0, damaged = 0, silent = 0, not_resumed = 0;
  for (int cut = 0; cut < sectors; cut++) {
    Sim s;
    s.cut = cut;
    silent += c6_wipe(ops(s)) == C6_WIPE_OK;
    unsure += boots(s) == UNSURE;
    damaged += !kept_intact(s);
    // Power back: the wipe starts over and finishes.
    s.cut = -1;
    s.off = false;
    not_resumed += c6_wipe(ops(s)) != C6_WIPE_OK || boots(s) != FLASHER;
  }
  RR_CHECK(unsure == 0);
  RR_CHECK(damaged == 0);
  RR_CHECK(silent == 0);
  RR_CHECK(not_resumed == 0);
}

int main(int argc, char** argv) { return rr::RunCases(argc, argv, "c6_wipe"); }
