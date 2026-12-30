/**
 * Kiosk styles, injected once: the visitor screen (`#/kiosk`, ui/screens/kioskVisitor.ts),
 * its "Make your own" sheet, the floating countdown chip and the owner's kiosk section.
 * Mobile-first, one column, thumb-sized targets (>= 56 px), >= 8 px between controls
 * (the "no crammed buttons" rule), on the app's own theme tokens (light and dark).
 */

let installed = false;

export function installKioskStyles(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
}

const CSS = `
.screen--kiosk {
  min-height: 100dvh;
  box-sizing: border-box;
  padding: max(16px, env(safe-area-inset-top)) 16px max(24px, env(safe-area-inset-bottom));
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 560px;
  margin: 0 auto;
  color: var(--text);
}
/* Author display rules would otherwise beat the [hidden] attribute. */
.screen--kiosk [hidden], .kv-sheet [hidden] { display: none !important; }
.kv-top { display: flex; align-items: center; gap: 12px; min-height: 44px; }
.kv-title { margin: 0; flex: 1; min-width: 0; font-size: var(--f-title); font-weight: 700; overflow-wrap: anywhere; }
.kv-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  font-size: var(--f-caption);
  font-weight: 600;
  white-space: nowrap;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kv-pill-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text-dim); flex: none; }
.kv-pill[data-state="connected"] .kv-pill-dot { background: var(--ok); }
.kv-pill[data-state="connecting"] .kv-pill-dot { background: var(--warn); animation: kv-blink 1s infinite; }
.kv-pill[data-state="error"] .kv-pill-dot { background: var(--err); }
@keyframes kv-blink { 50% { opacity: 0.3; } }

.kv-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  padding: 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.kv-card--center { text-align: center; align-items: stretch; }
.kv-card h2 { margin: 0; font-size: var(--f-display); line-height: 1.2; overflow-wrap: anywhere; }
.kv-card p { margin: 0; color: var(--text-dim); font-size: var(--f-body); line-height: 1.45; }
.kv-card[data-tone="warn"] { border-color: var(--warn); }
.kv-big {
  appearance: none;
  border: 0;
  border-radius: 16px;
  min-height: 64px;
  padding: 14px 20px;
  font: inherit;
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--on-accent, #fff);
  background: var(--accent);
  cursor: pointer;
  width: 100%;
  touch-action: manipulation;
  text-decoration: none;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}
.kv-big:active { transform: translateY(1px); }
.kv-big:disabled { opacity: 0.6; }
.kv-actions { display: flex; flex-direction: column; gap: 12px; }

.kv-now-label { font-size: var(--f-caption); color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.06em; }
.kv-now-name { font-size: var(--f-display); font-weight: 700; margin: 0; overflow-wrap: anywhere; }
.kv-now-line { font-size: var(--f-body); color: var(--text-dim); font-variant-numeric: tabular-nums; }
.kv-now[data-mode="control"] .kv-now-line, .kv-now[data-mode="scratch"] .kv-now-line { color: var(--accent); font-weight: 600; }

.kv-back { display: flex; flex-direction: column; gap: 12px; }
.kv-countdown {
  border-radius: var(--r-card);
  padding: 10px 14px;
  background: var(--surface-2, var(--surface));
  border: 1px solid var(--border);
  font-size: var(--f-body);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.kv-countdown[data-low="1"] { border-color: var(--warn); }

.kv-section { display: flex; flex-direction: column; gap: 12px; }
.kv-section h3 { margin: 0; font-size: var(--f-title); }
.kv-controls { display: flex; flex-direction: column; gap: 12px; }

.kv-tiles { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (min-width: 520px) { .kv-tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.kv-tile {
  appearance: none;
  border: 2px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface);
  color: var(--text);
  min-height: 88px;
  padding: 12px 10px;
  font: inherit;
  font-size: var(--f-body);
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  overflow-wrap: anywhere;
  cursor: pointer;
  touch-action: manipulation;
}
.kv-tile[aria-pressed="true"] { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-quiet); }
.kv-tile:disabled { opacity: 0.55; }
.kv-tile[data-busy="1"] { animation: kv-blink 0.8s infinite; }

.kv-footer { display: flex; flex-direction: column; gap: 12px; padding-top: 8px; }
.kv-link {
  appearance: none;
  background: none;
  border: 0;
  padding: 12px;
  min-height: 44px;
  font: inherit;
  font-size: var(--f-body);
  color: var(--text-dim);
  text-decoration: underline;
  cursor: pointer;
  text-align: center;
}
.kv-qr { display: flex; justify-content: center; }
.kv-qr svg { display: block; width: min(240px, 70vw); height: auto; background: #fff; border-radius: 12px; padding: 8px; box-sizing: border-box; }

/* "Make your own" sheet. */
.kv-sheet { display: flex; flex-direction: column; gap: 12px; }
.kv-preview { position: relative; height: 200px; border-radius: var(--r-card); overflow: hidden; background: #000; }
.kv-preview canvas { width: 100%; height: 100%; display: block; }
.kv-code {
  width: 100%;
  box-sizing: border-box;
  min-height: 180px;
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.45;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  padding: 10px;
  resize: vertical;
}
.kv-diag { font-size: var(--f-caption); color: var(--text-dim); min-height: 1.2em; }
.kv-diag[data-kind="err"] { color: var(--err); }
.kv-chat { display: flex; flex-direction: column; gap: 8px; max-height: 220px; overflow-y: auto; }
.kv-msg { padding: 8px 12px; border-radius: 12px; font-size: var(--f-body); line-height: 1.4; background: var(--surface-2, var(--surface)); border: 1px solid var(--border); }
.kv-msg[data-who="me"] { align-self: flex-end; background: var(--accent-quiet); }
.kv-ask { display: flex; flex-direction: column; gap: 8px; }
.kv-ask textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 64px;
  font: inherit;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  padding: 10px;
}
.kv-more summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; gap: 8px; font-weight: 600; color: var(--text-dim); list-style: none; }
.kv-more summary::-webkit-details-marker { display: none; }
.kv-more summary::before { content: "\\25B8"; transition: transform 0.15s; }
.kv-more[open] summary::before { transform: rotate(90deg); }
.kv-more[open] summary { margin-bottom: 8px; }
.kv-note { font-size: var(--f-caption); color: var(--text-dim); margin: 0; }

/* Floating kiosk countdown chip (effects workspace / Acid Mode / anywhere but #/kiosk). */
.kiosk-chip {
  position: fixed;
  left: 50%;
  bottom: max(12px, env(safe-area-inset-bottom));
  transform: translateX(-50%);
  z-index: 290; /* below an open sheet (300): it covered the sheet's last lines on a phone */
  padding: 8px 14px;
  border-radius: 999px;
  background: rgba(20, 10, 26, 0.92);
  border: 1px solid rgba(255, 122, 26, 0.6);
  color: #fff4e8;
  font-size: 0.875rem;
  font-weight: 600;
  max-width: calc(100vw - 32px);
  box-sizing: border-box;
  text-align: center;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
}
.kiosk-chip[hidden] { display: none; }
/* Acid Mode owns the bottom (its big mic): sit under its top bar instead. */
.kiosk-chip--top {
  z-index: 900;
  bottom: auto;
  top: calc(max(12px, env(safe-area-inset-top)) + 6px);
  padding: 6px 10px;
  font-size: 0.8125rem;
  white-space: nowrap;
}

/* Kiosk owner section (device detail). */
.kiosk-section { display: flex; flex-direction: column; gap: 10px; }
.kiosk-section h3 { margin: 0; font-size: 1rem; }
.kiosk-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.kiosk-row label { flex: 1; min-width: 10rem; }
.kiosk-row input[type="number"] { width: 6rem; }
.kiosk-secret { font-family: var(--font-mono, monospace); font-size: 0.8125rem; word-break: break-all; color: var(--text-dim); }
.kiosk-status-line { font-size: 0.875rem; color: var(--text-dim); }
`;
