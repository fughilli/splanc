// The IDF core-dump writer, left out of the netstack players (12,304 B of the C6 image).
//
// The prebuilt SDK is built with CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH, so the link takes
// libespcoredump in through two references only: the SDK's ld_flags force
// `esp_system_include_coredump_init` (the init hook that registers esp_core_dump_init),
// and the panic handler (libesp_system panic.c) calls esp_core_dump_write. Defining both
// here, in an object the link sees before the SDK archives, satisfies them, so no
// libespcoredump member is pulled.
//
// Nothing reads a core dump: the OTA layout has no coredump partition
// (docs/design/ota.md), so there the writer only logged "no core dump partition" at boot
// and wrote nothing at a panic. A board still on the legacy huge_app table has the
// partition, and loses the ELF dump a panic wrote there (read with idf.py coredump-info
// over USB); the panic's register dump and backtrace on the console are unchanged.
// (The SDK's writer lived in flash too, so the panic path's placement is unchanged.)

struct panic_info_t;

void esp_system_include_coredump_init(void) {}

void esp_core_dump_write(struct panic_info_t *info) { (void)info; }
