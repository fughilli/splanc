/**
 * A lamp sizes its LED buffers at boot. When its memory can't hold the stored LED counts
 * (a firmware update needs more of it, or Ethernet was added), it starts with fewer LEDs,
 * keeps the counts and reports both: hardware_config_state.led_capacity next to channels.
 */

/** What to tell the user when `configured` LEDs don't fit the lamp's `capacity`, or null.
 * 0 = the firmware doesn't report a capacity. */
export function ledRoomNotice(configured: number, capacity: number | undefined): string | null {
  if (!capacity || configured <= capacity) return null;
  const dark = configured - capacity;
  return (
    `This lamp has memory for ${capacity} of its ${configured} LEDs, so the last ${dark} stay dark. ` +
    `Lower the LED counts below to match what is wired.`
  );
}
