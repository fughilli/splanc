// splanc.touch EEPROM layout (offsets in the 256 B EEPROM), shared by the app and the
// bootloader: both must find the address record and the update flags at fixed places.
#pragma once

#define EE_SETTINGS 0x00      // settings_t (app), 6 B
#define EE_ADDR_REC 0x10      // address override: magic, addr, addr ^ 0xFF
#define EE_APP_STATE 0xF0     // APP_STATE_UPDATING while an update is incomplete
#define EE_BOOT_REQUEST 0xF1  // BOOT_REQUEST_MAGIC: stay in the bootloader at the next reset

#define APP_STATE_UPDATING 0x00
#define APP_STATE_VALID 0x5A
#define BOOT_REQUEST_MAGIC 0xB1
