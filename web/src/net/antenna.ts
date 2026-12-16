/**
 * The board's RF antenna switch (docs/design/xiao-esp32c6.md): a Seeed XIAO
 * ESP32-C6 routes its radio to the on-board ceramic antenna or the U.FL connector.
 * hardware_config_state.rf_antenna reports it (unset / UNSPECIFIED: the board has no
 * switch, the app shows nothing); set_hardware_config.rf_antenna changes it. The
 * firmware keeps an app change on probation: unless another message reaches it
 * within 30 s (the app confirms by asking for the config again), it switches back,
 * so an antenna with nothing connected can't strand the lamp off Wi-Fi.
 */

export type RfAntenna = "RF_ANTENNA_ONBOARD" | "RF_ANTENNA_EXTERNAL";

export const ANTENNA_CHOICES: ReadonlyArray<{ id: RfAntenna; label: string; hint: string }> = [
  { id: "RF_ANTENNA_ONBOARD", label: "On-board", hint: "The board's own ceramic antenna." },
  {
    id: "RF_ANTENNA_EXTERNAL",
    label: "External (U.FL)",
    hint: "An antenna or cable on the board's U.FL connector.",
  },
];

/** The antenna a hardware_config_state reports, or null when the board has no switch. */
export function antennaOf(st: { rfAntenna?: string | number | null } | null | undefined): RfAntenna | null {
  const v = st?.rfAntenna;
  if (v === "RF_ANTENNA_ONBOARD" || v === 1) return "RF_ANTENNA_ONBOARD";
  if (v === "RF_ANTENNA_EXTERNAL" || v === 2) return "RF_ANTENNA_EXTERNAL";
  return null;
}

/** The confirm text before switching (switching can drop the connection). */
export function antennaSwitchWarning(to: RfAntenna): string {
  return to === "RF_ANTENNA_EXTERNAL"
    ? "Switch the radio to the U.FL connector? If no antenna or cable is attached there, the lamp " +
        "drops off Wi-Fi; it switches back on its own after 30 seconds."
    : "Switch the radio to the on-board antenna? The connection may drop for a moment; if it doesn't " +
        "come back, the lamp switches back on its own after 30 seconds.";
}
