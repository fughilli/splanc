/* @ts-self-types="./fx_vm_wasm_pkg.d.ts" */

export class FxPreview {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        FxPreviewFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_fxpreview_free(ptr, 0);
    }
    /**
     * The buffer arena, raw (as sized by the last update()).
     * @returns {Uint8Array}
     */
    arena() {
        const ret = wasm.fxpreview_arena(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Buffer `id`'s region of the arena for `led_count` LEDs, raw bytes
     * (empty when there is no such buffer or the arena is not sized yet).
     * @param {number} id
     * @param {number} led_count
     * @returns {Uint8Array}
     */
    buffer(id, led_count) {
        const ret = wasm.fxpreview_buffer(this.__wbg_ptr, id, led_count);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Unbind the group module: every group query reads its default.
     */
    clear_link() {
        wasm.fxpreview_clear_link(this.__wbg_ptr);
    }
    /**
     * Link a group module (`.fxm`, empty = none) for `led_count` LEDs: the
     * device's link step, so the preview reads the same group values. Returns
     * the link report JSON `{state, consts, lanes, live, empty, bytes}`.
     * @param {Uint8Array} fxm
     * @param {number} led_count
     * @param {number} groups_hash
     * @returns {string}
     */
    link_module(fxm, led_count, groups_hash) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passArray8ToWasm0(fxm, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.fxpreview_link_module(this.__wbg_ptr, ptr0, len0, led_count, groups_hash);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * [`link_module`] with the lane step skipped (`force` 1: every per-LED
     * slot evaluates the module live) or no module at all (2: defaults): the
     * preview's A/B for the cost of a group query.
     * @param {Uint8Array} fxm
     * @param {number} led_count
     * @param {number} groups_hash
     * @param {number} force
     * @returns {string}
     */
    link_module_forced(fxm, led_count, groups_hash, force) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passArray8ToWasm0(fxm, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.fxpreview_link_module_forced(this.__wbg_ptr, ptr0, len0, led_count, groups_hash, force);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * @param {Uint8Array} fxb
     */
    constructor(fxb) {
        const ptr0 = passArray8ToWasm0(fxb, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fxpreview_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        FxPreviewFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Put the effect clock at `ticks` (Q16.16 seconds, wrapping), so a preview that joins a
     * running show has the show's [`Frame::ticks`] and a `phase_sync()` phase lands in step.
     * @param {number} ticks
     */
    seek(ticks) {
        wasm.fxpreview_seek(this.__wbg_ptr, ticks);
    }
    /**
     * Restore an arena from [`Self::arena`] (rebound on the next update()).
     * @param {Uint8Array} bytes
     */
    set_arena(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxpreview_set_arena(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * Provide the topology graph (per-segment length + endpoint node ids) so the
     * graph-query intrinsics (seg_len/node_seg/…) work in the preview — the
     * browser mirror of the device's set_graph. Pass empty slices to clear.
     * @param {Float32Array} seg_len
     * @param {Int32Array} seg_a
     * @param {Int32Array} seg_b
     */
    set_graph(seg_len, seg_a, seg_b) {
        const ptr0 = passArrayF32ToWasm0(seg_len, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray32ToWasm0(seg_a, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray32ToWasm0(seg_b, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        wasm.fxpreview_set_graph(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
    }
    /**
     * Where the fixture is in the room, as the device works it out from its FixturePose
     * (fx_rebuild_room): `pose` is translation xyz, rotation quaternion xyzw and scale (0 =
     * 1), or empty for an unposed fixture; `bounds` is the room's box, min xyz then max xyz,
     * or empty for the fixture's own. `positions` is flat xyz, as for shade_all.
     * @param {Float32Array} positions
     * @param {Float32Array} pose
     * @param {Float32Array} bounds
     */
    set_room(positions, pose, bounds) {
        const ptr0 = passArrayF32ToWasm0(positions, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF32ToWasm0(pose, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArrayF32ToWasm0(bounds, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        wasm.fxpreview_set_room(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
    }
    /**
     * Restore [`Self::state`]'s words.
     * @param {Uint32Array} words
     */
    set_state(words) {
        const ptr0 = passArray32ToWasm0(words, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxpreview_set_state(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * Stream a full-resolution RGBA frame into texture `tex_index`'s arena
     * region, so the offline preview shows live video input WITHOUT a device
     * (FUG-39). This is the browser mirror of the device's handle_set_texture
     * (firmware/player_app/ffi.rs), minus the quantize/XOR-delta/RLE transport:
     * the browser already holds raw pixels, so we write straight from RGBA,
     * PACKED at the texture's component precision (FUG-10 — same luma rule for a
     * scalar texture). `rgba` is width*height*4 bytes, row-major, top-left
     * origin. `led_count` MUST match the value passed to update() so the
     * texture's arena base lines up. Silently drops on any mismatch.
     * @param {number} tex_index
     * @param {number} width
     * @param {number} height
     * @param {Uint8Array} rgba
     * @param {number} led_count
     */
    set_texture(tex_index, width, height, rgba, led_count) {
        const ptr0 = passArray8ToWasm0(rgba, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxpreview_set_texture(this.__wbg_ptr, tex_index, width, height, ptr0, len0, led_count);
    }
    /**
     * Provide per-LED topology (LED order) so shade() sees led.seg / led.s /
     * led.branch — the browser mirror of the device's FX_LED_TOPO cache. `seg`
     * is the segment index (-1 = none), `s` normalized 0..1, `branch` 0/1. The
     * three slices must be LED-count long; pass empty slices to clear.
     * @param {Int32Array} seg
     * @param {Float32Array} s
     * @param {Uint8Array} branch
     * @param {Float32Array} dist
     */
    set_topology(seg, s, branch, dist) {
        const ptr0 = passArray32ToWasm0(seg, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArrayF32ToWasm0(s, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passArray8ToWasm0(branch, wasm.__wbindgen_malloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArrayF32ToWasm0(dist, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        wasm.fxpreview_set_topology(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
    }
    /**
     * Set a uniform's value(s) live (slot count = its width).
     * @param {number} slot
     * @param {Float32Array} vals
     */
    set_uniform(slot, vals) {
        const ptr0 = passArrayF32ToWasm0(vals, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxpreview_set_uniform(this.__wbg_ptr, slot, ptr0, len0);
    }
    /**
     * Shade all LEDs. `positions` is flat xyz (len = 3*N); returns flat RGB
     * u8 (len = 3*N) aligned to the map's LED order.
     * @param {Float32Array} positions
     * @returns {Uint8Array}
     */
    shade_all(positions) {
        const ptr0 = passArrayF32ToWasm0(positions, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fxpreview_shade_all(this.__wbg_ptr, ptr0, len0);
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * The state words (SECTION_STATE layout: `state` slots, then the
     * flood_from field), raw bits.
     * @returns {Uint32Array}
     */
    state() {
        const ret = wasm.fxpreview_state(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Advance one frame: sets time/dt/frame and runs update().
     * @param {number} time
     * @param {number} dt
     * @param {number} frame
     * @param {number} led_count
     */
    update(time, dt, frame, led_count) {
        wasm.fxpreview_update(this.__wbg_ptr, time, dt, frame, led_count);
    }
}
if (Symbol.dispose) FxPreview.prototype[Symbol.dispose] = FxPreview.prototype.free;

/**
 * Host replay of a device frame for the FX debugger (docs/design/fx-debugger.md,
 * web/src/fx/fxDebug.ts): the SAME VM, restored to a device snapshot (uniforms,
 * `state` + the flood field, buffer arena, topology graph) and fed the device's
 * exact frame context (FX_FRAME_V1) and per-LED inputs (FX_LED_V1 records), so
 * its output can be diffed against the device's bit for bit.
 */
export class FxReplay {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        FxReplayFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_fxreplay_free(ptr, 0);
    }
    /**
     * @returns {Uint8Array}
     */
    arena() {
        const ret = wasm.fxreplay_arena(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    clear_link() {
        wasm.fxreplay_clear_link(this.__wbg_ptr);
    }
    /**
     * Link the device's group module (see FxPreview::link_module).
     * @param {Uint8Array} fxm
     * @param {number} led_count
     * @param {number} groups_hash
     * @returns {string}
     */
    link_module(fxm, led_count, groups_hash) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ptr0 = passArray8ToWasm0(fxm, wasm.__wbindgen_malloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.fxreplay_link_module(this.__wbg_ptr, ptr0, len0, led_count, groups_hash);
            deferred2_0 = ret[0];
            deferred2_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * The VM locals after the last shade (f32).
     * @returns {Float32Array}
     */
    locals() {
        const ret = wasm.fxreplay_locals(this.__wbg_ptr);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @param {Uint8Array} fxb
     */
    constructor(fxb) {
        const ptr0 = passArray8ToWasm0(fxb, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fxreplay_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        FxReplayFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * SECTION_ARENA: the deck's buffer arena, raw.
     * @param {Uint8Array} bytes
     */
    set_arena(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxreplay_set_arena(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * The per-invocation instruction budget (the device's `budget`).
     * @param {number} instructions
     */
    set_budget(instructions) {
        wasm.fxreplay_set_budget(this.__wbg_ptr, instructions);
    }
    /**
     * FX_FRAME_V1 (fx_debug.state.frame_ctx). False when malformed.
     * @param {Uint8Array} ctx
     * @returns {boolean}
     */
    set_frame(ctx) {
        const ptr0 = passArray8ToWasm0(ctx, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fxreplay_set_frame(this.__wbg_ptr, ptr0, len0);
        return ret !== 0;
    }
    /**
     * SECTION_GRAPH: n_seg, then (len f32, node a, node b) per segment, as words.
     * @param {Uint32Array} words
     */
    set_graph_words(words) {
        const ptr0 = passArray32ToWasm0(words, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxreplay_set_graph_words(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * SECTION_STATE as u32 words: `state` slots, then the flood_from field.
     * @param {Uint32Array} words
     */
    set_state(words) {
        const ptr0 = passArray32ToWasm0(words, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxreplay_set_state(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * Every uniform slot (SECTION_UNIFORMS as f32s).
     * @param {Float32Array} vals
     */
    set_uniforms(vals) {
        const ptr0 = passArrayF32ToWasm0(vals, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.fxreplay_set_uniforms(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * Shade LED `idx` from its FX_LED_V1 record: [r, g, b, outcome, has_ctx].
     * No map entry -> black (the device holds black too).
     * @param {Uint8Array} rec
     * @param {number} idx
     * @returns {Uint8Array}
     */
    shade(rec, idx) {
        const ptr0 = passArray8ToWasm0(rec, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fxreplay_shade(this.__wbg_ptr, ptr0, len0, idx);
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * The device's debug_fx_led run: isolated (as `shade_isolated`) on zeroed
     * scratch. Returns [r, g, b, outcome, has_ctx, instrs (u32 LE), stack_max
     * (u16 LE)]; read the locals with `locals()`.
     * @param {Uint8Array} rec
     * @param {number} idx
     * @returns {Uint8Array}
     */
    shade_debug(rec, idx) {
        const ptr0 = passArray8ToWasm0(rec, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fxreplay_shade_debug(this.__wbg_ptr, ptr0, len0, idx);
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * Like `shade`, but LED `idx`'s per-LED buffer elements are restored after
     * the run (the device's debugger re-runs: no side effect on the state).
     * @param {Uint8Array} rec
     * @param {number} idx
     * @returns {Uint8Array}
     */
    shade_isolated(rec, idx) {
        const ptr0 = passArray8ToWasm0(rec, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.fxreplay_shade_isolated(this.__wbg_ptr, ptr0, len0, idx);
        var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v2;
    }
    /**
     * The state in SECTION_STATE's layout (to diff against the device's).
     * @returns {Uint32Array}
     */
    state() {
        const ret = wasm.fxreplay_state(this.__wbg_ptr);
        var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * Run update() once. Returns the outcome (0 ok, 1 budget, 2 timeout).
     * @returns {number}
     */
    update() {
        const ret = wasm.fxreplay_update(this.__wbg_ptr);
        return ret >>> 0;
    }
}
if (Symbol.dispose) FxReplay.prototype[Symbol.dispose] = FxReplay.prototype.free;

/**
 * The device's crossfade blend of two decks' colours (ledmapper_keypoint
 * blend_rgb8: mode 0 = linear RGB, 1 = HSV shortest hue).
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @param {number} t
 * @param {number} mode
 * @returns {Uint8Array}
 */
export function fx_blend_rgb8(a, b, t, mode) {
    const ptr0 = passArray8ToWasm0(a, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(b, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.fx_blend_rgb8(ptr0, len0, ptr1, len1, t, mode);
    var v3 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v3;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_9c31b086c2b26051: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_cast_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./fx_vm_wasm_pkg_bg.js": import0,
    };
}

const FxPreviewFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_fxpreview_free(ptr, 1));
const FxReplayFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_fxreplay_free(ptr, 1));

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedFloat32ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = module.ok && expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('fx_vm_wasm_pkg_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
