// Host unit tests for the boot-progress mark (boot_mark.h).
#include "firmware/player_app/boot_mark.h"

#include <cassert>
#include <cstring>

#include "rr_case.h"

using namespace lm_bootmark;

namespace {

// LP RAM as the two images see it: the app's .rtc_noinit at the start, the mark somewhere in it.
struct Lp {
  alignas(4) uint8_t keep[kKeepBytes];
  Mark *mark() { return reinterpret_cast<Mark *>(keep + 40); }
};

void test_power_on_random_ram_reports_nothing() {
  Lp lp;
  for (size_t i = 0; i < sizeof lp.keep; i++) lp.keep[i] = (uint8_t)(i * 37 + 11);
  Mark prev;
  begin(lp.mark(), &prev, 0x3f8dfdec);
  assert(!valid(prev) && !died(prev));
  assert(valid(*lp.mark()) && lp.mark()->step == kStartup && lp.mark()->boots == 1);
}

// The 2026-12-20 ota_gate case: the app dies in setup() (TG1 WDT, no panic output), the
// bootloader rolls back, the loader finds the mark and stamps what it saw, the next app boot
// reports it once.
void test_boot_dies_loader_stamps_next_boot_reports_once() {
  Lp lp;
  memset(lp.keep, 0, sizeof lp.keep);
  Mark prev;
  begin(lp.mark(), &prev, 0x3f8dfdec);
  step(lp.mark(), kSetup);
  step(lp.mark(), kFlashSuspend);
  step(lp.mark(), kOtaBoot);
  // ... the reset. The loader boots: its heap leaves the kept block alone.
  Mark *m = find(lp.keep, sizeof lp.keep);
  assert(m == lp.mark());
  assert(died(*m));
  assert(loader_stamp(m, 5 /* ESP_RST_INT_WDT */, 0x40800128));
  assert(!loader_stamp(m, 3, 0x1234));  // once
  char line[160];
  format(*m, line, sizeof line);
  assert(strstr(line, "died at step 5 (ota_boot) reset=5 pc=0x40800128") != nullptr);
  assert(strstr(line, "pc_from=rom") != nullptr);
  // The next app boot (a reinstall): it reports the stamped mark and starts clean.
  begin(lp.mark(), &prev, 0x55e4286d);
  assert(died(prev) && prev.step == kOtaBoot && prev.rst == 5 && prev.pc == 0x40800128);
  assert(prev.flags & kFlagLoaderSeen);
  assert(lp.mark()->boots == 2 && lp.mark()->step == kStartup && lp.mark()->rst == 0);
  // That boot finishes: the one after has nothing to report.
  step(lp.mark(), kLoop);
  step(lp.mark(), kClean);
  begin(lp.mark(), &prev, 0x55e4286d);
  assert(valid(prev) && !died(prev));
}

void test_planned_restart_is_clean() {
  Lp lp;
  memset(lp.keep, 0, sizeof lp.keep);
  Mark prev;
  begin(lp.mark(), &prev, 1);
  step(lp.mark(), kLoop);
  step(lp.mark(), kClean);  // the shutdown handler, before esp_restart into the loader
  Mark *m = find(lp.keep, sizeof lp.keep);
  assert(m && !died(*m) && !loader_stamp(m, 3, 0x42000000));
}

void test_panic_pc_wins_over_rom_pc() {
  Lp lp;
  memset(lp.keep, 0, sizeof lp.keep);
  Mark prev;
  begin(lp.mark(), &prev, 1);
  step(lp.mark(), kNetwork);
  panic_pc(lp.mark(), 0x42012345, 2);
  panic_pc(lp.mark(), 0x40800126, 7);  // a nested fault keeps the first
  Mark *m = find(lp.keep, sizeof lp.keep);
  assert(loader_stamp(m, 4, 0x40800126));
  assert(m->pc == 0x42012345 && m->exc == 2);
  char line[160];
  format(*m, line, sizeof line);
  assert(strstr(line, "(network)") && strstr(line, "pc_from=panic"));
}

void test_torn_mark_is_ignored() {
  Lp lp;
  memset(lp.keep, 0, sizeof lp.keep);
  Mark prev;
  begin(lp.mark(), &prev, 1);
  step(lp.mark(), kTls);
  lp.mark()->step = kBle;  // a reset between the store and the crc
  assert(find(lp.keep, sizeof lp.keep) == nullptr);
  begin(lp.mark(), &prev, 1);
  assert(!died(prev) && lp.mark()->boots == 1);
}

void test_names_and_fw_id() {
  assert(strcmp(step_name(kOtaBoot), "ota_boot") == 0);
  assert(strcmp(step_name(kLoop), "loop") == 0);
  assert(strcmp(step_name(kClean), "clean") == 0);
  assert(strcmp(step_name(999), "?") == 0);
  assert(fw_id("3f8dfdec") == 0x3f8dfdecu);
  assert(fw_id("unknown") == 0);
}

}  // namespace

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "boot_mark",
                      {
                          {"power_on_random_ram_reports_nothing", test_power_on_random_ram_reports_nothing},
                          {"boot_dies_loader_stamps_next_boot_reports_once",
                           test_boot_dies_loader_stamps_next_boot_reports_once},
                          {"planned_restart_is_clean", test_planned_restart_is_clean},
                          {"panic_pc_wins_over_rom_pc", test_panic_pc_wins_over_rom_pc},
                          {"torn_mark_is_ignored", test_torn_mark_is_ignored},
                          {"names_and_fw_id", test_names_and_fw_id},
                      });
}
