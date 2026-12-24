/**
 * AI-settings styles (FUG-87), injected once. Reuses the Appearance screen's
 * `.settings-*` classes for layout (installSettingsStyles) and only adds the
 * few extras this screen needs: the model row, the download progress bar, and
 * the status line. Design tokens come from kit/tokens.css.
 */

let installed = false;

export function installAiSettingsStyles(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
}

const CSS = `
.aiset-sub { color: var(--text-dim); margin: 0 0 var(--sp-3); line-height: 1.45; }
/* Provider choices: a wrapping grid (>= 8 px gaps), full-width rows on phones. */
.aiset-kinds {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: var(--sp-2);
}
.aiset-kind {
  background: var(--surface-2);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  font: inherit;
  text-align: left;
  padding: 0.6rem var(--sp-3);
  min-height: 44px;
  cursor: pointer;
}
.aiset-kind:hover { border-color: var(--text-dim); }
.aiset-kind.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, var(--surface-2)); font-weight: 600; }
.aiset-status {
  font-size: var(--f-caption);
  color: var(--text-dim);
  margin: 0 0 var(--sp-3);
}
.aiset-status.ok { color: var(--accent); }
.aiset-note {
  font-size: var(--f-caption);
  color: var(--text-dim);
  margin: var(--sp-2) 0 0;
  line-height: 1.4;
}
.aiset-field { display: block; margin: var(--sp-2) 0; }
.aiset-field > span {
  display: block;
  font-size: var(--f-caption);
  color: var(--text-dim);
  margin-bottom: 2px;
}
.aiset-field input, .aiset-field select {
  width: 100%;
  box-sizing: border-box;
  padding: var(--sp-2);
  background: var(--surface, #1a1a1a);
  color: inherit;
  border: 1px solid var(--border);
  border-radius: var(--radius, 8px);
  font: inherit;
}
.aiset-row { display: flex; gap: var(--sp-3); align-items: flex-end; flex-wrap: wrap; }
.aiset-row > .aiset-field { flex: 1 1 200px; margin-bottom: 0; }
.aiset-row > button { flex: 0 0 auto; }
.aiset-progress {
  height: 6px;
  border-radius: 3px;
  background: var(--border);
  overflow: hidden;
  margin: var(--sp-2) 0 0;
}
.aiset-progress > i {
  display: block;
  height: 100%;
  width: 0%;
  background: var(--accent);
  transition: width 0.2s ease;
}
.aiset-progress-text { font-size: var(--f-caption); color: var(--text-dim); margin-top: 4px; }
.aiset-warn {
  color: #f0b429;
  border: 1px solid color-mix(in srgb, #f0b429 40%, transparent);
  border-radius: var(--radius, 8px);
  padding: var(--sp-2);
  margin: var(--sp-2) 0;
}
.aiset-cards {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  margin: var(--sp-2) 0;
  max-height: 340px;
  overflow: auto;
}
.aiset-card {
  border: 1px solid var(--border);
  border-radius: var(--radius, 8px);
  padding: var(--sp-2);
  cursor: pointer;
}
.aiset-card:hover { border-color: var(--text-dim); }
.aiset-card.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.aiset-card-name { font-weight: 600; word-break: break-all; }
.aiset-card a { display: inline-block; margin-top: 4px; font-size: var(--f-caption); color: var(--text-dim); }
.aiset-badges { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.aiset-badge {
  font-size: var(--f-caption);
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--border);
  color: var(--text-dim);
}
.aiset-badge.tools { background: var(--accent); color: #000; font-weight: 600; }

/* Per-chip download/load/delete controls */
.aiset-card-head { display: flex; align-items: center; gap: var(--sp-2); }
.aiset-card-head .aiset-card-name { flex: 1 1 auto; }
.aiset-card-ctrls { flex: 0 0 auto; display: flex; gap: 6px; }
.aiset-ctrl {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
}
.aiset-ctrl svg { width: 18px; height: 18px; }
.aiset-ctrl:disabled { cursor: default; opacity: 0.9; }
.aiset-ctrl.blue { color: #4a9eff; border-color: color-mix(in srgb, #4a9eff 45%, var(--border)); }
.aiset-ctrl.green { color: #2fbf5f; border-color: color-mix(in srgb, #2fbf5f 55%, var(--border)); }
.aiset-ctrl.red { color: #e5484d; border-color: color-mix(in srgb, #e5484d 45%, var(--border)); }
.aiset-ctrl.gray { color: var(--text-dim); }
.aiset-ctrl.yellow { color: #f0b429; border-color: color-mix(in srgb, #f0b429 55%, var(--border)); }
.aiset-ctrl.busy {
  position: relative;
  overflow: hidden;
  color: var(--text-dim);
}
.aiset-ctrl.busy::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(
    100deg,
    transparent 20%,
    color-mix(in srgb, var(--accent) 45%, transparent) 50%,
    transparent 80%
  );
  transform: translateX(-100%);
  animation: aiset-shimmer 1.1s ease-in-out infinite;
}
@keyframes aiset-shimmer {
  to { transform: translateX(100%); }
}
.aiset-chip-progress { margin: 6px 0 0; }
.aiset-chip-progress .aiset-progress > i { background: #4a9eff; }

/* Voice card (D-541 PR 8). */
.vset .aiset-field { margin-top: var(--sp-3); }
.vset-row { flex-wrap: wrap; }
.vset-row .settings-row-label { flex: 1 1 14rem; }
.vset-row .settings-row-hint { max-width: 34rem; }
.vset-kokoro { margin-top: var(--sp-2); }
.vset-line { margin: var(--sp-2) 0 0; color: var(--text-dim); font-size: var(--f-caption); }
.vset-actions { display: flex; flex-wrap: wrap; gap: var(--sp-3); margin-top: var(--sp-3); }
.vset-actions[hidden] { display: none; }
.vset-pause { margin-top: var(--sp-4); padding-top: var(--sp-4); border-top: 1px solid var(--border); }
.vset-pause .k-slider { margin-bottom: var(--sp-1); }
.vset-pause .k-slider-head { font-size: inherit; color: var(--text); font-weight: 600; margin-bottom: var(--sp-2); }
.vset-pause .k-slider-val { font-weight: 600; }
.vset-pause input[type="range"] { min-height: 32px; }
.vset-pause-ends { display: flex; justify-content: space-between; gap: var(--sp-3); color: var(--text-dim); font-size: var(--f-caption); }
`;
