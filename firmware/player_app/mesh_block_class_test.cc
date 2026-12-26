// Host tests for MESH ON's block on a heap size class (mesh_block_class.h).
#include "firmware/player_app/mesh_block_class.h"

#include <cassert>

#include "rr_case.h"

using lm_mesh_block::alloc_len;
using lm_mesh_block::class_ceil;
using lm_mesh_block::on_class_start;

// The classes: 1 KiB apart at 32-64 KiB, 2 KiB at 64-128 KiB, small requests as they are.
static void test_classes() {
  assert(class_ceil(32768) == 32768);
  assert(class_ceil(32769) == 33792);
  assert(class_ceil(54272) == 54272);
  assert(class_ceil(54273) == 55296);
  assert(class_ceil(65535) == 65536);
  assert(class_ceil(65537) == 67584);
  assert(class_ceil(100) == 100);
  assert(class_ceil(200) == 200);  // 2^7 to 2^8: 4-byte classes
  assert(class_ceil(201) == 204);
}

// Every block size the mesh may have (its growth included: #1709's +16 B) lands on a class
// start, costs under one class, and a heap block of that size serves the same request again.
static void test_every_size_on_a_class_start() {
  for (uint32_t need = 40000; need < 70000; need += 4) {
    const uint32_t a = alloc_len(need, 12);
    assert(a >= need);
    assert(on_class_start(a + 12));
    assert(a - need < 2048);  // under one class (2 KiB apart at 64-128 KiB)
    assert(class_ceil(a + 12) == a + 12);  // the request's search starts at its own hole's class
    assert(alloc_len(a, 12) == a);         // stable
  }
  assert(alloc_len(54832 + 16, 12) == 55284);  // #1709's +16 B: the same class
  assert(alloc_len(54832, 0) == 55296);        // a heap without poisoning
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "mesh_block_class",
                      {
                          {"classes", test_classes},
                          {"every_size_on_a_class_start", test_every_size_on_a_class_start},
                      });
}
