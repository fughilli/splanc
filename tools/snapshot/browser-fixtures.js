// Installed in the capture browser before the app loads. The app still owns
// the screens, protocol framing, validation, routing, and error copy.
(options) => {
  const set = (key, value) => Object.defineProperty(navigator, key, { configurable: true, value });
  const remove = (key) => {
    delete navigator[key];
    delete Navigator.prototype[key];
  };
  const protocol = () => import("/src/net/proto.ts");
  if (options.splash) {
    const appearance = JSON.parse(localStorage.getItem("ledmapper.appearance"));
    localStorage.setItem("ledmapper.appearance", JSON.stringify({ ...appearance, splash: true }));
  }

  function player({ decodeClient, encodeServer }) {
    let deviceName = "Desk Lamp";
    const welcome = () => ({
      type: "welcome",
      sessionId: "snapshot",
      deviceName,
      mac: "AA:BB:CC:00:12:34",
      fwVersion: "1.17.0",
      features: [],
      codeParams: {
        ledCount: 64, bits: 6, encoding: "hue", symbols: 2,
        bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8,
      },
    });
    return (bytes) => {
      const msg = decodeClient(bytes);
      switch (msg.type) {
        case "hello": return encodeServer(welcome());
        case "set_device_name":
          deviceName = msg.name;
          return encodeServer(welcome());
        case "time_sync_ping":
          return encodeServer({ type: "time_sync_pong", t0: msg.t0, t1: 5000, t2: 5000 });
        default: return undefined;
      }
    };
  }

  if (!options.bluetooth) {
    remove("bluetooth");
  } else {
    set("bluetooth", {
      getAvailability: async () => true,
      async requestDevice() {
        if (options.bluetooth === "error") throw new DOMException("Bluetooth is turned off.", "NetworkError");
        if (options.bluetooth === "cancel") throw new DOMException("Chooser cancelled.", "NotFoundError");
        const virtual = await import("/src/net/virtualBle.ts");
        if (options.bluetooth === "player") {
          return { ...virtual.makeVirtualPlayerDevice(player(await protocol())), name: "Desk Lamp" };
        }
        const result = {
          wrong: { errorCode: 3, errorReason: 2 },
          missing: { errorCode: 3, errorReason: 1 },
          joining: { joinDelayMs: 30_000 },
        }[options.bluetooth];
        return { ...virtual.makeVirtualImprovDevice(result), name: "Desk Lamp" };
      },
    });
  }

  if (options.lan) {
    const BrowserSocket = window.WebSocket;
    window.WebSocket = class {
      static CONNECTING = BrowserSocket.CONNECTING;
      static OPEN = BrowserSocket.OPEN;
      static CLOSING = BrowserSocket.CLOSING;
      static CLOSED = BrowserSocket.CLOSED;
      constructor(url, protocols) {
        if (new URL(url).hostname !== "192.168.1.50") return new BrowserSocket(url, protocols);
        this.readyState = BrowserSocket.CONNECTING;
        setTimeout(async () => {
          if (this.readyState !== BrowserSocket.CONNECTING) return;
          if (options.lan === "cert") {
            this.onerror?.(new Event("error"));
            this.close();
            return;
          }
          this.reply = player(await protocol());
          this.readyState = BrowserSocket.OPEN;
          this.onopen?.(new Event("open"));
        }, 100);
      }
      send(data) {
        const reply = this.reply(new Uint8Array(data));
        if (reply) queueMicrotask(() => this.onmessage?.({ data: reply.buffer }));
      }
      close() {
        if (this.readyState === BrowserSocket.CLOSED) return;
        this.readyState = BrowserSocket.CLOSED;
        queueMicrotask(() => this.onclose?.(new CloseEvent("close", { code: 1006 })));
      }
    };
  }

  if (options.serial) {
    set("serial", {
      getPorts: async () => [],
      async requestPort() {
        if (options.serial === "no-board") throw new DOMException("No board selected.", "NotFoundError");
        return { getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }) };
      },
    });
  } else {
    remove("serial");
    remove("usb");
  }

  if (options.android) {
    set("userAgent", "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/151.0.0.0 Mobile Safari/537.36");
    set("usb", { getDevices: async () => [], addEventListener() {} });
  }

  if (options.iphone) {
    set("userAgent", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1");
  }
}
