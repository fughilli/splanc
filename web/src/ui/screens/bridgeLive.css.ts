/**
 * "Live via bridge" styles, injected once (design tokens from kit/tokens.css),
 * like the other screens' *.css.ts.
 */

let installed = false;

export function installBridgeLiveStyles(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
}

const CSS = `
.bridge-screen { display:flex; flex-direction:column; gap:var(--sp-3); padding:var(--sp-3); }
.bridge-head { display:flex; align-items:center; justify-content:space-between; gap:var(--sp-3); min-height:32px; }
.bridge-head > * { min-width:0; max-width:60%; }
.bridge-head > * span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
/* The issues chip keeps its slot when empty (visibility, not display): no reflow. */
.bridge-head .bridge-issues { background:var(--surface-2); color:var(--text-dim); border:1px solid var(--border); }
.bridge-head .bridge-issues[data-hidden="1"] { visibility:hidden; }
.bridge-head .bridge-issues svg { width:14px; height:14px; color:var(--warn); }
.bridge-dim { color:var(--text-dim); font-size:13px; }
.bridge-sub { font-weight:600; margin-bottom:var(--sp-2); }
.bridge-lan { font-size:13px; display:flex; flex-wrap:wrap; align-items:center; gap:var(--sp-2); }
.bridge-lan:empty { display:none; }
.bridge-chips { display:flex; flex-wrap:wrap; gap:var(--sp-2); }
/* Reachability (net/bridgeReach.ts): subtle, no size change, still selectable. */
.bridge-chips .k-chip[data-reach="unknown"] { opacity:.75; }
.bridge-chips .k-chip[data-reach="unreachable"] { opacity:.55; outline:1px dashed var(--warn); outline-offset:-1px; }
.bridge-chips .k-chip[data-lagging="1"] { outline:1px solid var(--warn); outline-offset:-1px; }
.bridge-lock { margin-left:6px; font-size:11px; }
.bridge-cue-status { min-height:1.4em; line-height:1.4em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.bridge-issue-list { display:flex; flex-direction:column; gap:var(--sp-2); margin:var(--sp-3) 0; }
.bridge-issue { padding:var(--sp-2) var(--sp-3); border:1px solid var(--border); border-radius:var(--sp-2);
  background:var(--surface-2); border-left:3px solid var(--text-dim); }
.bridge-issue[data-kind="unreachable"] { border-left-color:var(--warn); }
.bridge-issue-top { display:flex; justify-content:space-between; align-items:baseline; gap:var(--sp-2); flex-wrap:wrap; }
.bridge-issue-name { font-weight:600; }
.bridge-issue-msg { font-size:13px; color:var(--text-dim); margin-top:2px; overflow-wrap:anywhere; }
.bridge-cue { display:flex; gap:var(--sp-2); align-items:center; margin:var(--sp-2) 0; }
.bridge-select { flex:1; min-width:0; padding:8px; border-radius:var(--sp-1); border:1px solid var(--border);
  background:var(--surface); color:var(--text); font:inherit; }
.bridge-color { display:flex; flex-direction:column; gap:var(--sp-2); margin:var(--sp-3) 0; font-size:14px; }
.bridge-row { display:flex; align-items:center; gap:var(--sp-2); margin:var(--sp-2) 0; font-size:14px; }
.bridge-tools, .bridge-pads { display:flex; flex-wrap:wrap; gap:var(--sp-2); margin-top:var(--sp-2); }
.bridge-footer { display:flex; flex-direction:column; gap:var(--sp-2); margin-top:var(--sp-3); }
.bridge-setup-link { margin-top: var(--sp-3); }
.bridge-adv summary { cursor:pointer; color:var(--text-dim); font-size:13px; margin:var(--sp-2) 0; }
`;
