// The vendor library's calls into littlefs (esp_littlefs.c, prebuilt), each followed by
// lfs_cache_guard.h: a write refused for a full storage must not stop the lamp at the next one.
#include "lfs_cache_guard.h"

#include "sdkconfig.h"

#define LM_LFS_GUARD(name, params, args)                                  \
  extern "C" int32_t __real_##name(void *lfs, LM_UNPACK params);          \
  extern "C" int32_t __wrap_##name(void *lfs, LM_UNPACK params) {         \
    return lm_lfs::guard(lfs, __real_##name(lfs, LM_UNPACK args), CONFIG_LITTLEFS_CACHE_SIZE); \
  }
#define LM_UNPACK(...) __VA_ARGS__

LM_LFS_GUARD(lfs_file_opencfg, (void *file, const char *path, int flags, const void *cfg), (file, path, flags, cfg))
LM_LFS_GUARD(lfs_file_close, (void *file), (file))
LM_LFS_GUARD(lfs_file_sync, (void *file), (file))
LM_LFS_GUARD(lfs_file_write, (void *file, const void *buf, uint32_t n), (file, buf, n))
LM_LFS_GUARD(lfs_file_seek, (void *file, int32_t off, int whence), (file, off, whence))
LM_LFS_GUARD(lfs_file_truncate, (void *file, uint32_t size), (file, size))
LM_LFS_GUARD(lfs_remove, (const char *path), (path))
LM_LFS_GUARD(lfs_rename, (const char *from, const char *to), (from, to))
LM_LFS_GUARD(lfs_mkdir, (const char *path), (path))
LM_LFS_GUARD(lfs_setattr, (const char *path, uint8_t type, const void *buf, uint32_t n), (path, type, buf, n))
