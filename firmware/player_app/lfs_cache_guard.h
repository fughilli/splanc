// littlefs 2.11 leaves its program cache dirty when a metadata commit runs out of space
// (lfs_dir_compact returns LFS_ERR_NOSPC with the half-written block still in lfs->pcache).
// The next write of anything then stops the lamp on `LFS_ASSERT(pcache->block ==
// LFS_BLOCK_NULL)`: a full storage would restart it. What the cache holds after a failed call
// belongs to that failed commit, so it is dropped here, as lfs_cache_drop does.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_lfs {

// The head of lfs_t (lfs.h); look_storage_test.cc checks it against the real one.
struct Cache {
  uint32_t block, off, size;
  uint8_t *buffer;
};
struct Head {
  Cache rcache, pcache;
};

// Pass a littlefs call's result through; after an error, drop the program cache.
inline int32_t guard(void *lfs, int32_t r, size_t cache_size) {
  if (r < 0) {
    Cache &p = static_cast<Head *>(lfs)->pcache;
    if (p.buffer != nullptr) memset(p.buffer, 0xff, cache_size);
    p.block = 0xffffffffu;
  }
  return r;
}

}  // namespace lm_lfs
