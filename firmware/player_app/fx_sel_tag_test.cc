// Host test for fx_sel_tag.h: a stored selection is replayed at boot only onto the effect it
// was made for, at every power-cut point of an effect save and in either write order.
#include "firmware/player_app/fx_sel_tag.h"

#include <cassert>
#include <cstdio>
#include <optional>
#include <string>
#include <vector>

namespace {

uint32_t crc_of(const std::string &fx) {  // any stable digest stands in for CRC-32 here
  uint32_t h = 2166136261u;
  for (unsigned char c : fx) h = (h ^ c) * 16777619u;
  return fx.empty() ? 0 : h;
}

std::string tagged(const std::string &fx, const std::string &frame) {
  uint8_t t[fx_sel_tag::kLen];
  fx_sel_tag::encode(crc_of(fx), t);
  return std::string(reinterpret_cast<const char *>(t), sizeof t) + frame;
}

// The flash: fx.pb ("" = none) and fx_sel.pb (nullopt = none).
struct Flash {
  std::string fx;
  std::optional<std::string> sel;
};

// What boot replays: the effect, and the selection frame replayed onto it (or "").
std::string boot(const Flash &f) {
  if (!f.sel) return f.fx + "|";
  size_t off = 0;
  const auto &s = *f.sel;
  auto how = fx_sel_tag::check(reinterpret_cast<const uint8_t *>(s.data()), s.size(), crc_of(f.fx), &off);
  if (how == fx_sel_tag::Replay::kStale) return f.fx + "|";
  return f.fx + "|" + s.substr(off);
}

}  // namespace

int main() {
  {  // encode / check
    std::string t = tagged("A", "selA");
    size_t off = 9;
    assert(fx_sel_tag::check(reinterpret_cast<const uint8_t *>(t.data()), t.size(), crc_of("A"), &off) ==
               fx_sel_tag::Replay::kMatch &&
           off == fx_sel_tag::kLen);
    assert(fx_sel_tag::check(reinterpret_cast<const uint8_t *>(t.data()), t.size(), crc_of("B"), &off) ==
           fx_sel_tag::Replay::kStale);
    // An older firmware's file (no tag): replayed whole, as before.
    std::string legacy = "\x0a\x03sel";
    assert(fx_sel_tag::check(reinterpret_cast<const uint8_t *>(legacy.data()), legacy.size(), 0, &off) ==
               fx_sel_tag::Replay::kLegacy &&
           off == 0);
    // A tag with no frame after it: nothing to replay.
    std::string empty = tagged("A", "");
    assert(fx_sel_tag::check(reinterpret_cast<const uint8_t *>(empty.data()), empty.size(), crc_of("A"), &off) ==
           fx_sel_tag::Replay::kStale);
    // No fx.pb (a built-in effect selected): tag 0 matches "none".
    std::string none = tagged("", "selBuiltin");
    assert(boot({"", none}) == "|selBuiltin");
  }
  // An effect save (A with its selection -> B), a power cut after each flash op, in both
  // orders of fx.pb and the old selection's removal; then B's own selection saved later.
  // Never B with A's selection; A's selection only ever on A.
  for (bool fx_first : {true, false}) {
    std::vector<Flash> cuts;
    Flash f{"A", tagged("A", "selA")};
    cuts.push_back(f);
    if (fx_first) {
      f.fx = "B";
      cuts.push_back(f);
      f.sel.reset();
      cuts.push_back(f);
    } else {
      f.sel.reset();
      cuts.push_back(f);
      f.fx = "B";
      cuts.push_back(f);
    }
    f.sel = tagged("B", "selB");
    cuts.push_back(f);
    int i = 0;
    for (const auto &c : cuts) {
      const std::string b = boot(c);
      assert(b != "B|selA");
      assert(b == "A|selA" || b == "A|" || b == "B|" || b == "B|selB");
      i++;
    }
    assert(i == 4);
    // The cut that used to be the mix (fx_first: B written, removal not yet): B, defaults.
    if (fx_first) assert(boot(cuts[1]) == "B|");
  }
  {  // Today's file from before this change (untagged) at the mix point: replayed as before
     // (an older firmware's selection can't be told apart; the next save tags it).
    assert(boot({"B", std::string("selA")}) == "B|selA");
  }
  printf("fx_sel_tag_test: PASS\n");
  return 0;
}
