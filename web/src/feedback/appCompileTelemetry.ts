/**
 * Compile failures after AI edits, in the app (compileFailure.ts): the setting
 * (Settings ▸ AI ▸ "AI compile-error reports"), one tracker per chat surface,
 * and the reports it makes going through the same outbox and relay as the
 * user's own AI problem reports (appFeedback.ts).
 *
 * The chat screens call {@link recordEditorCompile} for EVERY compile of the
 * effect with its origin: "agent" when the compile came from the AI's
 * set_script, "human" otherwise. Human compiles are never recorded; they only
 * end an AI episode (the user fixed it themselves).
 *
 * Reports are opt-in (owner decision D-867). Until the user turns them on,
 * nothing is sent: the counts stay on the phone, and the first AI compile
 * failure offers a one-time bubble (compileFailureBubble.ts) to send feedback
 * for that error or to turn automatic reports on.
 */

import { aiSummary, coarseUserAgent } from "../bugs/appBugReport";
import { appBuildInfo } from "../buildInfo";
import { appLogMasks } from "../store/appLogStore";
import { newFeedbackId } from "./agentTrace";
import { feedbackQueue, feedbackRelay } from "./appFeedback";
import {
  COMPILE_TELEMETRY_DEFAULT,
  CompileFailureTracker,
  buildCompileFailureReport,
  parseTelemetryMode,
  type CompileAttempt,
  type CompileDiagnostic,
  type CompileTelemetryMode,
} from "./compileFailure";
import { submitFeedback } from "./feedbackClient";
import type { KeyValue } from "./feedbackQueue";

const SETTING_KEY = "splanc.compileTelemetry.v1";

function storage(): KeyValue | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** The user's choice, or the shipped default. */
export function compileTelemetryMode(kv: KeyValue | undefined = storage()): CompileTelemetryMode {
  try {
    return parseTelemetryMode(kv?.getItem(SETTING_KEY)) ?? COMPILE_TELEMETRY_DEFAULT;
  } catch {
    return COMPILE_TELEMETRY_DEFAULT;
  }
}

export function setCompileTelemetryMode(mode: CompileTelemetryMode, kv: KeyValue | undefined = storage()): void {
  try {
    kv?.setItem(SETTING_KEY, mode);
  } catch {
    /* private mode: this session only */
  }
}

// -- the first-failure bubble -------------------------------------------------------

const BUBBLE_KEY = "splanc.compileBubble.v1";
const FOCUS_KEY = "splanc.settingsFocus";
export type BubbleState = "shown" | "dismissed" | "sent" | "optin";

/** What happened to the one-time bubble on this install (null: never shown). */
export function compileBubbleState(kv: KeyValue | undefined = storage()): BubbleState | null {
  try {
    const v = kv?.getItem(BUBBLE_KEY);
    return v === "shown" || v === "dismissed" || v === "sent" || v === "optin" ? v : null;
  } catch {
    return null;
  }
}

export function markCompileBubble(state: BubbleState, kv: KeyValue | undefined = storage()): void {
  try {
    kv?.setItem(BUBBLE_KEY, state);
  } catch {
    /* private mode */
  }
}

/**
 * Claim the bubble for an AI compile failure: true once per install, while
 * automatic reports are off (already opted in: nothing to offer). Marks it
 * shown, so it never comes back, whatever the user does with it.
 */
export function claimCompileBubble(kv: KeyValue | undefined = storage()): boolean {
  if (!kv || compileTelemetryMode(kv) !== "off" || compileBubbleState(kv) !== null) return false;
  markCompileBubble("shown", kv);
  return true;
}

/** Take the user to Settings ▸ AI with the compile-error reports switch in view. */
export function openCompileReportsSetting(kv: KeyValue | undefined = storage()): void {
  try {
    kv?.setItem(FOCUS_KEY, "compile-telemetry");
  } catch {
    /* ignore */
  }
  if (typeof location !== "undefined") location.hash = "#/settings/ai";
}

/** Settings: the setting to scroll to and highlight once (then forgotten). */
export function takeSettingsFocus(kv: KeyValue | undefined = storage()): string | null {
  try {
    const v = kv?.getItem(FOCUS_KEY) ?? null;
    if (v) kv?.removeItem(FOCUS_KEY);
    return v;
  } catch {
    return null;
  }
}

type Surface = "web-editor" | "web-acid";
const trackers = new Map<Surface, CompileFailureTracker>();
const conversations = new Map<Surface, () => { role: "user" | "assistant" | "tool"; text: string }[]>();

function trackerFor(surface: Surface): CompileFailureTracker {
  let t = trackers.get(surface);
  if (!t) {
    const kv = storage();
    t = new CompileFailureTracker({
      mode: () => compileTelemetryMode(),
      known: () => appLogMasks(),
      ...(kv ? { kv: prefixed(kv, surface) } : {}),
      sink: (batch) => {
        const report = buildCompileFailureReport({
          id: newFeedbackId(),
          surface,
          app: {
            version: appBuildInfo.version ?? "dev",
            commit: appBuildInfo.gitCommitShort || null,
            browser: coarseUserAgent(globalThis.navigator?.userAgent ?? ""),
          },
          batch,
          ...(batch.mode === "full" ? { conversation: conversations.get(surface)?.() ?? [] } : {}),
          known: appLogMasks(),
        });
        const q = feedbackQueue();
        if (!q.enqueue(report)) return;
        const { relay, headers } = feedbackRelay();
        void q.flush((r) => submitFeedback(relay, r, { headers }), relay).catch(() => undefined);
      },
    });
    trackers.set(surface, t);
  }
  return t;
}

/** Each surface keeps its own episode state. */
function prefixed(kv: KeyValue, p: string): KeyValue {
  return {
    getItem: (k) => kv.getItem(`${k}.${p}`),
    setItem: (k, v) => kv.setItem(`${k}.${p}`, v),
    removeItem: (k) => kv.removeItem(`${k}.${p}`),
  };
}

/** One compile on an AI chat screen. Never throws. Returns the failure's first
 * diagnostic when it was an AI edit that didn't compile (the screen may offer
 * the first-failure bubble), else null. */
export function recordEditorCompile(
  surface: Surface,
  c: {
    source: string;
    ok: boolean;
    diagnostics: readonly CompileDiagnostic[];
    origin: CompileAttempt["origin"];
    unavailable?: boolean;
    provider?: string | null;
    /** The visible conversation (sent only in mode "full"). */
    conversation?: () => { role: "user" | "assistant" | "tool"; text: string }[];
  },
): CompileDiagnostic | null {
  try {
    if (c.conversation) conversations.set(surface, c.conversation);
    const ai = aiSummary();
    const model = typeof ai["model"] === "string" ? (ai["model"] as string) : null;
    const vendor = typeof ai["vendor"] === "string" ? (ai["vendor"] as string) : null;
    const failed = trackerFor(surface).attempt({
      source: c.source,
      ok: c.ok,
      diagnostics: c.diagnostics,
      origin: c.origin,
      path: surface,
      tool: c.origin === "agent" ? "set_script" : "editor",
      compiler: appBuildInfo.version ?? "dev",
      provider: c.provider ?? vendor ?? (typeof ai["kind"] === "string" ? (ai["kind"] as string) : null),
      model,
      ...(c.unavailable ? { unavailable: true } : {}),
    });
    return failed ? (c.diagnostics[0] ?? { line: 1, col: 1, msg: "compile failed" }) : null;
  } catch {
    /* telemetry never breaks the editor */
    return null;
  }
}

let installed = false;
/** Send due batches every few minutes. The trackers' state is saved on every
 * compile, so a closed page loses nothing: the next start abandons stale
 * episodes and sends them. */
export function installCompileTelemetry(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const tickAll = (force: boolean): void => {
    for (const s of ["web-editor", "web-acid"] as const) {
      // Only surfaces with saved state: don't create trackers for nothing.
      if (trackers.has(s) || storage()?.getItem(`splanc.compileFailures.v1.${s}`)) trackerFor(s).tick(force);
    }
  };
  setInterval(() => tickAll(false), 5 * 60_000);
  setTimeout(() => tickAll(false), 10_000);
}
