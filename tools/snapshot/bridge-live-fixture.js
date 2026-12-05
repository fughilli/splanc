// Stand in for a paired bridge's live socket. Everything except this exact
// capture endpoint uses the browser's real (network-isolated) WebSocket.
function installBridgeLiveFixture({ offline = false } = {}) {
  const endpoint = "wss://snapshot-bridge.test/live";
  const players = [
    { id: "coil", name: "Coil lamp", host: "coil.local", connected: true },
    { id: "wall", name: "Wall lights", host: "wall.local", connected: true },
    { id: "shelf", name: "Shelf lights", host: "shelf.local", connected: false },
  ].map((player) => ({
    ...player, features: ["decks", "crossfade"], room: "Studio", lock: null,
    effect: "builtin-rainbow-sweep",
  }));
  class DemoSocket {
    readyState = WebSocket.CONNECTING;
    constructor() {
      queueMicrotask(() => {
        this.readyState = WebSocket.OPEN;
        this.onopen?.();
      });
    }
    send(json) {
      const command = JSON.parse(json);
      let reply;
      if (command.t === "hello") {
        if (offline) {
          this.close(1006, "Bridge went offline");
          return;
        }
        reply = {
          t: "welcome", v: 1, bridge: { id: "snapshot" }, via: "relay",
          lan: null, players, rooms: { Studio: players.map((player) => player.id) }, tick_ms: 33,
        };
      }
      if (command.t === "q") {
        const effect = {
          effect_id: "builtin-rainbow-sweep", keypoints: [],
          uniforms: [{ name: "speed", width: 1, ui: { kind: "slider", min: 0, max: 3 }, default: [1] }],
        };
        reply = {
          t: "r", id: command.id, ok: true,
          results: players.filter((player) => player.connected)
            .map((player) => ({ player, ok: true, result: effect })),
        };
      }
      if (reply) queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(reply) }));
    }
    close(code = 1000, reason = "") {
      this.readyState = WebSocket.CLOSED;
      queueMicrotask(() => this.onclose?.({ code, reason }));
    }
  }
  globalThis.WebSocket = new Proxy(globalThis.WebSocket, {
    construct(target, args) {
      return args[0] === endpoint ? new DemoSocket() : Reflect.construct(target, args);
    },
  });
}
