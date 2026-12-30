import type { FxCompiled } from "../../fx/preview";
import type { WasmLoadStatus } from "../../fx/wasmLoad";
import type { WatchInfo } from "../../fx/watch";

/** The untagged `{id, src}` shape is treated as a compile request. */
export type CompileRequest =
  | { id: number; kind?: "compile"; src: string }
  // The Watch pane's host build (fx_compile_watch): flat UTF-16 (start, end) pairs.
  | { id: number; kind: "watch"; src: string; ranges: Uint32Array }
  | { id: number; kind: "disassemble"; fxb: Uint8Array }
  | { id: number; kind: "warm" };

/** Replies, plus unsolicited status updates on the compiler download (id 0). */
export type CompileResponse =
  | { id: number; kind?: "compile"; result: FxCompiled }
  | { id: number; kind: "watch"; result: FxCompiled; watches: WatchInfo[] }
  | { id: number; kind: "disassemble"; text: string }
  | { id: 0; kind: "status"; status: WasmLoadStatus };
