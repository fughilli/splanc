/**
 * Scene styles: the library's Effects / Scenes switch and scene rows, the scene editor
 * (on top of the power flow's pw-* tiles and the schedule's sc-* notes), and Show Mode's
 * scene list. Controls keep >= 8 px apart and stack full width on phones (owner rule: no
 * crammed buttons).
 */

let installed = false;

export function installSceneStyles(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
}

const CSS = `
.scn-tabs {
  display: inline-flex;
  gap: var(--sp-1);
  padding: var(--sp-1);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  background: var(--surface);
  margin-bottom: var(--sp-3);
}
.scn-tab {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-weight: 600;
  min-height: 36px;
  padding: 0 var(--sp-4);
  border-radius: calc(var(--r-ctrl) - 2px);
  cursor: pointer;
}
.scn-tab[aria-selected="true"] { background: var(--accent-quiet); color: var(--text); }
.scn-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.scn-pane { grid-column: 1 / -1; display: flex; flex-direction: column; max-width: 760px; }
.scn-list { display: flex; flex-direction: column; gap: var(--sp-3); }
.scn-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  width: 100%;
  text-align: left;
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.scn-row:hover { border-color: var(--accent); }
.scn-swatch {
  flex: none;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
  width: 44px;
  height: 44px;
  padding: 5px;
  border-radius: var(--r-ctrl);
  background: var(--surface-2);
}
.scn-swatch span { border-radius: 3px; background: var(--accent); opacity: 0.85; }
.scn-swatch span[data-i="1"] { background: var(--warn, #f59e0b); }
.scn-swatch span[data-i="2"] { background: var(--ok, #22c55e); }
.scn-swatch span[data-i="3"] { background: #a78bfa; }
.scn-swatch span[data-i="4"] { background: #f472b6; }
.scn-swatch span[data-i="5"] { background: #38bdf8; }
.scn-row-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 auto; }
.scn-row-name { font-weight: 600; overflow-wrap: anywhere; }
.scn-row-meta { color: var(--text-dim); font-size: var(--f-caption); }
.scn-badge {
  flex: none;
  font-size: var(--f-caption);
  color: var(--text-dim);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 2px var(--sp-2);
}
.scn-badge[data-state="unsaved"] { color: var(--text); border-color: var(--warn, var(--accent)); }
.scn-new { margin-top: var(--sp-2); }
.scn-intro { color: var(--text-dim); margin: 0 0 var(--sp-3); line-height: 1.5; max-width: 60ch; }

.scn-editor { display: flex; flex-direction: column; gap: var(--sp-4); padding-bottom: var(--sp-2); }
.scn-entry-num {
  flex: none;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--surface-2);
  font-weight: 600;
  font-size: var(--f-caption);
}
.scn-entry[data-problem="true"] { border-color: var(--warn, var(--accent)); }
.scn-stack { display: flex; flex-direction: column; gap: var(--sp-3); }

.show-list-tabs { display: inline-flex; gap: var(--sp-1); }
.show-list-tabs .scn-tab { min-height: 40px; padding: 0 var(--sp-3); }
.show-scenes {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: 0;
  gap: var(--sp-2);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.show-scenes[hidden] { display: none; }
.show-scenes > * { flex: none; }
.show-scene-now {
  padding: var(--sp-3);
  border-radius: var(--r-card);
  background: var(--surface-2);
  font-size: var(--f-caption);
  color: var(--text-dim);
  line-height: 1.5;
}
.show-scene-result { margin: 0; padding: 0 var(--sp-3); font-size: var(--f-caption); color: var(--text-dim); }
.show-scene-result.is-error { color: var(--danger, var(--text)); }
.show-scene-now strong { color: var(--text); }
.show-scene-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface);
}
.show-scene-row[data-current="true"] { border-color: var(--accent); background: var(--accent-quiet); }
.show-scene-row[data-focus="true"] { outline: 2px solid var(--accent); outline-offset: 1px; }
.show-scene-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 auto; }
.show-scene-name { font-weight: 600; }
.show-scene-meta { color: var(--text-dim); font-size: var(--f-caption); }
`;
