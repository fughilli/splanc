// The words a P4 lamp adds to its Welcome's features at run time (main.cpp
// frontend_features_apply), comma-separated as Player::set_extra_feature takes them. Pure:
// host-tested (extra_features_test.cc).
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

struct LmExtraFeatures {
  bool mesh = false;     // the front end runs the mesh layer
  bool mesh_gw = false;  // ... and is the mesh gateway too
  bool fe_known = false;
  uint8_t fe_sha4[4] = {};
  bool fe_current = true;
  const char *module = nullptr;  // a module's word (lm_module_feature), e.g. "tracker_off"
};

constexpr size_t kExtraFeaturesCap = 64;  // Player::extra_feature

inline void lm_extra_features(const LmExtraFeatures &x, char (&out)[kExtraFeaturesCap + 1]) {
  int n = snprintf(out, sizeof out, "%s", x.mesh && x.mesh_gw ? "mesh,mesh_gw" : x.mesh ? "mesh" : "");
  if (x.fe_known) {
    n += snprintf(out + n, sizeof out - n, "%sfe:%02x%02x%02x%02x%s", n ? "," : "", x.fe_sha4[0], x.fe_sha4[1],
                  x.fe_sha4[2], x.fe_sha4[3], x.fe_current ? "" : ",fe_stale");
  }
  if (x.module) snprintf(out + n, sizeof out - n, "%s%s", n ? "," : "", x.module);
}
