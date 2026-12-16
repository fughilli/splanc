/**
 * `.fxb` format 6 (LED group imports, docs/design/led-groups.md §3.1): the
 * header grows to 24 + ext_len bytes, so every TS reader must skip the
 * extension block before the manifest. fxbTextures / costModel / fxDebug /
 * perfFindings all read through `fxbHeaderLen`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { OPCODE_NAMES, manifestDefaults, parseFxb, walkEntry } from "../src/effects/costModel";
import { fxbFormatProblem } from "../src/net/fxbFormat";
import { FXB_FORMAT_LINK, fxbHeaderLen, parseFxbTextures } from "../src/net/fxbTextures";
import { parseFxbLayout } from "../src/fx/fxDebug";

const OP: Record<string, number> = Object.fromEntries(OPCODE_NAMES.map((n, i) => [n, i]));

/** A format-6 container: one import (group_t:tips), a manifest with one
 * uniform, one const, shade() = CallImport 0 -> broadcast -> Ret 3, and a
 * buffer table with one 4x2 RGB texture. */
function v6(): { fxb: Uint8Array; code: number[] } {
  const enc = new TextEncoder();
  const sym = enc.encode("group_t:tips");
  const value = [1, 0, 2, 0, 0, 0, 0, sym.length, ...sym];
  const ext = [0x01, value.length & 0xff, value.length >> 8, ...value];
  const manifest = enc.encode('[{"name":"k","slot":0,"width":1,"default":[0.5]}]');
  const code = [OP["CallImport"]!, 0, OP["Swizzle"]!, 1, 3, 0, 0, 0, OP["Ret"]!, 3];
  const h: number[] = [0x46, 0x58, 0x42, 0x31, FXB_FORMAT_LINK, 0x01, 0, 1];
  const p16 = (v: number): void => void h.push(v & 0xff, (v >> 8) & 0xff);
  p16(manifest.length);
  p16(1); // n_consts
  p16(code.length);
  p16(0xffff); // update_entry
  p16(0); // shade_entry
  p16(0); // n_state (wide)
  p16(1); // n_uniform_slots (wide)
  p16(ext.length);
  const buffers = [1, 1, 3, 0, 4, 0, 2, 0]; // n=1: kind 1 (texture), elem 3, comp 0, w 4, h 2
  const fxb = new Uint8Array([...h, ...ext, ...manifest, 0, 0, 0x80, 0x3f, ...code, ...buffers]);
  return { fxb, code };
}

test("format 6: the header is 24 + ext_len bytes", () => {
  const { fxb } = v6();
  assert.equal(FXB_FORMAT_LINK, 6);
  assert.equal(fxbHeaderLen(fxb), 24 + 3 + 8 + "group_t:tips".length);
  // Formats 1-2 and 3-5 keep their lengths.
  const old = fxb.slice();
  old[4] = 5;
  assert.equal(fxbHeaderLen(old), 22);
  old[4] = 1;
  assert.equal(fxbHeaderLen(old), 18);
});

test("format 6: costModel finds the code and prices CallImport", () => {
  const { fxb, code } = v6();
  const p = parseFxb(fxb);
  assert.deepEqual(Array.from(p.code), code);
  assert.equal(p.consts[0], 0x3f800000);
  const hist = walkEntry(p.code, p.shadeEntry).max;
  assert.equal(hist["CallImport"], 1);
  assert.equal(hist["Ret"], 1);
  assert.deepEqual(manifestDefaults(fxb), [0.5]);
  // Format 7 is unknown, like the VM.
  const v7 = fxb.slice();
  v7[4] = 7;
  assert.throws(() => parseFxb(v7), /bad fxb version/);
});

test("format 6: textures and the debugger layout read past the extension block", () => {
  const { fxb } = v6();
  assert.deepEqual(parseFxbTextures(fxb), [{ index: 0, width: 4, height: 2, elem: 3 }]);
  const l = parseFxbLayout(fxb);
  assert.ok(l);
  assert.equal(l.version, 6);
  assert.deepEqual(l.manifest.map((u) => [u.name, u.slot, u.width]), [["k", 0, 1]]);
  assert.equal(l.nUniformSlots, 1);
  assert.equal(l.buffers.length, 1);
});

test("format 6 on older firmware names LED groups", () => {
  const { fxb } = v6();
  assert.match(fxbFormatProblem(fxb, 5) ?? "", /LED groups.*effect format 6, the device runs format 5/);
  assert.equal(fxbFormatProblem(fxb, 6), null);
});
