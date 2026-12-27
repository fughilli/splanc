/**
 * Effects tab (the app's home) + tune sheet styles, injected once (design
 * tokens from kit/tokens.css). See docs/ux/oobe-review.md.
 */

let installed = false;

export function installEffectsHomeStyles(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);
}

const CSS = `
/* -- fixture card: what the app is connected to, and the next step -- */
.screen--effects-lib { container: effects-library / inline-size; }
.fxhome-card {
  display: grid;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  padding: var(--sp-4);
  margin-bottom: var(--sp-4);
}
.fxhome-summary {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  align-self: center;
  min-width: 0;
}
.fxhome-card[data-preview] {
  gap: var(--sp-4);
  padding: var(--sp-2);
}
.fxhome-card[data-preview] .fxhome-summary {
  gap: var(--sp-2);
  padding: 0 var(--sp-2) var(--sp-2);
}
.fxhome-card[data-preview] .fxhome-card-title {
  color: var(--text-dim);
  font-size: var(--f-caption);
}
.fxhome-current {
  margin: 0;
  font-size: clamp(1.4rem, 4vw, 2.2rem);
  font-weight: 650;
  line-height: 1.1;
  overflow-wrap: anywhere;
}
.fxhome-stage {
  display: grid;
  position: relative;
  place-items: center;
  aspect-ratio: 16 / 10;
  border-radius: var(--r-ctrl);
  overflow: hidden;
  background: #08080b;
}
.fxhome-stage[hidden],
.fxhome-stage canvas[hidden] { display: none; }
.fxhome-stage canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.fxhome-stage-hint {
  color: #b6b8c3;
  font-size: var(--f-caption);
}
.fxhome-card-head {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  min-width: 0;
}
.fxhome-card-dot {
  flex: 0 0 auto;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--text-dim);
}
.fxhome-card[data-kind="connected"] .fxhome-card-dot { background: var(--ok); }
.fxhome-card[data-kind="connecting"] .fxhome-card-dot { background: var(--warn); }
.fxhome-card[data-kind="unreachable"] .fxhome-card-dot { background: var(--err); }
.fxhome-card-title {
  margin: 0;
  font-size: var(--f-title);
  font-weight: 600;
  min-width: 0;
  overflow-wrap: anywhere;
}
.fxhome-card-body {
  margin: 0;
  color: var(--text-dim);
  line-height: 1.4;
}
.desktop-details .fxhome-current { font-size: 1.5rem; }
@container effects-library (min-width: 32rem) {
  .fxhome-card .k-btn { align-self: flex-start; min-width: 14rem; }
  .fxhome-card[data-preview] {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-6);
  }
  .fxhome-card[data-preview] .fxhome-summary {
    padding: var(--sp-3) var(--sp-4) var(--sp-3) 0;
  }
}

/* -- effect rows -- */
.fxhome-row {
  --fxhome-thumb-size: 64px;
  position: relative;
  display: flex;
  min-width: 0;
}
.fxhome-thumb {
  position: relative;
  width: var(--fxhome-thumb-size);
  height: var(--fxhome-thumb-size);
  background: radial-gradient(circle, #31313a 1px, transparent 1.5px) center / 8px 8px #141419;
}
.fxhome-thumb-media,
.fxhome-thumb-live {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.fxhome-thumb-media:has(+ .fxhome-thumb-live:not([hidden])) { display: none; }
.fxhome-playback {
  position: absolute;
  inset-inline-start: calc(var(--sp-3) + 1px);
  top: 50%;
  translate: 0 -50%;
  width: var(--fxhome-thumb-size);
  height: var(--fxhome-thumb-size);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--r-ctrl);
  background: transparent;
  color: #fff;
  cursor: pointer;
}
.fxhome-playback[hidden],
.screen--effects-lib .fx-device-badge[hidden] { display: none; }
.fxhome-playback:focus-visible {
  outline-offset: -2px;
}
@media (prefers-reduced-motion: reduce) {
  .fxhome-playback { display: none; }
}
.fxhome-playback svg {
  box-sizing: content-box;
  width: 16px;
  height: 16px;
  padding: 7px;
  border-radius: 50%;
  background: rgb(0 0 0 / 68%);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 35%);
  fill: currentColor;
  stroke: currentColor;
  stroke-width: 1;
}

/* User-authored names can take a second line in narrow cells. */
.screen--effects-lib .map-row:not(.fxhome-row--builtin) .map-name {
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
}
.fxhome-blurb {
  color: var(--text-dim);
  font-size: var(--f-caption);
  line-height: 1.35;
  margin-top: 2px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/* -- tune sheet -- */
.fxtune { display: flex; flex-direction: column; gap: var(--sp-4); }
.fxtune-action:empty { display: none; }
.fxtune-help {
  margin: 0 0 var(--sp-4);
  font-size: var(--f-body);
  line-height: 1.5;
  color: var(--text);
}
.fxtune-heading {
  margin: 0 0 var(--sp-2);
  font-size: var(--f-caption);
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-dim);
}
.fxtune-adjust[hidden] { display: none; }
`;
