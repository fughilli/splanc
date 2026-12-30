/**
 * Native-wrapper detection (docs/design/ios-support.md §4).
 *
 * The same web bundle ships as the browser PWA and, wrapped by Capacitor, as the
 * iOS/Android app. A handful of capabilities WebKit lacks (Bluetooth today; a
 * cert-pinning WS bridge later) are only available in the native wrapper, so the
 * code branches on "am I running inside Capacitor?".
 *
 * Capacitor's native runtime injects a global `Capacitor` object into the
 * WebView before any app code runs, and @capacitor/core (imported below for its
 * side effect) completes it, so this is a synchronous check: `isNativePlatform()`
 * simply returns false in a normal browser. Plugins are bound through that global
 * (registerNativePlugin) rather than per-plugin packages, so the web bundle pulls in
 * no plugin code; only the small core runtime.
 */

// Static, side-effect import: @capacitor/core's module body completes the global
// `Capacitor` object the native wrapper injects (it adds `registerPlugin`), so it
// must have run before any plugin binds below. It used to arrive by accident, via a
// static import chain from the bootstrap (Acid Mode's voice); with lazy routes no
// startup module imports it, so every native plugin bind threw and the app lost the
// wss bridge on iOS. Static, not `import()`: a dynamic import of @capacitor/core
// never resolves under capacitor://localhost (see CapacitorGlobal below).
import "@capacitor/core";

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  // The runtime's registerPlugin (same function @capacitor/core exports). Reading
  // it off the global — rather than `import("@capacitor/core")` — is deliberate:
  // besides keeping the plugin out of the web bundle, a dynamic import of
  // @capacitor/core DEADLOCKS in the WKWebView (its chunk fetch under
  // capacitor://localhost never resolves — this broke both the wss bridge and
  // Acid Mode voice until they stopped dynamically importing it).
  registerPlugin?: <T>(name: string) => T;
  isPluginAvailable?: (name: string) => boolean;
}

function cap(): CapacitorGlobal | undefined {
  return (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
}

/** Bind a native Capacitor plugin proxy by name via the injected global runtime
 * (no @capacitor/core import). Only valid on-native — callers gate on
 * isNativePlatform()/isIosNative() first. */
export function registerNativePlugin<T>(name: string): T {
  const rp = cap()?.registerPlugin;
  if (!rp) throw new Error(`Capacitor.registerPlugin unavailable (plugin ${name})`);
  return rp<T>(name);
}

/** True only inside the Capacitor native wrapper (iOS/Android), never in a
 * plain browser or the installed PWA. */
export function isNativePlatform(): boolean {
  const c = cap();
  return !!c?.isNativePlatform?.();
}

/** "ios" | "android" | "web" — "web" whenever not in the native wrapper. */
export function nativePlatform(): string {
  return cap()?.getPlatform?.() ?? "web";
}

/** Whether the running native build includes this plugin. */
export function nativePluginAvailable(name: string): boolean {
  return cap()?.isPluginAvailable?.(name) ?? false;
}

export function isIosNative(): boolean {
  return isNativePlatform() && nativePlatform() === "ios";
}

/**
 * The iPhone app, as opposed to the iPad's. Unfolded upright, an iPhone Duo shows
 * its clock and status icons in the top right corner only, but reports a top
 * safe-area inset across the whole width; an iPad uses both corners.
 */
export function isIphoneNative(): boolean {
  return isIosNative() && /\biPhone\b/.test(navigator.userAgent);
}
