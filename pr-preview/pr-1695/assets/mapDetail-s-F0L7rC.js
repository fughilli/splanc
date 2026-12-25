import{$ as e,$r as t,An as n,Cn as r,Dn as i,En as a,It as o,J as s,Jn as c,Kn as l,Lt as u,Mn as d,Ms as f,Nn as p,On as m,Os as h,Qr as g,Sn as _,Ss as v,Tn as y,Ts as b,W as ee,Wl as x,Yr as S,Zr as C,_s as w,bn as T,ds as E,fs as te,jn as D,kn as O,ps as k,q as A,vn as j,wn as M,xn as N,ys as P}from"./app-startup-D7YSsJ-R.js";import{a as F,c as I,i as ne,l as L,n as R,o as z,r as B,s as V,t as H}from"./ledGroups-DAPETH7V.js";import{o as re,r as ie,s as ae}from"./deviceMapCard-BA3kUpb4.js";import{m as oe,o as se,p as ce,r as le}from"./captureBundleStore-B2hCLd_c.js";import{a as ue,i as de,n as fe,o as pe,s as me}from"./groupDevice-BfoWwxTq.js";import{t as U}from"./saveFile-CHdo0iew.js";import{r as he}from"./deviceSheet-giYyLJtu.js";function ge(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function _e(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ve(e){let t=e.coincident.length,n=_e(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ge(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function ye(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),i.append(a,o,s,c,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(c.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(E({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),E({label:`Save mesh`,onClick:()=>{j.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>h(String(e),{error:!0}))}}),E({label:`Remove mesh`,variant:`danger`,onClick:()=>{j.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>h(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){h(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=l(new Uint8Array(t),e.name),f(),d()}).catch(e=>h(String(e),{error:!0})).finally(()=>{s.value=``})}}),f(),i}var be=!1;function W(){if(be||typeof document>`u`)return;be=!0;let e=document.createElement(`style`);e.textContent=xe,document.head.appendChild(e)}var xe=`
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
  left: var(--sp-2);
  right: var(--sp-2);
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
.gsel-seg button[aria-checked="true"] { background: var(--accent); color: #fff; }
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
`;function G(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var K=Array.from({length:12},(e,t)=>H(t));function Se(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(i(n,r))return`A group can't go inside itself.`;if(D(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let a=D(e.groups,r,n);return q({...e,groups:a},t,n)}return N(e.groups).includes(n)?`There's already a group called '${n}'.`:q({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function q(e,t,n){let r=L(e,Math.max(1,t)).filter(e=>(e.path===void 0||i(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function J(e){W();let t=!1,n=P(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let c=document.createElement(`input`);c.type=`text`,c.autocomplete=`off`,c.spellcheck=!1,c.placeholder=`e.g. Tip 3`,c.value=e.initialName??``;let l=document.createElement(`div`);l.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),a.append(o,c,l,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let f=document.createElement(`span`);f.textContent=`Inside`;let p=document.createElement(`select`),m=document.createElement(`option`);m.value=``,m.textContent=`Top level`,p.append(m);for(let t of N(e.doc.groups)){if(e.moving!==void 0&&i(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,p.append(n)}p.value=e.initialParent??``,d.append(f,p),r.append(a,d);let h=e.initialColor??K[0],g=null;e.showColor!==!1&&(g=Ce(h,e=>h=e).el,r.append(g));let _=E({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(E({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(v),n.body.append(r);let y=()=>{let e=I(c.value);return p.value?e?`${p.value}.${e}`:`${p.value}.`:e},b=()=>{let t=y(),n=c.value.trim()!==``;l.textContent=n?`Saved as ${t}`:``;let r=n?Se(e.doc,e.ledCount,t,e.moving):null;u.textContent=r??``,c.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return c.addEventListener(`input`,b),p.addEventListener(`change`,b),c.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=y();Se(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,h))}),b(),s()||requestAnimationFrame(()=>c.focus()),{close:n.close}}function Ce(t,n){let r=document.createElement(`div`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=`Colour`;let a=document.createElement(`div`);a.className=`gsheet-swatches`,a.setAttribute(`role`,`radiogroup`),a.setAttribute(`aria-label`,`Colour`);let o=t,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===o))};for(let e of K){let t=document.createElement(`button`);t.type=`button`,t.className=`gsheet-swatch`,t.setAttribute(`role`,`radio`),t.setAttribute(`aria-label`,G(e)),t.dataset.c=String(e),t.style.background=G(e),t.addEventListener(`click`,()=>{o=e,c(),n(e)}),s.push(t),a.append(t)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=A({value:u(o),title:`Group colour`,display:e,onInput:e=>{o=d(e),c(),n(o)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,l.append(f.el,p),c(),r.append(i,a,l),{el:r}}function we(e,t,n){W();let r=P(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ce(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(E({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Te(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=Te(e,t,n)){W();let a=P(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(E({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),E({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Ee(e,t,n){W();let r=P(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(E({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function De(e,t,n){W();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(f(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(s()){let n=P(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let c=n.getBoundingClientRect(),l=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,i.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Oe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function ke(e){W();let t=P(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=y(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Oe(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let d=document.createElement(`pre`);d.className=`gsheet-report`,d.style.display=`none`;let f=E({label:`Send`,icon:`map-to-device`,block:!0}),p=E({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});f.addEventListener(`click`,()=>{f.disabled=!0,f.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{d.style.display=``,d.textContent=e.join(`
`)||`Sent.`,f.style.display=`none`,p.querySelector(`span`).textContent=`Done`}).catch(e=>{d.style.display=``,d.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,f.disabled=!1,f.querySelector(`span`).textContent=`Try again`})});let m=document.createElement(`div`);m.className=`gsheet-btns`,m.append(f,p),n.append(r,a,u,d,m),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ae(e){W();let t=e.map.leds.map(e=>e.id),r=new Set(e.initial??[]),i=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let m=document.createElement(`div`);m.className=`gsel-top`;let g=document.createElement(`button`);g.type=`button`,g.className=`k-btn k-btn--quiet gsel-cancel`,g.append(f(`close`));let v=document.createElement(`span`);v.textContent=`Cancel`,g.append(v);let y=document.createElement(`div`);y.className=`gsel-title`;let b=document.createElement(`b`);b.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let ee=document.createElement(`span`);ee.className=`gsel-count`,ee.setAttribute(`aria-live`,`polite`),y.append(b,ee),m.append(g,y);let x=document.createElement(`div`);x.className=`gsel-bar`,x.setAttribute(`role`,`toolbar`),x.setAttribute(`aria-label`,`Select LEDs`);let S=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(f(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},C=document.createElement(`div`);C.className=`gsel-row gsel-tools`;let w=new Map;for(let e of X){let t=S(e.label,e.icon,()=>I(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),w.set(e.id,t),C.append(t)}let T=document.createElement(`div`);T.className=`gsel-row gsel-actions`;let E=document.createElement(`div`);E.className=`gsel-seg`,E.setAttribute(`role`,`radiogroup`),E.setAttribute(`aria-label`,`Add or remove`),E.setAttribute(`data-layout-joined`,``);let te=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,L()}),n},D=te(`Add`,!1),O=te(`Remove`,!0);E.append(D,O);let k=S(`Invert`,`invert`,()=>{r=a(r,t),L()});k.title=`Invert (I)`;let A=S(`Clear`,`eraser`,()=>{r=new Set,L()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=e.nextLabel,j.title=`${e.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let t=[...r].sort((e,t)=>e-t);B(),e.onNext(t)}),T.append(E,k,A,j);let M=document.createElement(`div`);M.className=`gsel-opts`;let N=document.createElement(`button`);N.type=`button`,N.className=`gsel-near`,N.setAttribute(`role`,`switch`);let P=document.createElement(`span`);P.textContent=`Nearest side only`,N.append(f(`eye`),P),N.title=`Lasso and box take only the LEDs facing you`,N.addEventListener(`click`,()=>{c=!c,L()});let F=document.createElement(`span`);F.className=`gsel-hint`,F.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,M.append(N,F),x.append(C,T,M),u.append(m,x);function I(t){if(t===`segment`&&l.length===0){h(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Ee(e.map.ledCount,s,(t,i)=>{r=_(r,n(t,i,e.map.ledCount),s?`remove`:`add`),L()});return}o=t,L()}let ne=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;r=_(r,p(l,t),s?`remove`:`add`)}else r=t===`toggle`?_(r,e,`toggle`):_(r,e,s||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of w){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),O.setAttribute(`aria-checked`,String(s)),N.setAttribute(`aria-pressed`,String(c)),N.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,ne),e.view.selectionNearestSide=c,e.view.setSelectedLeds(r),e.view.setLockedLeds(i.size?i:null);let n=r.size,a=d(r);ee.textContent=`${n} LED${n===1?``:`s`}`+(a>1?` · ${a} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),j.disabled=(e.requireSome??!0)&&n===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),V();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)k.click();else{let e=X.find(e=>e.key===n);e&&I(e.id)}},z=!0;function B(){z&&(z=!1,document.removeEventListener(`keydown`,R),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function V(){B(),e.onCancel()}return g.addEventListener(`click`,V),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,R),L(),{close:B,ids:()=>[...r].sort((e,t)=>e-t),el:u}}function je(e,t,n=N(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return H(i<0?0:i)}function Me(e,t,n,r){let i=N(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=G(je(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=B(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=G(je(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(F(e).groups);function Ne(e){W();let t=()=>e.map().ledCount,n=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=n,a=Z(n),o=V(n,t()),s=null,l=!1,u=null,f=null,p=document.createElement(`div`);p.className=`grp-panel`;let g=document.createElement(`div`);g.className=`grp-head`;let _=document.createElement(`div`),v=document.createElement(`div`);v.className=`grp-head-title`,v.textContent=`Groups`;let y=document.createElement(`div`);y.className=`grp-head-meta`,_.append(v,y);let b=w(`more`,{title:`More`,onClick:()=>De(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=re();if(n.groups.length===0)return;let t=N(n.groups).length;Y(``,0,e,()=>I({...n,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],b)});g.append(_,b);let x=document.createElement(`div`);x.className=`grp-banner`,x.style.display=`none`;let S=document.createElement(`ul`);S.className=`grp-tree`,S.setAttribute(`aria-label`,`LED groups`);let C=document.createElement(`div`);C.className=`grp-empty`;let T=document.createElement(`div`);T.className=`grp-footer`;let te=E({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>se()}),k=E({label:`Save`,icon:`save`,onClick:()=>void U()});T.append(te,k);let A=E({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});A.classList.add(`grp-send`),A.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,p.append(g,x,S,C,T,A,P);function I(e,r=!0){n=e,o=V(n,t()),(!r||s!==null&&!o.byPath.has(s))&&(s=null),B()}function L(){let t=e.view();if(t){if(!l){t.setGroupColors(null);return}t.setGroupColors(Me(n,o,e.map(),s))}}function B(){let r=N(n.groups);y.textContent=n.groups.length===0?`No groups yet`:`${r.length} group${r.length===1?``:`s`} · ${re()} of ${t()} LEDs grouped`,S.innerHTML=``;for(let e of r)S.append(ie(e,r));if(S.style.display=r.length?``:`none`,C.style.display=r.length?`none`:``,!r.length){C.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,C.append(e)}k.disabled=Z(n)===a,L(),e.onLayout()}function re(){let e=new Set;for(let t of o.byPath.values())for(let n of t.members)e.add(n);return e.size}function ie(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(s===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(M(e))),r.dataset.path=e;let i=n.groups.find(t=>t.path===e),a=o.byPath.get(e),c=a?a.members.length:0,l=i?z(i.ranges):[],u=a?a.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${e}`,f.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=G(je(n,e,t)),f.append(p),f.addEventListener(`click`,()=>de(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(s===e));let g=document.createElement(`span`);g.className=`grp-name`+(i?``:` grp-name--implicit`),g.textContent=m(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=d(l);_.textContent=`${c} LED${c===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{s=s===e?null:e,B()});let y=w(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>De(e,ae(e),y)),r.append(f,h,y),r}function ae(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>le(e)},{label:`Rename`,icon:`tag`,onClick:()=>ue(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>se(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ue(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>de(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>pe(e)}]}function oe(e,t){let r=n.groups.findIndex(t=>t.path===e);if(r>=0)return n.groups.map((e,n)=>n===r?{...e,...t}:e);let i=-1;n.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=n.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function se(e=``){me({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ce(t,e)})}function ce(e,r){let i=N(n.groups);J({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:n,ledCount:t(),initialParent:r,initialColor:H(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>me({title:`New group`,subtitle:r?`in ${r}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ce(e,r)}),onConfirm:(t,r)=>{let i=ne({...n,groups:[...n.groups,{path:t,ranges:R(e),color:r}]});s=t,I(i),h(`Group '${t}' created: ${e.length} LEDs`)}})}function le(e){let t=n.groups.find(t=>t.path===e),r=t?z(t.ranges):[],i=new Set(r),a=o.byPath.get(e)?.members??new Uint32Array;me({title:`Edit LEDs`,subtitle:e,initial:r,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{I({...n,groups:oe(e,{ranges:R(t)})}),s=e,B()}})}function ue(e,r){J({title:r,doc:n,ledCount:t(),initialName:m(e),initialParent:O(e),moving:e,showColor:!1,confirmLabel:r===`Rename`?`Rename`:`Move`,onConfirm:t=>{let r=D(n.groups,e,t);r!==null&&(s!==null&&(s===e||s.startsWith(e+`.`))&&(s=t+s.slice(e.length)),I({...n,groups:r}))}})}function de(e){we(`Colour of ${e}`,je(n,e),t=>I({...n,groups:oe(e,{color:t})}))}function pe(e){let t=N(n.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,o.byPath.get(e)?.members.length??0,()=>{I({...n,groups:r(n.groups,e)},!1),h(`Deleted '${e}'`)})}function me(t){let n=e.view();if(!n)return;u?.close();let r=s;s=null,L(),u=Ae({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{u=null,t.onNext(e)},onCancel:()=>{u=null,s=r,B()}})}async function U(){let t=F({...n,mapId:e.map().mapId});await j.setGroups(e.mapId,t.groups.length?t:null),i=t,a=Z(n),B(),h(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let he=fe();function ge(){let r=c.client;if(!r?.isConnected){h(`No device connected`,{error:!0});return}let i=F({...n,mapId:e.map().mapId});if(f&&f.mapId!==i.mapId){h(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}ke({deviceName:r.welcome?.deviceName||`the device`,before:f?.groups?.groups??(f&&f.groupsHash===0?[]:null),deviceHasGroups:(f?.groupsHash??0)!==0,next:i,send:async()=>{Z(n)!==a&&await U();let e=await he.send(r,i,t());return f=await he.read(r).catch(()=>f),ve(),e}})}function _e(){let t=c.client;if(A.style.display=`none`,P.style.display=`none`,!t?.isConnected){f=null,ve();return}if(!he.supported(t)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}A.style.display=``,he.read(t).then(e=>{f=e,ve()}).catch(()=>{f=null,ve()}),e.onLayout()}function ve(){x.innerHTML=``;let t=F({...i,mapId:e.map().mapId}),n=t.groups.length?ee(t):0,r=f!==null&&f.mapId===t.mapId&&f.groupsHash!==n;if(x.style.display=r?``:`none`,r&&f){let n=f,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(E({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=c.client;t?.isConnected&&he.pull(t).then(async t=>{f=t,I({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await U(),ve()}).catch(e=>h(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),E({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),x.append(i,o)}e.onLayout()}return B(),{el:p,activate:()=>{l=!0,L(),_e()},deactivate:()=>{l=!1,s=null,u?.close(),u=null,B()},newGroup:()=>se(),dirty:()=>Z(n)!==a,dispose:()=>{u?.close(),u=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=V(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=c.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:t,map:n,topology:r}=e,i=P(`Export map`,{desktop:`details`}),a=Fe(n),o=null,s=`y`,c=()=>{let e=ze(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=k({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=k({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let m=(e,n,r)=>{try{U(r(),We(t,e),n)}catch(e){h(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(E({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>m(`csv`,`text/csv`,()=>Ve(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),E({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>m(`lxf`,`application/json`,()=>Ue(n,{name:t,topology:r,channels:o}))})),i.body.append(l,g),qe(a).then(e=>{e&&(o=e,c())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,n,r={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let a=document.createElement(`div`);a.className=`screen screen--detail`;let s=document.createElement(`canvas`);s.className=`detail-canvas`,s.width=640,s.height=420;let l=document.createElement(`div`);l.className=`detail-meta metric`;let d=document.createElement(`div`);d.className=`detail-viewtoggles`;let p=document.createElement(`div`);p.className=`detail-stage`,p.append(s,d,l);let m=document.createElement(`div`);m.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Re,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let ee=b();r.preview||y.append(ee.el),_.append(y);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,Re,{passive:!0});let D=r.preview?y:document.createElement(`div`);r.preview||(D.className=`detail-tools detail-actions`,D.setAttribute(`role`,`group`),D.setAttribute(`aria-label`,`Map actions`),w.append(D));let O={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},k=null,A=null,M=document.createElement(`div`);M.className=`detail-panelregion`,M.append(O.xform.el,O.topo.el,O.groups.el,O.mesh.el),r.preview||m.append(M),m.append(_),r.preview||m.append(w);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(m),a.append(p,N);let P=!1,F=!1,I=null,ne,L=null,R=null,z=null,B=!1,V=.5,H={...Ye},U=null,_e=null,be=``,W=null,xe=null,G=null,K=!1,Se={coincident:!1,edges:!1,chords:!1},q=null,J=0,Ce=()=>{let e=q?.stages??[];I?.setStage(J>0?e[J-1]??null:null)},we=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Te=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(f(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},Y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(f(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ee=(e,t,n)=>{let r=O[e],i=Y(t,n,t=>{let n=k===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},De=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),h(t)},{capture:!0}),e),Oe=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(f(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},ke=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},X=()=>{if(!_e)return;let e=ke(R);_e.disabled=e===`none`||e===be},Ae=()=>{W&&(W.disabled=!P)};async function je(){if(r.preview)return Me();let t=await j.get(n);if(F)return;if(!t){N.hidden=!0,a.replaceChildren(te(`Map not found.`));return}L=t,i.textContent=L.name||`Map`,i.title=i.textContent,c.setSelectedMap(n);let o=L.map;I=new T(s,o),I.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,I.setTrajectory(o.trajectory??null),I.setMesh(L.mesh??null),I.start(),l.textContent=`${o.ledCount} LEDs · rms ${(L.rmsReprojPx||0).toFixed(1)} px · ${new Date(L.updatedAt).toLocaleDateString()}`,d.append(Te(`grid`,`Grid`,I.showGrid,e=>Pe(`showGrid`,e)),Te(`triad`,`World triad`,I.showTriad,e=>Pe(`showTriad`,e)),Te(`camera-path`,`Camera path`,!1,e=>{I&&(I.showTrajectory=e)})),O.mesh.content.append(ye(n,L.mesh??null,e=>I?.setMesh(e))),U=Ne({mapId:n,map:()=>L.map,topology:()=>R??L?.topology??null,view:()=>I,screenEl:a,stage:p,initial:L.groups??null,onLayout:()=>Ie()}),O.groups.content.append(U.el),y.append(Ee(`xform`,`move`,`Transform`),Ee(`topo`,`tree`,`Topology`),Ee(`groups`,`groups`,`Groups`),Ee(`mesh`,`cube`,`Digital twin`)),D.append(Y(`download`,`Export`,()=>{L&&Fe(L,R??L.topology??null)}),Y(`map-to-device`,`Push`,()=>void ct()));let f=L.map.leds.length===0;D.append(De(Y(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),f?`This map has no solved LEDs to register a new scan to.`:null)),se()&&D.append(De(Y(`alert`,`Bundle`,()=>void st()),L.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Z(D,L.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(S(n))),L.topology&&L.topology.segments.length>0&&(R=u(L.topology),I.setTopology(R)),be=ke(L.topology??null),it(),r.topologyOpen?ze(`topo`):r.groupsOpen&&ze(`groups`)}function Me(){if(L=ae(),L===null){N.hidden=!0,a.replaceChildren(te(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=L.map;I=new T(s,t),I.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,I.setTrajectory(t.trajectory??null),I.start();let n=re.lastPulled()?.info;l.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),d.append(Te(`grid`,`Grid`,I.showGrid,e=>Pe(`showGrid`,e)),Te(`triad`,`World triad`,I.showTriad,e=>Pe(`showTriad`,e))),L.topology&&L.topology.segments.length>0&&(R=u(L.topology),I.setTopology(R));let r=document.createElement(`p`);r.className=`detail-preview-note`,r.textContent=`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let i=E({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{i.disabled=!0;let t=c.client;if(!t?.isConnected){h(`No device connected`,{error:!0}),i.disabled=!1;return}re.save(t).then(t=>{h(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{i.disabled=!1,h(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});y.append(Y(`download`,`Export`,()=>{L&&Fe(L,R??null)})),Z(y,`Calibrate`,()=>void ie(t=>e.navigate(t))),N.prepend(te(r,i))}function Z(e,n,r){if(F)return;let i=Y(`camera`,n,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,o,s=0;function l(){let n=c.client,r=n?.isConnected&&g(n.welcome)?n:null,l=r?.welcome?.sessionId;if(r===a&&l===o)return;a=r,o=l;let u=++s,d=t=>{t!==void 0&&(i.disabled=t!==`ready`,t===`none`?i.remove():i.parentNode||e.append(i))};if(i.disabled=!0,!r){i.remove();return}let f=t(r);f===void 0&&i.remove(),d(f),C(r).then(e=>{u===s&&d(e)})}let u=c.subscribe(l);ne=()=>{s++,u()},l()}function Pe(e,t){I&&(I[e]=t)}let Fe=async(e,t)=>{let r=(await j.get(n).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:t,groups:r})};function Ie(){let e=k?O[k].content.offsetHeight:0;M.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){ee.position(k?O[k].tool:null)}function Re(){for(let[e,t]of[[_,y],[w,D]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=k?O[k]:null,n=e?O[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(O)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),a.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?U?.activate():U?.deactivate(),Ie(),Le(),e===`topo`&&R===null&&at()}let Be=!1;function Q(){P=!0,X(),Ae()}function Ve(e){if(L===null)return;let t=me(L.map,R??void 0,e);L.map=t.map,t.topology&&(R=t.topology),I?.update(L.map),R&&I?.setTopology(R),Q()}function He(e){if(L===null)return;let t=Ue(),n=L.map,r=R??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=me(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(L.map=n,r&&(R=r),I?.update(L.map),R&&I?.setTopology(R),Q())}function Ue(){let e=L?ue(L.map):null;return e?e.centroid:[0,0,0]}function We(){if(L===null)return;let e=pe(L.map,R??void 0);L.map=e.map,e.topology&&(R=e.topology),I?.update(L.map),R&&I?.setTopology(R),Q(),h(`Centered on origin`)}function Ge(){if(L===null)return;let e=de(L.map,R??void 0);L.map=e.map,e.topology&&(R=e.topology),I?.update(L.map),R&&I?.setTopology(R),Q(),h(`Scaled to unit box`)}async function Ke(){let e=await j.get(n);e&&(L=e,R=e.topology&&e.topology.segments.length>0?e.topology:null,I?.update(L.map),I?.setTopology(R),P=!1,X(),Ae(),h(`Reverted edits`))}async function qe(){L===null||!P||(await j.setMap(n,L.map,R??void 0),P=!1,Ae(),be=ke(R),X(),h(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=E({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));W=Y(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Y(`center`,`Center`,We),Y(`autoscale`,`Autoscale`,Ge),Y(`reset`,`Reset`,()=>void Ke()),W),O.xform.content.append(t,n,r,i),Ae()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!K){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(q===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=q;$.textContent=ve(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ge(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=O.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=v({label:`Cleanup`,min:0,max:1,step:.02,value:V,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{V=e,at()}});e.append(n.el),xe=n.el,G=n.input;let r=Oe(`Fine-tune`,B),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=B?``:`none`;let a=()=>{xe?.classList.toggle(`k-slider--disabled`,B),G&&(G.disabled=B)};a(),r.addEventListener(`click`,()=>{B=!B,i.style.display=B?``:`none`,r.classList.toggle(`topo-disclosure--open`,B),r.setAttribute(`aria-expanded`,String(B)),a()});let o=(e,t,n,r,a)=>{i.append(v({label:t,min:n,max:r,step:a,value:H[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{H[e]=t,at(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,et);let s=Oe(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>we(e,!1,e=>{Se[t]=e,I?.setDebugOverlay(q,Se)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:q?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=v({label:`Stage`,min:0,max:f.length,step:1,value:J,format:p,onInput:e=>{J=e,Ce()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!K),m.el.classList.toggle(`topo-debug-layers--off`,!K)};h();let g=we(`Diagnostics`,K,e=>{K=e,h(),e?at():(q=null,J=0,m.input.value=`0`,m.setValueText(p(0)),I?.setStage(null),I?.setDebugOverlay(null,Se),rt())});l.append(g,u,m.el,$,tt,nt),e.append(s,l),rt(),_e=E({label:`Save`,icon:`save`,onClick:()=>void ot()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(_e),e.append(_),X()}async function at(e=!1){if(L===null||I===null)return;let t=L.map,n=e||B?{...H}:Xe(V,H);K&&(n.debug=!0),z?.abort();let r=new AbortController;z=r;let i=window.setTimeout(()=>{z===r&&(et.style.display=``)},300);try{let e=await o(t,n,{signal:r.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,R=u(e),I.setTopology(R),q=K?e.debug??null:null,I.setDebugOverlay(q,Se),Ce(),rt(),X();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||h(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{z===r&&(z=null,clearTimeout(i),et.style.display=`none`)}}async function ot(){if(R===null||R.segments.length===0){h(`No topology to save`,{error:!0});return}await j.setTopology(n,R),L&&(L.topology=R),be=ke(R),X(),h(`Topology saved`)}async function st(){if(!L)return;let e=await j.getObservations(n);if(!e){h(`This map kept no capture data`,{error:!0});return}let t=ce({name:L.name,map:L.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:x.version??null,gitCommit:x.gitCommit,gitDirty:x.gitDirty},solver:{version:null,wasmSha256:null},device:oe()}),r=await le.save(t);h(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function ct(){let e=c.client;if(e===null||!e.isConnected){h(`No device connected`,{error:!0}),he();return}if(L!==null)try{await e.submitMap(L.map),R&&R.segments.length>0&&await e.submitTopology(R);let t=(await j.get(n))?.groups??null,r=fe();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:L.map.mapId},L.map.ledCount),h(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):h(`Sent to device`)}catch(e){h(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:a,title:i,details:N,onMount:()=>{A=new ResizeObserver(()=>{Re(),k&&(Ie(),Le())}),A.observe(_),A.observe(y),r.preview||(A.observe(w),A.observe(D)),je()},onUnmount:()=>{F=!0,A?.disconnect(),ne?.(),z?.abort(),U?.dispose(),I?.stop(),I=null}}}export{Qe as MapDetailScreen};