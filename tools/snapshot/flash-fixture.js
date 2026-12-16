export function createEspFlasher() {
  return {
    family: "esp",
    async flash(_port, request, hooks, { resolve }) {
      const variant = "__SNAPSHOT_VARIANT__";
      const chipName = variant === "unsupported" ? "esp32s3" : "esp32c6";
      hooks.log(`Detected ${chipName} bootloader`);
      const selected = await resolve({ chipName }, request);
      hooks.progress({ phase: "Writing firmware", written: 512, total: 1024 });
      if (variant === "writing") return new Promise(() => {});
      if (variant === "failed") throw new Error("The USB connection dropped while writing.");
      hooks.progress({ phase: "Verifying firmware", written: 1024, total: 1024 });
      hooks.log("Verified the image and reset the fixture.");
      return { chipDescription: "ESP32-C6", mac: "AA:BB:CC:00:12:34", entry: selected.entry };
    },
  };
}
