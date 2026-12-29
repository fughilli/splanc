load("@rules_cc//cc:cc_library.bzl", "cc_library")

# littlefs for host tests (see MODULE.bazel littlefs_host).
cc_library(
    name = "littlefs",
    srcs = [
        "lfs.c",
        "lfs_util.c",
    ],
    hdrs = [
        "lfs.h",
        "lfs_util.h",
    ],
    copts = ["-w"],
    defines = [
        "LFS_NO_DEBUG",
        "LFS_NO_WARN",
        "LFS_NO_ERROR",
    ],
    includes = ["."],
    visibility = ["//visibility:public"],
)
