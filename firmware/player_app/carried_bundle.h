// The C6 front-end bundle this P4 build carries (firmware/p4/frontend_area/frontend_area.h):
// in the area of the running slot, or after the image in the running slot when 1.19.x
// installed it (it writes the whole payload into the slot) or the board has no areas.
// Used where it is: nothing is copied at boot.
#pragma once

#include "firmware/p4/c6flash/c6_flasher.h"

// Finds it (once: a SHA-256 over ~1 MB of flash; it only reads). Call from one task before
// the first carried_bundle().
void carried_bundle_init();

// Whether this board can use the front-end areas (fe_area::areas_usable: a 16 MB flash and
// nothing of the partition table above 0x700000), read from the chip and the table at boot.
// When not, an update keeps the front end after the image in the slot, as 1.19.x did.
bool frontend_areas_usable();
// The bundle, mapped from flash; {nullptr, 0} when this lamp doesn't hold it (the C6 then
// can't be reflashed, and the log says why).
C6Bundle carried_bundle();

// The app slot this P4 doesn't run from (what a rollback boots). Both read it, 3 MB, when asked.
//
// Whether its image can talk to a C6 in its flasher (firmware 1.19.4 on). An older one takes
// the flasher for a front end and stays without a radio. False when in doubt.
bool rollback_knows_flasher();
// The front end it carries, if that is the one whose ELF SHA-256 starts with these 4 bytes and
// it unpacks whole; else {nullptr, 0}. Mapped for good, as carried_bundle().
C6Bundle previous_bundle(uint32_t sha4);
