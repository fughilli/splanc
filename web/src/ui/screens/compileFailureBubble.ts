/**
 * The one-time info bubble on the first AI compile failure (owner decision
 * D-867; feedback/appCompileTelemetry.ts). Automatic compile-error reports are
 * opt-in, so the first time an AI edit doesn't compile the chat shows this,
 * once per install:
 *
 *   - "Send feedback for this error": the AI report sheet, pre-filled with it;
 *   - "Turn on automatic reports": Settings ▸ AI, at the switch;
 *   - ✕: dismissed.
 *
 * Any of the three removes it for good (claimCompileBubble already marked it
 * shown). Two full buttons with room between them, never crammed.
 */

import {
  claimCompileBubble,
  markCompileBubble,
  openCompileReportsSetting,
} from "../../feedback/appCompileTelemetry";
import type { CompileDiagnostic } from "../../feedback/compileFailure";
import { Button, IconButton, icon } from "../kit";

const STYLE_ID = "compile-failure-bubble-styles";

function installStyles(): void {
  if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = `
.cfb { position: relative; margin: var(--sp-2) 0; padding: var(--sp-3); border-radius: var(--r-card);
  background: var(--surface-2); border: 1px solid var(--border); border-left: 3px solid var(--accent);
  display: flex; flex-direction: column; gap: var(--sp-2); }
.cfb-head { display: flex; align-items: center; gap: var(--sp-2); padding-right: 36px; }
.cfb-head svg { width: 18px; height: 18px; color: var(--accent); flex: none; }
.cfb-title { font-weight: 600; }
.cfb-close { position: absolute; top: var(--sp-1); right: var(--sp-1); }
.cfb-body { margin: 0; color: var(--text-dim); font-size: var(--f-caption); line-height: 1.45; }
.cfb-err { font-family: var(--font-mono); font-size: 0.75rem; color: var(--text); word-break: break-word; }
.cfb-actions { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: var(--sp-1); }
.cfb-actions > button { flex: 1 1 220px; max-width: 360px; justify-content: center; }
.cfb-actions > button.cfb-secondary { background: transparent; color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
`;
  document.head.appendChild(s);
}

export interface CompileBubbleOpts {
  diagnostic: CompileDiagnostic;
  /** Open the AI report sheet pre-filled with this failure (omit where there is none). */
  onSend?: () => void;
  /** Tests: instead of navigating to Settings. */
  onOptIn?: () => void;
}

/** The bubble element (already claimed). */
export function compileFailureBubble(opts: CompileBubbleOpts): HTMLElement {
  installStyles();
  const el = document.createElement("div");
  el.className = "cfb";
  el.setAttribute("role", "status");
  el.dataset["bubble"] = "compile-failure";

  const head = document.createElement("div");
  head.className = "cfb-head";
  const title = document.createElement("span");
  title.className = "cfb-title";
  title.textContent = "That AI edit didn't compile";
  head.append(icon("info"), title);

  const close = IconButton("close", {
    title: "Dismiss",
    className: "cfb-close",
    onClick: () => {
      markCompileBubble("dismissed");
      el.remove();
    },
  });

  const body = document.createElement("p");
  body.className = "cfb-body";
  const err = document.createElement("span");
  err.className = "cfb-err";
  err.textContent = `line ${opts.diagnostic.line}: ${opts.diagnostic.msg}`;
  body.append(
    err,
    document.createElement("br"),
    "Errors like this show us which language features AIs trip over. You can send feedback for this one error, " +
      "or turn on automatic compile-error reports in Settings to help improve Splanc. Nothing is sent unless you choose to.",
  );

  const actions = document.createElement("div");
  actions.className = "cfb-actions";
  if (opts.onSend) {
    const send = opts.onSend;
    actions.appendChild(
      Button({
        label: "Send feedback for this error",
        variant: "primary",
        onClick: () => {
          markCompileBubble("sent");
          el.remove();
          send();
        },
      }),
    );
  }
  const optIn = Button({
      label: "Turn on automatic reports",
      variant: "primary",
      onClick: () => {
        markCompileBubble("optin");
        el.remove();
        (opts.onOptIn ?? (() => openCompileReportsSetting()))();
      },
    });
  // With "Send feedback" beside it, this one is the secondary (outlined) action.
  if (opts.onSend) optIn.classList.add("cfb-secondary");
  actions.appendChild(optIn);

  el.append(head, close, body, actions);
  return el;
}

/** Claim the once-per-install bubble and build it, or null when it isn't due. */
export function maybeCompileFailureBubble(opts: CompileBubbleOpts): HTMLElement | null {
  return claimCompileBubble() ? compileFailureBubble(opts) : null;
}

/** The report sheet's pre-filled note for this failure. */
export function compileFailureNote(d: CompileDiagnostic): string {
  return `The AI's edit didn't compile: line ${d.line}: ${d.msg}`;
}
