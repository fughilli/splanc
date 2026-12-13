// Host link simulation: the C6 front-end image the P4 carries. Only its SHA-256 is
// looked at (c6_bundle_app_sha, sim.cc), and it always matches the simulated C6's.
#pragma once

#include <stddef.h>
#include <stdint.h>

extern const unsigned char c6_bundle_bin[];
extern const size_t c6_bundle_bin_len;
