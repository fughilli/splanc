// Extend the app's demo client inside this isolated capture browser. The app
// continues to own rendering and event handling. None of these calls use a socket.
function installFixtureStates(appState, { rules = false, clockValid = true, tap = false } = {}) {
  let configured;
  function configure() {
    const client = appState.client;
    if (!client?.isConnected || client === configured) return;
    configured = client;
    const welcome = {
      ...client.welcome,
      type: "welcome",
      sessionId: "snapshot-fixture",
      deviceName: "Living Room",
      features: [...(client.welcome?.features ?? []), "power", "schedule"],
    };
    Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });

    const transition = { style: 1, durationMs: 900, effectId: "", label: "" };
    let power = {
      on: true, phase: 1, brightness: 160, effectId: "", source: 0, boot: 0,
      onTransition: transition, offTransition: { ...transition, durationMs: 1400 },
      toggleTrigger: "", triggerCount: 0, seq: 1, transitionLeftMs: 0,
    };
    const listeners = new Set();
    function updatePower(changes) {
      power = { ...power, ...changes, seq: power.seq + 1 };
      for (const listener of listeners) listener(power);
      return power;
    }
    client.onPowerState = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    client.getPower = async () => power;
    client.setPower = async () => updatePower({ on: !power.on, phase: power.on ? 0 : 1 });
    client.setPowerConfig = async (changes) => {
      if (tap && changes.offTransition) {
        setTimeout(() => updatePower({ on: false, phase: 0, triggerCount: power.triggerCount + 1 }), 550);
      }
      return updatePower(changes);
    };
    client.submitDriver = async () => ({ running: true, exports: [] });
    client.getDriverState = async () => ({ running: false, exports: [] });
    client.getHardwareConfig = async () => ({
      type: "hardware_config_state",
      channels: [
        { channel: 0, gpio: 8, ledType: "ws2812", colorOrder: "GRB", ledCount: 64 },
        { channel: 1, gpio: 10, ledType: "ws2812", colorOrder: "GRB", ledCount: 32 },
      ],
      ledCapacity: 128,
    });
    const demoRules = rules ? [
      {
        id: 1, enabled: true, label: "Morning", when: "time", minuteOfDay: 420,
        daysMask: 62, offsetMin: 0, action: { kind: "power", on: true, fadeMs: 2000 },
      },
      {
        id: 2, enabled: false, label: "Evening", when: "sunset", minuteOfDay: 0,
        daysMask: 0, offsetMin: 15, action: { kind: "power", on: false, fadeMs: 5000 },
      },
    ] : [];
    client.getSchedule = async () => ({
      rules: demoRules, page: 0, pages: 1, count: demoRules.length, capacity: 16,
      clockValid, hasLocation: false, nextFireUnixMs: 0, nextRuleId: 0,
      fired: 0, skipped: 0, lastFiredId: 0, lastFiredUnixMs: 0, lastSkippedId: 0,
      lastSkip: "none", holdS: 0, result: "ok",
    });
    client.getClock = async () => ({ valid: clockValid, tz: "America/Los_Angeles", hasLocation: false });
    client.listStoredEffects = async () => ({ effects: [] });
  }
  appState.subscribe(configure);
  configure();
}
