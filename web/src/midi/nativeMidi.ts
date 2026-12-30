/**
 * Web MIDI for the iOS app. WKWebView has no `navigator.requestMIDIAccess`, so the
 * MidiBridge plugin (native-plugins/midi-bridge, CoreMIDI) supplies the ports and
 * raw packets, and this module presents them as the part of MIDIAccess that
 * ./manager uses. Everything above the manager is the same as in a browser.
 */

import { isIosNative, nativePluginAvailable, registerNativePlugin } from "../net/native";

interface PortInfo {
  id: string;
  name: string;
}
interface Ports {
  inputs: PortInfo[];
  outputs: PortInfo[];
}
interface Packets {
  /** `age`: ms between the packet's arrival and the event leaving native code. */
  packets: { id: string; data: number[]; age: number }[];
}

export interface MidiBridgePlugin {
  start(): Promise<Ports>;
  send(opts: { id: string; data: number[] }): Promise<void>;
  addListener(event: "ports", fn: (e: Ports) => void): Promise<unknown>;
  addListener(event: "packets", fn: (e: Packets) => void): Promise<unknown>;
}

/** Data bytes that follow each channel-voice status, by its high nibble. */
const VOICE_LEN: Record<number, number> = { 0x8: 2, 0x9: 2, 0xa: 2, 0xb: 2, 0xc: 1, 0xd: 1, 0xe: 2 };
const SYSTEM_LEN: Record<number, number> = { 0xf1: 1, 0xf2: 2, 0xf3: 1 };

/**
 * Splits one input's packets into whole messages, as Web MIDI delivers them: a
 * packet can hold several messages, and a SysEx can span several packets.
 */
export class MidiMessageSplitter {
  private msg: number[] = [];
  /** Data bytes the current message still needs; Infinity inside a SysEx. */
  private need = 0;

  push(data: readonly number[]): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const b of data) {
      if (b >= 0xf8) continue; // realtime: may interrupt anything; unused here
      if (b === 0xf7) {
        if (this.need === Infinity) out.push(Uint8Array.from([...this.msg, b]));
        this.reset();
      } else if (b >= 0x80) {
        this.msg = [b];
        this.need = b === 0xf0 ? Infinity : b < 0xf0 ? VOICE_LEN[b >> 4]! : SYSTEM_LEN[b] ?? 0;
        if (this.need === 0) this.reset();
      } else if (this.msg.length > 0) {
        this.msg.push(b);
        if (--this.need === 0) {
          out.push(Uint8Array.from(this.msg));
          const status = this.msg[0]!;
          // Running status: more data bytes repeat a channel-voice status.
          if (status < 0xf0) {
            this.msg = [status];
            this.need = VOICE_LEN[status >> 4]!;
          } else this.reset();
        }
      }
    }
    return out;
  }

  private reset(): void {
    this.msg = [];
    this.need = 0;
  }
}

class NativeInput {
  readonly state = "connected";
  onmidimessage: ((e: { data: Uint8Array; timeStamp: number }) => void) | null = null;
  private readonly splitter = new MidiMessageSplitter();
  constructor(readonly id: string, readonly name: string) {}

  receive(data: readonly number[], timeStamp: number): void {
    for (const msg of this.splitter.push(data)) this.onmidimessage?.({ data: msg, timeStamp });
  }
}

class NativeOutput {
  readonly state = "connected";
  constructor(
    readonly id: string,
    readonly name: string,
    private readonly bridge: MidiBridgePlugin,
  ) {}

  send(data: Iterable<number>): void {
    this.bridge.send({ id: this.id, data: [...data] }).catch((e: unknown) => {
      console.warn(`[midi] send to ${this.name} failed`, e);
    });
  }
}

/** Keep the port objects that are still present: they carry handlers and
 * half-received SysEx. */
function syncPorts<T extends PortInfo>(map: Map<string, T>, list: PortInfo[], make: (p: PortInfo) => T): void {
  const ids = new Set(list.map((p) => p.id));
  for (const id of [...map.keys()]) if (!ids.has(id)) map.delete(id);
  for (const p of list) if (map.get(p.id)?.name !== p.name) map.set(p.id, make(p));
}

/** Open the bridge and wrap it as a MIDIAccess. */
export async function openNativeMidi(bridge: MidiBridgePlugin): Promise<MIDIAccess> {
  const access = {
    sysexEnabled: true,
    inputs: new Map<string, NativeInput>(),
    outputs: new Map<string, NativeOutput>(),
    onstatechange: null as (() => void) | null,
  };
  const update = (ports: Ports): void => {
    syncPorts(access.inputs, ports.inputs, (p) => new NativeInput(p.id, p.name));
    syncPorts(access.outputs, ports.outputs, (p) => new NativeOutput(p.id, p.name, bridge));
  };
  await bridge.addListener("ports", (ports) => {
    update(ports);
    access.onstatechange?.();
  });
  await bridge.addListener("packets", ({ packets }) => {
    const now = performance.now();
    for (const p of packets) access.inputs.get(p.id)?.receive(p.data, now - p.age);
  });
  update(await bridge.start());
  return access as unknown as MIDIAccess;
}

/** Whether this is the iOS app, in a build that includes the plugin. */
export function nativeMidiSupported(): boolean {
  return isIosNative() && nativePluginAvailable("MidiBridge");
}

let shared: Promise<MIDIAccess> | null = null;

/** The app's one MIDIAccess. CoreMIDI has no permission prompt, and SysEx is
 * always allowed. A failed open is retried on the next call. */
export function requestNativeMidiAccess(): Promise<MIDIAccess> {
  shared ??= openNativeMidi(registerNativePlugin<MidiBridgePlugin>("MidiBridge")).catch((e: unknown) => {
    shared = null;
    throw e;
  });
  return shared;
}
