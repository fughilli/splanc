import{$c as e,Ai as t,An as n,Bc as r,Cn as i,Di as a,Dn as o,En as s,Fi as c,Ft as l,Gn as u,Ii as d,It as f,K as p,Kc as m,Mc as h,Mn as g,Nc as _,Nn as v,On as y,Pc as b,Pi as x,Pn as S,Rc as C,Ri as ee,Sn as w,Tn as T,Uc as E,Yc as D,cr as O,hd as k,ji as te,jn as A,ki as j,kn as M,q as N,so as P,wn as F,wr as I,xn as ne,yn as L}from"./app-startup-DWDA4ioM.js";import{a as R,c as z,i as B,l as V,n as H,o as U,r as re,s as W,t as G}from"./ledGroups-DAPETH7V.js";import{o as ie,r as ae,s as oe}from"./deviceMapCard-C-s7qGPM.js";import{m as se,o as ce,p as le,r as ue}from"./captureBundleStore-Bj0-TtCU.js";import{a as de,i as fe,n as pe,o as me,s as he}from"./groupDevice-C6PqcGoA.js";import{t as ge}from"./saveFile-CHdo0iew.js";import{r as _e}from"./deviceSheet-abLI0rxH.js";function ve(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ye(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function be(e){let t=e.coincident.length,n=ye(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ve(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function xe(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(h({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),h({label:`Save mesh`,onClick:()=>{L.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>D(String(e),{error:!0}))}}),h({label:`Remove mesh`,variant:`danger`,onClick:()=>{L.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>D(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){D(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=O(new Uint8Array(t),e.name),d(),u()}).catch(e=>D(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var Se=!1;function K(){if(Se||typeof document>`u`)return;Se=!0;let e=document.createElement(`style`);e.textContent=Ce,document.head.appendChild(e)}var Ce=`
/* -- Groups panel (tree) -------------------------------------------------- */
.grp-panel { display: flex; flex-direction: column; gap: var(--sp-3); }
.grp-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.grp-head-title { font-weight: 600; }
.grp-head-meta { color: var(--text-dim); font-size: var(--f-caption); }
.grp-head .k-iconbtn { width: 44px; height: 44px; }
.grp-tree { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.grp-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: 52px;
  border-bottom: 1px solid var(--border);
  /* Rows' buttons stay >= 8 px apart even when a narrow panel wraps the count. */
  padding-block: 4px;
  box-sizing: border-box;
  padding-left: calc(var(--grp-depth, 0) * 18px);
}
.grp-row:last-child { border-bottom: 0; }
.grp-row--focus { background: var(--accent-quiet); border-radius: var(--r-ctrl); }
.grp-swatch {
  flex: 0 0 auto;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.grp-swatch-dot {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  /* 1 px outline: pale group colours stay visible on the light theme. */
  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.28), inset 0 0 0 1px rgb(255 255 255 / 0.12);
}
.grp-main {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 44px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: flex-start;
  background: transparent;
  border: 0;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  padding: 0;
}
.grp-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.grp-name--implicit { font-weight: 400; font-style: italic; }
.grp-count { color: var(--text-dim); font-size: var(--f-caption); }
.grp-more { flex: 0 0 auto; width: 44px; height: 44px; }
.grp-empty { color: var(--text-dim); display: flex; flex-direction: column; gap: var(--sp-3); align-items: flex-start; }
.grp-empty p { margin: 0; }
.grp-linkbtn {
  background: none;
  border: 0;
  padding: var(--sp-2) 0;
  min-height: 44px;
  color: var(--accent);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.grp-footer { display: flex; gap: var(--sp-3); flex-wrap: wrap; }
.grp-footer .k-btn { flex: 1 1 8rem; min-height: 44px; }
.grp-send { min-height: 44px; }
.grp-banner {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-3);
  border: 1px solid var(--warn);
  border-radius: var(--r-ctrl);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}
.grp-banner-text { margin: 0; }
.grp-banner-text strong { display: block; margin-bottom: var(--sp-1); }
.grp-banner-btns { display: flex; flex-direction: column; gap: var(--sp-2); }
.grp-banner-btns .k-btn { min-height: 44px; }
@media (min-width: 720px) and (max-width: 959px) {
  .grp-banner-btns { flex-direction: row; gap: var(--sp-3); }
  .grp-banner-btns .k-btn { flex: 1 1 0; }
}

/* The Groups panel opens in the map editor's panel region like the other
   tools: on a phone it grows up from the tool row (capped so the 3D view keeps
   part of the screen), on wider screens it sits in the shell's details column. */

/* -- Selection mode (full-screen viewport + toolbar) ------------------------ */
.screen--detail.detail--selecting .detail-stage {
  position: fixed;
  inset: 0;
  z-index: 200;
  height: auto !important;
  /* The shell pads the stage on desktop; full screen has no gutter. */
  padding: 0;
  background: #000;
}
.screen--detail.detail--selecting .detail-canvas { border-radius: 0; flex: 1 1 0; height: 100%; }
.screen--detail.detail--selecting .detail-viewtoggles,
.screen--detail.detail--selecting .detail-meta { display: none; }
.gsel { position: absolute; inset: 0; pointer-events: none; z-index: 6; }
.gsel-bar, .gsel-top > * { pointer-events: auto; }
.gsel-top {
  position: absolute;
  top: calc(env(safe-area-inset-top, 0px) + var(--sp-2));
  left: calc(env(safe-area-inset-left, 0px) + var(--sp-2));
  right: calc(env(safe-area-inset-right, 0px) + var(--sp-2));
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  pointer-events: none;
}
.gsel-top > * { pointer-events: auto; }
.gsel-title {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  color: #fff;
  text-shadow: 0 1px 3px rgb(0 0 0 / 0.8);
}
.gsel-title b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gsel-count { font-size: var(--f-caption); color: #d0d0d8; }
.gsel-cancel { min-height: 44px; }
.gsel-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: var(--sp-3);
  padding-left: calc(env(safe-area-inset-left, 0px) + var(--sp-3));
  padding-right: calc(env(safe-area-inset-right, 0px) + var(--sp-3));
  padding-bottom: calc(env(safe-area-inset-bottom, 0px) + var(--sp-3));
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border-top: 1px solid var(--border);
}
.gsel-row { display: flex; gap: var(--sp-2); align-items: stretch; }
.gsel-tool {
  flex: 1 1 0;
  min-width: 0;
  min-height: 52px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: var(--sp-1);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-size: var(--f-caption);
  line-height: 1.1;
  cursor: pointer;
}
.gsel-tool svg { width: 22px; height: 22px; }
.gsel-tool--on { background: var(--accent-quiet); border-color: var(--accent); }
.gsel-tool[aria-disabled="true"] { opacity: 0.45; }
.gsel-seg { flex: 2 1 0; display: flex; border: 1px solid var(--border); border-radius: var(--r-ctrl); overflow: hidden; }
.gsel-seg button {
  flex: 1 1 0;
  min-height: 52px;
  border: 0;
  background: var(--surface-2);
  color: var(--text-dim);
  font: inherit;
  font-size: var(--f-caption);
  font-weight: 600;
  cursor: pointer;
}
.gsel-seg button + button { border-left: 1px solid var(--border); }
.gsel-seg button[aria-checked="true"] { background: var(--accent); color: var(--on-accent, #fff); }
.gsel-next { flex: 1.4 1 0; min-height: 52px; padding: 0 var(--sp-2); }
.gsel-opts { display: flex; gap: var(--sp-2); align-items: center; }
.gsel-near {
  min-height: 44px;
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 0 var(--sp-3);
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-dim);
  font: inherit;
  font-size: var(--f-caption);
  white-space: nowrap;
  cursor: pointer;
}
.gsel-near svg { width: 20px; height: 20px; flex: none; }
.gsel-near[aria-pressed="true"] { border-color: var(--accent); color: var(--text); background: var(--accent-quiet); }
.gsel-hint { color: var(--text-dim); font-size: var(--f-caption); margin-left: auto; text-align: right; }
@media (min-width: 720px) {
  /* Desktop: one floating row centred at the bottom of the viewport. */
  .gsel-bar {
    left: 50%;
    right: auto;
    bottom: var(--sp-4);
    transform: translateX(-50%);
    width: max-content;
    max-width: calc(100vw - 2 * var(--sp-4));
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-3);
    border: 1px solid var(--border);
    border-radius: var(--r-card);
    box-shadow: 0 8px 30px rgb(0 0 0 / 0.35);
  }
  .gsel-row { gap: var(--sp-2); }
  .gsel-tool { flex: 0 0 auto; width: 64px; }
  .gsel-seg { flex: 0 0 auto; width: 150px; }
  .gsel-next { flex: 0 0 auto; min-width: 96px; }
  .gsel-opts { order: 3; }
  .gsel-hint { display: none; }
}

/* -- Sheets --------------------------------------------------------------- */
.gsheet { display: flex; flex-direction: column; gap: var(--sp-4); }
.gsheet-step { color: var(--text-dim); font-size: var(--f-caption); margin: 0; }
.gsheet-field { display: flex; flex-direction: column; gap: var(--sp-1); }
.gsheet-field > span { color: var(--text-dim); font-size: var(--f-caption); }
.gsheet-field input, .gsheet-field select {
  min-height: 44px;
  padding: 0 var(--sp-3);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
}
.gsheet-field input[aria-invalid="true"] { border-color: var(--err); }
.gsheet-slug { font-size: var(--f-caption); color: var(--text-dim); font-family: var(--font-mono); overflow-wrap: anywhere; }
.gsheet-err { font-size: var(--f-caption); color: var(--err); }
.gsheet-swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(44px, 1fr)); gap: var(--sp-2); }
.gsheet-swatch {
  height: 44px;
  border-radius: var(--r-ctrl);
  border: 2px solid transparent;
  box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.25);
  cursor: pointer;
  padding: 0;
}
.gsheet-swatch[aria-checked="true"] { border-color: var(--text); }
.gsheet-custom { display: flex; align-items: center; gap: var(--sp-3); }
.gsheet-swatches + .gsheet-custom { margin-top: var(--sp-1); }
.gsheet-custom .k-cswatch { width: 44px; height: 44px; }
.gsheet-btns { display: flex; flex-direction: column; gap: var(--sp-3); margin-top: var(--sp-2); }
.gsheet-btns .k-btn { width: 100%; min-height: 48px; }
.gsheet-range { display: grid; grid-template-columns: 1fr 1fr; gap: var(--sp-3); }
.gsheet-diff { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--sp-1); }
.gsheet-diff li { font-size: var(--f-caption); }
.gsheet-diff .add { color: var(--ok); }
.gsheet-diff .rem { color: var(--err); }
.gsheet-diff .chg { color: var(--warn); }
.gsheet-report { margin: 0; padding: var(--sp-3); border-radius: var(--r-ctrl); background: var(--surface-2); font-size: var(--f-caption); white-space: pre-wrap; }
.gsheet-note { margin: 0; color: var(--text-dim); font-size: var(--f-caption); }
.gsheet-suggest { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.gsheet-suggest label { display: flex; gap: var(--sp-3); align-items: center; min-height: 48px; border-bottom: 1px solid var(--border); }
.gsheet-suggest input { width: 22px; height: 22px; }
.gsheet-suggest small { display: block; color: var(--text-dim); }

/* Overflow menu: a popover on desktop (a Sheet on phones). */
.gmenu-pop {
  position: fixed;
  z-index: 330;
  min-width: 14rem;
  padding: var(--sp-2);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  box-shadow: 0 8px 30px rgb(0 0 0 / 0.4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
}
.gmenu-item {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  min-height: 40px;
  padding: 0 var(--sp-3);
  background: none;
  border: 0;
  border-radius: var(--r-ctrl);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.gmenu-item:hover { background: var(--surface); }
.gmenu-item svg { width: 18px; height: 18px; }
.gmenu-item--danger { color: var(--err); }
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var we=Array.from({length:12},(e,t)=>G(t));function J(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(y(n,r))return`A group can't go inside itself.`;if(g(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=g(e.groups,r,n);return Y({...e,groups:i},t,n)}return w(e.groups).includes(n)?`There's already a group called '${n}'.`:Y({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Y(e,t,n){let r=V(e,Math.max(1,t)).filter(e=>(e.path===void 0||y(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(e){K();let t=!1,n=r(e.title,{onClose:()=>{t||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),a.append(o,s,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let d=document.createElement(`span`);d.textContent=`Inside`;let f=document.createElement(`select`),p=document.createElement(`option`);p.value=``,p.textContent=`Top level`,f.append(p);for(let t of w(e.doc.groups)){if(e.moving!==void 0&&y(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,f.append(n)}f.value=e.initialParent??``,u.append(d,f),i.append(a,u);let m=e.initialColor??we[0],g=null;e.showColor!==!1&&(g=Ee(m,e=>m=e).el,i.append(g));let _=h({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(h({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),i.append(v),n.body.append(i);let b=()=>{let e=z(s.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},x=()=>{let t=b(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?J(e.doc,e.ledCount,t,e.moving):null;l.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return s.addEventListener(`input`,x),f.addEventListener(`change`,x),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=b();J(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,m))}),x(),N()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of we){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=p({value:l(a),title:`Group colour`,display:u,onInput:e=>{a=d(e),s(),t(a)}}),m=document.createElement(`span`);return m.textContent=`Custom…`,c.append(f.el,m),s(),n.append(r,i,c),{el:n}}function De(e,t,n){K();let i=r(e),a=document.createElement(`div`);a.className=`gsheet`;let o=t;a.append(Ee(t,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(h({label:`Use this colour`,block:!0,onClick:()=>{i.close(),n(o)}})),a.append(s),i.body.append(a)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(e,t,n,i,a=X(e,t,n)){K();let o=r(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let c=document.createElement(`p`);c.className=`gsheet-msg`,c.style.margin=`0`,c.textContent=a;let l=document.createElement(`p`);l.className=`gsheet-note`,l.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(h({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),h({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(c,l,u),o.body.append(s)}function ke(e,t,n){K();let i=r(t?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let c=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),s.append(r),a},l=c(`From LED`,0),u=c(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(h({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),n(Number(l.value),Number(u.value))}})),a.append(o,s,d),i.body.append(a)}function Ae(t,n,i){K();let a=(t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gmenu-item`+(t.danger?` gmenu-item--danger`:``),r.append(e(t.icon));let i=document.createElement(`span`);return i.textContent=t.label,r.append(i),r.addEventListener(`click`,()=>{n(),t.onClick()}),r};if(N()){let e=r(t),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let t of n){let n=a(t,e.close);n.style.minHeight=`48px`,i.append(n)}e.body.append(i);return}let o=document.createElement(`div`);o.className=`gmenu-pop`,o.setAttribute(`role`,`menu`),o.setAttribute(`aria-label`,t);let s=new AbortController,c=()=>{s.abort(),o.remove()};for(let e of n)o.append(a(e,c));document.body.append(o);let l=i.getBoundingClientRect(),u=o.offsetWidth,d=o.offsetHeight;o.style.left=`${Math.max(8,Math.min(l.right-u,innerWidth-u-8))}px`,o.style.top=`${l.bottom+d+8>innerHeight?Math.max(8,l.top-d-4):l.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{o.contains(e.target)||c()},{signal:s.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&c(),{signal:s.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(e){K();let t=r(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=s(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let c=je(a),l=[`add`,`rem`,`chg`],u=[a.added.length,a.removed.length,a.changed.length],d=0;if(u.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=l[t],n.textContent=c[d++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(c.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=h({label:`Send`,icon:`map-to-device`,block:!0}),g=h({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,g.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let _=document.createElement(`div`);_.className=`gsheet-btns`,_.append(m,g),n.append(i,o,f,p,_),t.body.append(n)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(t){K();let n=t.map.leds.map(e=>e.id),r=new Set(t.initial??[]),a=new Set(t.locked??[]),s=`lasso`,c=!1,l=!0,u=t.topology?.associations??[],d=document.createElement(`div`);d.className=`gsel`;let f=document.createElement(`div`);f.className=`gsel-top`;let p=document.createElement(`button`);p.type=`button`,p.className=`k-btn k-btn--quiet gsel-cancel`,p.append(e(`close`));let m=document.createElement(`span`);m.textContent=`Cancel`,p.append(m);let h=document.createElement(`div`);h.className=`gsel-title`;let g=document.createElement(`b`);g.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),h.append(g,_),f.append(p,h);let y=document.createElement(`div`);y.className=`gsel-bar`,y.setAttribute(`role`,`toolbar`),y.setAttribute(`aria-label`,`Select LEDs`);let b=(t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`gsel-tool`,i.append(e(n));let a=document.createElement(`span`);return a.textContent=t,i.append(a),i.addEventListener(`click`,r),i},x=document.createElement(`div`);x.className=`gsel-row gsel-tools`;let C=new Map;for(let e of Ne){let t=b(e.label,e.icon,()=>I(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&u.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),C.set(e.id,t),x.append(t)}let ee=document.createElement(`div`);ee.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{c=t,L()}),n},E=T(`Add`,!1),O=T(`Remove`,!0);w.append(E,O);let k=b(`Invert`,`invert`,()=>{r=o(r,n),L()});k.title=`Invert (I)`;let te=b(`Clear`,`eraser`,()=>{r=new Set,L()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=t.nextLabel,j.title=`${t.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let e=[...r].sort((e,t)=>e-t);B(),t.onNext(e)}),ee.append(w,k,te,j);let M=document.createElement(`div`);M.className=`gsel-opts`;let N=document.createElement(`button`);N.type=`button`,N.className=`gsel-near`,N.setAttribute(`role`,`switch`);let P=document.createElement(`span`);P.textContent=`Nearest side only`,N.append(e(`eye`),P),N.title=`Lasso and box take only the LEDs facing you`,N.addEventListener(`click`,()=>{l=!l,L()});let F=document.createElement(`span`);F.className=`gsel-hint`,F.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,M.append(N,F),y.append(x,ee,M),d.append(f,y);function I(e){if(e===`segment`&&u.length===0){D(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(e===`range`){ke(t.map.ledCount,c,(e,n)=>{r=i(r,A(e,n,t.map.ledCount),c?`remove`:`add`),L()});return}s=e,L()}let ne=(e,t)=>{if(s===`segment`){let t=e[0];if(t===void 0)return;r=i(r,S(u,t),c?`remove`:`add`)}else r=t===`toggle`?i(r,e,`toggle`):i(r,e,c||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of C){let n=e===s;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!c)),O.setAttribute(`aria-checked`,String(c)),N.setAttribute(`aria-pressed`,String(l)),N.setAttribute(`aria-checked`,String(l));let e=s===`lasso`||s===`box`?s:`tap`;t.view.setSelectionTool(e,ne),t.view.selectionNearestSide=l,t.view.setSelectedLeds(r),t.view.setLockedLeds(a.size?a:null);let n=r.size,i=v(r);_.textContent=`${n} LED${n===1?``:`s`}`+(i>1?` · ${i} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),j.disabled=(t.requireSome??!0)&&n===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),V();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)k.click();else{let e=Ne.find(e=>e.key===n);e&&I(e.id)}},z=!0;function B(){z&&(z=!1,document.removeEventListener(`keydown`,R),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),d.remove())}function V(){B(),t.onCancel()}return p.addEventListener(`click`,V),t.screenEl.classList.add(`detail--selecting`),t.stage.append(d),document.addEventListener(`keydown`,R),L(),{close:B,ids:()=>[...r].sort((e,t)=>e-t),el:d}}function Fe(e,t,n=w(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return G(i<0?0:i)}function Ie(e,t,n,r){let i=w(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=re(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(R(e).groups);function Le(e){K();let t=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=r,a=Z(r),o=W(r,t()),s=null,c=!1,l=null,u=null,d=document.createElement(`div`);d.className=`grp-panel`;let f=document.createElement(`div`);f.className=`grp-head`;let p=document.createElement(`div`),m=document.createElement(`div`);m.className=`grp-head-title`,m.textContent=`Groups`;let _=document.createElement(`div`);_.className=`grp-head-meta`,p.append(m,_);let y=C(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=V();if(r.groups.length===0)return;let t=w(r.groups).length;Oe(``,0,e,()=>N({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],y)});f.append(p,y);let b=document.createElement(`div`);b.className=`grp-banner`,b.style.display=`none`;let S=document.createElement(`ul`);S.className=`grp-tree`,S.setAttribute(`aria-label`,`LED groups`);let E=document.createElement(`div`);E.className=`grp-empty`;let O=document.createElement(`div`);O.className=`grp-footer`;let k=h({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),te=h({label:`Save`,icon:`save`,onClick:()=>void me()});O.append(k,te);let A=h({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});A.classList.add(`grp-send`),A.style.display=`none`;let j=document.createElement(`p`);j.className=`gsheet-note`,j.style.display=`none`,d.append(f,b,S,E,O,A,j);function N(e,n=!0){r=e,o=W(r,t()),(!n||s!==null&&!o.byPath.has(s))&&(s=null),z()}function ne(){let t=e.view();if(t){if(!c){t.setGroupColors(null);return}t.setGroupColors(Ie(r,o,e.map(),s))}}function z(){let n=w(r.groups);_.textContent=r.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${V()} of ${t()} LEDs grouped`,S.innerHTML=``;for(let e of n)S.append(re(e,n));if(S.style.display=n.length?``:`none`,E.style.display=n.length?`none`:``,!n.length){E.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,E.append(e)}te.disabled=Z(r)===a,ne(),e.onLayout()}function V(){let e=new Set;for(let t of o.byPath.values())for(let n of t.members)e.add(n);return e.size}function re(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(s===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(T(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=o.byPath.get(e),c=a?a.members.length:0,l=i?U(i.ranges):[],u=a?a.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let f=document.createElement(`span`);f.className=`grp-swatch-dot`,f.style.background=q(Fe(r,e,t)),d.append(f),d.addEventListener(`click`,()=>ue(e));let p=document.createElement(`button`);p.type=`button`,p.className=`grp-main`,p.setAttribute(`aria-pressed`,String(s===e));let m=document.createElement(`span`);m.className=`grp-name`+(i?``:` grp-name--implicit`),m.textContent=M(e);let h=document.createElement(`span`);h.className=`grp-count`;let g=v(l);h.textContent=`${c} LED${c===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(g>1?` · ${g} runs`:``),p.append(m,h),p.addEventListener(`click`,()=>{s=s===e?null:e,z()});let _=C(`more`,{title:`Options for ${e}`,className:`grp-more`});return _.addEventListener(`click`,()=>Ae(e,ie(e),_)),n.append(d,p,_),n}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ae(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function oe(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,n){let i=w(r.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:t(),initialParent:n,initialColor:G(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,n)}),onConfirm:(t,n)=>{let i=B({...r,groups:[...r.groups,{path:t,ranges:H(e),color:n}]});s=t,N(i),D(`Group '${t}' created: ${e.length} LEDs`)}})}function ce(e){let t=r.groups.find(t=>t.path===e),n=t?U(t.ranges):[],i=new Set(n),a=o.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{N({...r,groups:ae(e,{ranges:H(t)})}),s=e,z()}})}function le(e,i){Te({title:i,doc:r,ledCount:t(),initialName:M(e),initialParent:n(e),moving:e,showColor:!1,confirmLabel:i===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=g(r.groups,e,t);n!==null&&(s!==null&&(s===e||s.startsWith(e+`.`))&&(s=t+s.slice(e.length)),N({...r,groups:n}))}})}function ue(e){De(`Colour of ${e}`,Fe(r,e),t=>N({...r,groups:ae(e,{color:t})}))}function de(e){let t=w(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,o.byPath.get(e)?.members.length??0,()=>{N({...r,groups:F(r.groups,e)},!1),D(`Deleted '${e}'`)})}function fe(t){let n=e.view();if(!n)return;l?.close();let r=s;s=null,ne(),l=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{l=null,t.onNext(e)},onCancel:()=>{l=null,s=r,z()}})}async function me(){let t=R({...r,mapId:e.map().mapId});await L.setGroups(e.mapId,t.groups.length?t:null),i=t,a=Z(r),z(),D(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let he=pe();function ge(){let n=I.client;if(!n?.isConnected){D(`No device connected`,{error:!0});return}if(ee(e.map())){D(x,{error:!0});return}let i=R({...r,mapId:e.map().mapId});if(u&&u.mapId!==i.mapId){D(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:n.welcome?.deviceName||`the device`,before:u?.groups?.groups??(u&&u.groupsHash===0?[]:null),deviceHasGroups:(u?.groupsHash??0)!==0,next:i,send:async()=>{Z(r)!==a&&await me();let e=await he.send(n,i,t());return u=await he.read(n).catch(()=>u),ve(),e}})}function _e(){let t=I.client;if(A.style.display=`none`,j.style.display=`none`,!t?.isConnected){u=null,ve();return}if(!he.supported(t)){j.style.display=``,j.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}A.style.display=``,he.read(t).then(e=>{u=e,ve()}).catch(()=>{u=null,ve()}),e.onLayout()}function ve(){b.innerHTML=``;let t=R({...i,mapId:e.map().mapId}),n=t.groups.length?P(t):0,r=u!==null&&u.mapId===t.mapId&&u.groupsHash!==n;if(b.style.display=r?``:`none`,r&&u){let n=u,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(h({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=I.client;t?.isConnected&&he.pull(t).then(async t=>{u=t,N({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),ve()}).catch(e=>D(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),h({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),b.append(i,o)}e.onLayout()}return z(),{el:d,activate:()=>{c=!0,ne(),_e()},deactivate:()=>{c=!1,s=null,l?.close(),l=null,z()},newGroup:()=>oe(),dirty:()=>Z(r)!==a,dispose:()=>{l?.close(),l=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=W(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=I.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:i}=e,a=r(`Export map`,{desktop:`details`}),o=ze(n),s=null,c=`y`,l=()=>{let e=Ue(n,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=b({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=b({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let g=(e,n,r)=>{try{ge(r(),Je(t,e),n)}catch(e){D(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(h({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>Ge(n,{topology:i,channels:s,up:c,groups:e.groups??null}))}),h({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>qe(n,{name:t,topology:i,channels:s}))})),a.body.append(u,_),Ze(o).then(e=>{e&&(s=e,l())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(n,r,i={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let s=document.createElement(`div`);s.className=`screen screen--detail`;let u=document.createElement(`canvas`);u.className=`detail-canvas`,u.width=640,u.height=420;let p=document.createElement(`div`);p.className=`detail-meta metric`;let g=document.createElement(`div`);g.className=`detail-viewtoggles`;let v=document.createElement(`div`);v.className=`detail-stage`,v.append(u,g,p);let y=document.createElement(`div`);y.className=`detail-dock`;let b=document.createElement(`div`);b.className=`detail-toolrow`,b.addEventListener(`scroll`,Ve,{passive:!0});let x=document.createElement(`div`);x.className=`detail-tools`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let S=m();i.preview||x.append(S.el),b.append(x);let C=document.createElement(`div`);C.className=`detail-toolrow detail-actionrow`,C.addEventListener(`scroll`,Ve,{passive:!0});let w=i.preview?x:document.createElement(`div`);i.preview||(w.className=`detail-tools detail-actions`,w.setAttribute(`role`,`group`),w.setAttribute(`aria-label`,`Map actions`),C.append(w));let T={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},O=null,A=null,M=document.createElement(`div`);M.className=`detail-panelregion`,M.append(T.xform.el,T.topo.el,T.groups.el,T.mesh.el),i.preview||y.append(M),y.append(b),i.preview||y.append(C);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(y),s.append(v,N);let P=!1,F=!1,R=null,z,B=null,V=null,H=null,U=!1,re=.5,W={...$e},G=null,ge=null,ye=``,Se=null,K=null,Ce=null,q=!1,we={coincident:!1,edges:!1,chords:!1},J=null,Y=0,Te=()=>{let e=J?.stages??[];R?.setStage(Y>0?e[Y-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(t,n,r,i)=>{let a=document.createElement(`button`);return a.type=`button`,a.className=`viewtoggle`+(r?` viewtoggle--on`:``),a.title=n,a.setAttribute(`aria-label`,n),a.setAttribute(`aria-pressed`,String(r)),a.appendChild(e(t)),a.addEventListener(`click`,()=>{r=!r,a.classList.toggle(`viewtoggle--on`,r),a.setAttribute(`aria-pressed`,String(r)),i(r)}),a},X=(t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`k-actiontile`,i.append(e(t));let a=document.createElement(`span`);return a.textContent=n,i.appendChild(a),i.addEventListener(`click`,r),i},Oe=(e,t,n)=>{let r=T[e],i=X(t,n,t=>{let n=O===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),D(t)},{capture:!0}),e),Ae=(t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`topo-disclosure`+(n?` topo-disclosure--open`:``),r.setAttribute(`aria-expanded`,String(n)),r.append(e(`chevron-down`));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!ge)return;let e=je(V);ge.disabled=e===`none`||e===ye},Ne=()=>{Se&&(Se.disabled=!P)};async function Pe(){if(i.preview)return Fe();let e=await L.get(r);if(F)return;if(!e){N.hidden=!0,s.replaceChildren(_(`Map not found.`));return}B=e,o.textContent=B.name||`Map`,o.title=o.textContent,I.setSelectedMap(r);let t=B.map;R=new ne(u,t),R.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,R.setTrajectory(t.trajectory??null),R.setMesh(B.mesh??null),R.start(),p.textContent=`${t.ledCount} LEDs · rms ${(B.rmsReprojPx||0).toFixed(1)} px · ${new Date(B.updatedAt).toLocaleDateString()}`+(ee(t)?` · ${d}`:``),g.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{R&&(R.showTrajectory=e)})),T.mesh.content.append(xe(r,B.mesh??null,e=>R?.setMesh(e))),G=Le({mapId:r,map:()=>B.map,topology:()=>V??B?.topology??null,view:()=>R,screenEl:s,stage:v,initial:B.groups??null,onLayout:()=>ze()}),T.groups.content.append(G.el),x.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),w.append(X(`download`,`Export`,()=>{B&&Re(B,V??B.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let c=B.map.leds.length===0;w.append(ke(X(`camera`,`Add scan`,()=>n.navigate(`/capture?supplement=${encodeURIComponent(r)}`)),c?`This map has no solved LEDs to register a new scan to.`:null)),ce()&&w.append(ke(X(`alert`,`Bundle`,()=>void ut()),B.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(w,B.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>n.navigate(a(r))),B.topology&&B.topology.segments.length>0&&(V=f(B.topology),R.setTopology(V)),ye=je(B.topology??null),st(),i.topologyOpen?He(`topo`):i.groupsOpen&&He(`groups`)}function Fe(){if(B=oe(),B===null){N.hidden=!0,s.replaceChildren(_(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=B.map;R=new ne(u,e),R.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,R.setTrajectory(e.trajectory??null),R.start();let t=ie.lastPulled()?.info;p.textContent=`${e.ledCount} LEDs`+(t?.mapped===void 0?``:` · ${t.mapped} mapped · ${t.interpolated??0} interpolated`),g.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e))),B.topology&&B.topology.segments.length>0&&(V=f(B.topology),R.setTopology(V));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=ee(e);r.textContent=i?d:`Preview of the map on ${t?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=h({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let e=I.client;if(!e?.isConnected){D(`No device connected`,{error:!0}),a.disabled=!1;return}ie.save(e).then(e=>{D(`Map saved to library`),n.navigate(`/map/${e}`)}).catch(e=>{a.disabled=!1,D(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(x.append(X(`download`,`Export`,()=>{B&&Re(B,V??null)})),i){N.prepend(_(r));return}Ie(x,`Calibrate`,()=>void ae(e=>n.navigate(e))),N.prepend(_(r,a))}function Ie(e,n,r){if(F)return;let i=X(`camera`,n,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,o,s=0;function c(){let n=I.client,r=n?.isConnected&&t(n.welcome)?n:null,c=r?.welcome?.sessionId;if(r===a&&c===o)return;a=r,o=c;let l=++s,u=t=>{t!==void 0&&(i.disabled=t!==`ready`,t===`none`?i.remove():i.parentNode||e.append(i))};if(i.disabled=!0,!r){i.remove();return}let d=te(r);d===void 0&&i.remove(),u(d),j(r).then(e=>{l===s&&u(e)})}let l=I.subscribe(c);z=()=>{s++,l()},c()}function Z(e,t){R&&(R[e]=t)}let Re=async(e,t)=>{let n=(await L.get(r).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:n})};function ze(){let e=O?T[O].content.offsetHeight:0;M.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){S.position(O?T[O].tool:null)}function Ve(){for(let[e,t]of[[b,x],[C,w]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=O?T[O]:null,n=e?T[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(T)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),s.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),ze(),Be(),e===`topo`&&V===null&&ct()}let Ue=!1;function We(){P=!0,Me(),Ne()}function Q(e){if(B===null)return;let t=he(B.map,V??void 0,e);B.map=t.map,t.topology&&(V=t.topology),R?.update(B.map),V&&R?.setTopology(V),We()}function Ge(e){if(B===null)return;let t=Ke(),n=B.map,r=V??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=he(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(B.map=n,r&&(V=r),R?.update(B.map),V&&R?.setTopology(V),We())}function Ke(){let e=B?de(B.map):null;return e?e.centroid:[0,0,0]}function qe(){if(B===null)return;let e=me(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),D(`Centered on origin`)}function Je(){if(B===null)return;let e=fe(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),D(`Scaled to unit box`)}async function Ye(){let e=await L.get(r);e&&(B=e,V=e.topology&&e.topology.segments.length>0?e.topology:null,R?.update(B.map),R?.setTopology(V),P=!1,Me(),Ne(),D(`Reverted edits`))}async function Xe(){B===null||!P||(await L.setMap(r,B.map,V??void 0),P=!1,Ne(),ye=je(V),Me(),D(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=h({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));Se=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),Se),T.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!q){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(J===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=J;$.textContent=be(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ve(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=T.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=E({label:`Cleanup`,min:0,max:1,step:.02,value:re,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{re=e,ct()}});e.append(n.el),K=n.el,Ce=n.input;let r=Ae(`Fine-tune`,U),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=U?``:`none`;let a=()=>{K?.classList.toggle(`k-slider--disabled`,U),Ce&&(Ce.disabled=U)};a(),r.addEventListener(`click`,()=>{U=!U,i.style.display=U?``:`none`,r.classList.toggle(`topo-disclosure--open`,U),r.setAttribute(`aria-expanded`,String(U)),a()});let o=(e,t,n,r,a)=>{i.append(E({label:t,min:n,max:r,step:a,value:W[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{W[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=Ae(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Ee(e,!1,e=>{we[t]=e,R?.setDebugOverlay(J,we)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:J?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=E({label:`Stage`,min:0,max:f.length,step:1,value:Y,format:p,onInput:e=>{Y=e,Te()}});m.el.classList.add(`topo-debug-stage`);let g=()=>{u.classList.toggle(`topo-debug-layers--off`,!q),m.el.classList.toggle(`topo-debug-layers--off`,!q)};g();let _=Ee(`Diagnostics`,q,e=>{q=e,g(),e?ct():(J=null,Y=0,m.input.value=`0`,m.setValueText(p(0)),R?.setStage(null),R?.setDebugOverlay(null,we),ot())});l.append(_,u,m.el,$,it,at),e.append(s,l),ot(),ge=h({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(ge),e.append(v),Me()}async function ct(e=!1){if(B===null||R===null)return;let t=B.map,n=e||U?{...W}:et(re,W);q&&(n.debug=!0),H?.abort();let r=new AbortController;H=r;let i=window.setTimeout(()=>{H===r&&(rt.style.display=``)},300);try{let e=await l(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,V=f(e),R.setTopology(V),J=q?e.debug??null:null,R.setDebugOverlay(J,we),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||D(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{H===r&&(H=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(V===null||V.segments.length===0){D(`No topology to save`,{error:!0});return}await L.setTopology(r,V),B&&(B.topology=V),ye=je(V),Me(),D(`Topology saved`)}async function ut(){if(!B)return;let e=await L.getObservations(r);if(!e){D(`This map kept no capture data`,{error:!0});return}let t=le({name:B.name,map:B.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:k.version??null,gitCommit:k.gitCommit,gitDirty:k.gitDirty},solver:{version:null,wasmSha256:null},device:se()}),n=await ue.save(t);D(n?`Capture bundle saved (${n.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,n?{}:{error:!0})}async function dt(){let e=I.client;if(e===null||!e.isConnected){D(`No device connected`,{error:!0}),_e();return}if(B!==null){if(ee(B.map)){D(c,{error:!0,ms:9e3});return}try{await e.submitMap(B.map),V&&V.segments.length>0&&await e.submitTopology(V);let t=(await L.get(r))?.groups??null,n=pe();t&&t.groups.length>0&&n.supported(e)?(await n.send(e,{...t,mapId:B.map.mapId},B.map.ledCount),D(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):D(`Sent to device`)}catch(e){D(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:s,title:o,details:N,onMount:()=>{A=new ResizeObserver(()=>{Ve(),O&&(ze(),Be())}),A.observe(b),A.observe(x),i.preview||(A.observe(C),A.observe(w)),Pe()},onUnmount:()=>{F=!0,A?.disconnect(),z?.(),H?.abort(),G?.dispose(),R?.stop(),R=null}}}export{nt as MapDetailScreen};