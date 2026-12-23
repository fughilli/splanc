/**
 * A mesh member's restart, seen in its telemetry (#1424), as an entry in the Events of the
 * lamp it was read through (owner rule: Events, never toasts). Pure.
 */

import type { MemberReboot } from "../net/meshTelemetry";
import type { RestartEvent } from "./deviceEvents";

export function memberRestartEvent(deviceId: string, r: MemberReboot, name: string): RestartEvent {
  return {
    id: `${deviceId}:m${r.node.toString(16)}:${r.source}:boot:${Math.round(r.bootedAtMs / 1000)}`,
    deviceId,
    kind: "restart",
    at: r.bootedAtMs,
    seenAt: r.at,
    reason: r.reset,
    uptimeS: r.telemetry.uptimeS,
    member: { node: r.node, name: r.source === 1 ? `${name} (P4)` : name },
  };
}
