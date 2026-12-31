/**
 * The "Create a mesh" flow's steps and its wording for a fixture's refusal (pure; the
 * screen is meshFlow.ts).
 */

import { WAY_OUT_STEPS } from "../../net/mesh";

export type MeshFlowMode = "new" | "add";
export type MeshFlowStep = "intro" | "pick" | "name" | "setup" | "joined";

/** One step per screen: a new mesh is introduced and named; adding skips both. */
export function flowSteps(mode: MeshFlowMode): MeshFlowStep[] {
  return mode === "new" ? ["intro", "pick", "name", "setup", "joined"] : ["pick", "setup", "joined"];
}

/** What joining anyway may do, for fixtures that refused for memory (NO_MEMORY): the
 * names, and how to get out of it. */
export function joinAnywayText(names: string[]): string {
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const it = names.length === 1 ? "it" : "they";
  return (
    `${who} ${names.length === 1 ? "has" : "have"} so many LEDs that the mesh would leave ${names.length === 1 ? "it" : "them"} short of memory. ` +
    `Joining anyway works, but while a phone is connected over Bluetooth and the app is open, ${it} may stop answering for a while. ` +
    `If that happens, close the app or turn Bluetooth off on the phone, or restart the lamp. To fix it for good, set fewer LEDs in Hardware Setup, or remove ${names.length === 1 ? "it" : "them"} from the mesh.`
  );
}

/** A provision refusal (MeshAdminError name) as what to do about it. */
export function provisionFailureText(code: string, fallback: string): string {
  switch (code) {
    case "MESH_ADMIN_LOCKED":
      return `It already belongs to a mesh made on another phone. Remove it there first. If that phone is gone: ${WAY_OUT_STEPS} Then try again here. (This needs up-to-date firmware on it.)`;
    case "MESH_ADMIN_UNSUPPORTED":
      return "This fixture can't join a mesh (its firmware has no device key yet). Update it, then try again.";
    case "MESH_ADMIN_NO_MEMORY":
      return "Too many LEDs to join with room to spare. You can join it anyway (below), or set fewer LEDs in its Hardware Setup and try again.";
    case "MESH_ADMIN_BUSY":
    case "MESH_ADMIN_LOCKED_OUT":
      return "It was busy. Try again in a moment.";
    case "NO_KEY":
      return "Its mesh turned on but it didn't report its key. Try again.";
    default:
      return `It said: ${fallback}`;
  }
}
