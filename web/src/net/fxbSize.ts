/**
 * The effect size check: the biggest `.fxb` a device holds is its FX_MAX_BYTES
 * (firmware led_caps.bzl: 4 KiB on an ESP32-C6, 16 KiB on an ESP32-P4, 1 MiB on
 * the desktop host player). Firmware that says it sends the welcome feature
 * "fx_max=<bytes>"; older firmware is judged by "fx_wide" (the P4 and the host
 * player: no limit assumed here, the device answers) or its absence (a C6:
 * 4 KiB). Checking here turns an upload the device would refuse (or, before
 * the device answered it, drop mid-way and leave the app waiting) into an
 * answer before anything is sent.
 */

/** A C6's effect buffer (firmware FX_MAX_BYTES), for firmware that doesn't say. */
export const C6_FX_MAX_BYTES = 4096;

/** The biggest `.fxb` a device with these welcome features holds, or null when
 * it can't be told (an "fx_wide" device on firmware that doesn't say). */
export function maxEffectBytesFor(features: Iterable<string>): number | null {
  let wide = false;
  for (const f of features) {
    if (f.startsWith("fx_max=")) {
      const n = Number(f.slice("fx_max=".length));
      if (Number.isInteger(n) && n > 0) return n;
    }
    if (f === "fx_wide") wide = true;
  }
  return wide ? null : C6_FX_MAX_BYTES;
}

/** Why a device with these features can't hold this effect, or null when it can
 * (or can't say). */
export function fxbSizeProblem(fxb: Uint8Array, features: Iterable<string>): string | null {
  const max = maxEffectBytesFor(features);
  if (max === null || fxb.length <= max) return null;
  return (
    `this effect is ${fxb.length} bytes, more than the ${max} bytes this device holds: ` +
    `make it smaller (fewer uniforms, state or code)`
  );
}

/** A mesh member as the gateway lists it (net/mesh.ts MeshMemberInfo): its node and the
 * biggest effect it holds ("fx_max"; absent from older firmware or not yet heard). */
export interface MemberFxMax {
  node: number;
  fxMax?: number;
}

/** Why a whole-mesh share of this effect would be refused by a member it goes to, or null:
 * the smallest "fx_max" among the members it targets (`nodes`, else every member) that
 * say one. A group share can't be told here (the members decide), nor can members that
 * don't say. */
export function meshMemberSizeProblem(
  fxb: Uint8Array,
  members: readonly MemberFxMax[],
  target: { nodes?: readonly number[]; group?: number } = {},
): string | null {
  if (target.group) return null;
  const only = target.nodes && target.nodes.length > 0 ? new Set(target.nodes) : null;
  let smallest: MemberFxMax | null = null;
  for (const m of members) {
    if (only && !only.has(m.node)) continue;
    if (!m.fxMax || m.fxMax <= 0) continue;
    if (smallest === null || m.fxMax < (smallest.fxMax ?? 0)) smallest = m;
  }
  if (smallest === null || fxb.length <= (smallest.fxMax ?? 0)) return null;
  const hex = smallest.node.toString(16).padStart(4, "0");
  return (
    `this effect is ${fxb.length} bytes, more than the ${smallest.fxMax} bytes lamp ${hex} in this mesh holds: ` +
    `make it smaller (fewer uniforms, state or code)`
  );
}
