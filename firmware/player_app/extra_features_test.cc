// The run-time feature words of a P4 lamp's Welcome (extra_features.h).
#include "firmware/player_app/extra_features.h"

#include <string>

#include "rr_case.h"

namespace {
std::string words(const LmExtraFeatures &x) {
  char f[kExtraFeaturesCap + 1];
  lm_extra_features(x, f);
  return f;
}
LmExtraFeatures full() {
  LmExtraFeatures x;
  x.mesh = x.mesh_gw = x.fe_known = true;
  x.fe_sha4[0] = 0x8f;
  x.fe_sha4[1] = 0x1e;
  x.fe_sha4[2] = 0xf5;
  x.fe_sha4[3] = 0x02;
  return x;
}
}  // namespace

RR_CASE(as_before_without_a_module_word) {
  RR_CHECK(words({}) == "");
  LmExtraFeatures x = full();
  RR_CHECK(words(x) == "mesh,mesh_gw,fe:8f1ef502");
  x.mesh_gw = false;
  RR_CHECK(words(x) == "mesh,fe:8f1ef502");
  x.mesh = false;
  x.mesh_gw = true;  // no gateway without a mesh
  RR_CHECK(words(x) == "fe:8f1ef502");
}

RR_CASE(a_module_word_comes_last) {
  LmExtraFeatures x;
  x.module = "tracker_off";
  RR_CHECK(words(x) == "tracker_off");  // the front end hasn't said anything yet
  x = full();
  x.module = "tracker_off";
  RR_CHECK(words(x) == "mesh,mesh_gw,fe:8f1ef502,tracker_off");
}

// The longest line fits whole: the player drops one that doesn't.
RR_CASE(everything_at_once_fits) {
  LmExtraFeatures x = full();
  x.fe_current = false;
  x.module = "tracker_off";
  RR_CHECK(words(x) == "mesh,mesh_gw,fe:8f1ef502,fe_stale,tracker_off");
  RR_CHECK(words(x).size() < kExtraFeaturesCap);
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "extra_features"); }
