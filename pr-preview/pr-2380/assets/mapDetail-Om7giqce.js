import{$c as e,Ad as t,An as n,Cn as r,Di as i,Dn as a,En as o,Ft as s,Gc as c,Gn as l,Ii as u,It as d,K as f,Kc as p,Mi as m,Mn as h,Ni as g,Nn as _,Oi as v,On as y,Pi as b,Pn as x,Sn as S,Ti as C,Tn as w,Zc as T,al as E,cl as D,cr as O,fl as k,jn as A,ki as ee,kn as j,nl as M,q as N,qc as P,wn as F,wr as I,xn as L,yn as R,yo as z}from"./app-startup-DxRLXvzr.js";import{a as B,c as V,i as H,l as U,n as W,o as G,r as te,s as ne,t as K}from"./ledGroups-DAPETH7V.js";import{o as re,r as ie,s as ae}from"./deviceMapCard-CTVnQgqS.js";import{a as oe,m as se,p as ce,t as le}from"./debugMode-DTXPg0p4.js";import{t as ue}from"./saveFile-CHdo0iew.js";import{a as de,i as fe,n as pe,o as me,s as he}from"./groupDevice-C9HpyKIR.js";import{r as ge}from"./deviceSheet-C6KV5QGW.js";function _e(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${_e(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),i.append(a,o,s,l,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,l.append(t,a),a.append(c({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),c({label:`Save mesh`,onClick:()=>{R.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>D(String(e),{error:!0}))}}),c({label:`Remove mesh`,variant:`danger`,onClick:()=>{R.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>D(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){D(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=O(new Uint8Array(t),e.name),f(),d()}).catch(e=>D(String(e),{error:!0})).finally(()=>{s.value=``})}}),f(),i}var xe=!1;function q(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ce=Array.from({length:12},(e,t)=>K(t));function Y(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(y(n,r))return`A group can't go inside itself.`;if(h(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=h(e.groups,r,n);return we({...e,groups:i},t,n)}return S(e.groups).includes(n)?`There's already a group called '${n}'.`:we({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function we(e,t,n){let r=U(e,Math.max(1,t)).filter(e=>(e.path===void 0||y(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(t){q();let n=!1,r=e(t.title,{onClose:()=>{n||t.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,t.step){let e=document.createElement(`p`);e.className=`gsheet-step`,e.textContent=t.step,i.append(e)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=t.initialName??``;let l=document.createElement(`div`);l.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),a.append(o,s,l,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let f=document.createElement(`span`);f.textContent=`Inside`;let p=document.createElement(`select`),m=document.createElement(`option`);m.value=``,m.textContent=`Top level`,p.append(m);for(let e of S(t.doc.groups)){if(t.moving!==void 0&&y(e,t.moving)||e.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=e,n.textContent=e,p.append(n)}p.value=t.initialParent??``,d.append(f,p),i.append(a,d);let h=t.initialColor??Ce[0],g=null;t.showColor!==!1&&(g=Ee(h,e=>h=e).el,i.append(g));let _=c({label:t.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),t.onBack&&v.append(c({label:t.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,r.close(),t.onBack?.()}})),i.append(v),r.body.append(i);let b=()=>{let e=V(s.value);return p.value?e?`${p.value}.${e}`:`${p.value}.`:e},x=()=>{let e=b(),n=s.value.trim()!==``;l.textContent=n?`Saved as ${e}`:``;let r=n?Y(t.doc,t.ledCount,e,t.moving):null;u.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return s.addEventListener(`input`,x),p.addEventListener(`change`,x),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let e=b();Y(t.doc,t.ledCount,e,t.moving)===null&&(n=!0,r.close(),t.onConfirm(e,h))}),x(),N()||requestAnimationFrame(()=>s.focus()),{close:r.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ce){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),p=f({value:u(a),title:`Group colour`,display:l,onInput:e=>{a=d(e),s(),t(a)}}),m=document.createElement(`span`);return m.textContent=`Custom…`,c.append(p.el,m),s(),n.append(r,i,c),{el:n}}function De(t,n,r){q();let i=e(t),a=document.createElement(`div`);a.className=`gsheet`;let o=n;a.append(Ee(n,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(c({label:`Use this colour`,block:!0,onClick:()=>{i.close(),r(o)}})),a.append(s),i.body.append(a)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(t,n,r,i,a=X(t,n,r)){q();let o=e(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let l=document.createElement(`p`);l.className=`gsheet-msg`,l.style.margin=`0`,l.textContent=a;let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(c({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(l,u,d),o.body.append(s)}function ke(t,n,r){q();let i=e(n?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,t-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let l=(e,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=e;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,t-1)),a.value=String(n),r.append(i,a),s.append(r),a},u=l(`From LED`,0),d=l(`To LED`,Math.max(0,t-1)),f=document.createElement(`div`);f.className=`gsheet-btns`,f.append(c({label:n?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),r(Number(u.value),Number(d.value))}})),a.append(o,s,f),i.body.append(a)}function Ae(t,n,r){q();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(k(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(N()){let r=e(t),a=document.createElement(`div`);a.className=`gsheet gmenu-list`,a.style.gap=`var(--sp-2)`;for(let e of n){let t=i(e,r.close);t.style.minHeight=`48px`,a.append(t)}r.body.append(a);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,t);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of n)a.append(i(e,s));document.body.append(a);let c=r.getBoundingClientRect(),l=a.offsetWidth,u=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,a.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(t){q();let n=e(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${t.next.groups.length} group${t.next.groups.length===1?``:`s`} to ${t.deviceName}.`;let a=o(t.before??[],t.next.groups),s=document.createElement(`ul`);s.className=`gsheet-diff`;let l=je(a),u=[`add`,`rem`,`chg`],d=[a.added.length,a.removed.length,a.changed.length],f=0;if(d.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=u[t],n.textContent=l[f++],s.append(n)}),t.before===null&&t.deviceHasGroups){s.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,s.append(e)}else if(l.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,s.append(e)}let p=document.createElement(`p`);p.className=`gsheet-note`,p.textContent=`A running effect that uses groups switches to the new ones between frames.`;let m=document.createElement(`pre`);m.className=`gsheet-report`,m.style.display=`none`;let h=c({label:`Send`,icon:`map-to-device`,block:!0}),g=c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});h.addEventListener(`click`,()=>{h.disabled=!0,h.querySelector(`span`).textContent=`Sending…`,t.send().then(e=>{m.style.display=``,m.textContent=e.join(`
`)||`Sent.`,h.style.display=`none`,g.querySelector(`span`).textContent=`Done`}).catch(e=>{m.style.display=``,m.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,h.disabled=!1,h.querySelector(`span`).textContent=`Try again`})});let _=document.createElement(`div`);_.className=`gsheet-btns`,_.append(h,g),r.append(i,s,p,m,_),n.body.append(r)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){q();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),i=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(k(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(k(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let S=new Map;for(let e of Ne){let t=y(e.label,e.icon,()=>L(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),S.set(e.id,t),b.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,z()}),n},E=T(`Add`,!1),O=T(`Remove`,!0);w.append(E,O);let ee=y(`Invert`,`invert`,()=>{n=a(n,t),z()});ee.title=`Invert (I)`;let j=y(`Clear`,`eraser`,()=>{n=new Set,z()}),M=document.createElement(`button`);M.type=`button`,M.className=`k-btn gsel-next`,M.textContent=e.nextLabel,M.title=`${e.nextLabel} (Enter)`,M.addEventListener(`click`,()=>{if(M.disabled)return;let t=[...n].sort((e,t)=>e-t);H(),e.onNext(t)}),C.append(w,ee,j,M);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(k(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{c=!c,z()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),v.append(b,C,N),u.append(d,v);function L(t){if(t===`segment`&&l.length===0){D(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,s,(t,i)=>{n=r(n,A(t,i,e.map.ledCount),s?`remove`:`add`),z()});return}o=t,z()}let R=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;n=r(n,x(l,t),s?`remove`:`add`)}else n=t===`toggle`?r(n,e,`toggle`):r(n,e,s||t===`remove`?`remove`:`add`);z()};function z(){for(let[e,t]of S){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!s)),O.setAttribute(`aria-checked`,String(s)),P.setAttribute(`aria-pressed`,String(c)),P.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,R),e.view.selectionNearestSide=c,e.view.setSelectedLeds(n),e.view.setLockedLeds(i.size?i:null);let r=n.size,a=_(n);g.textContent=`${r} LED${r===1?``:`s`}`+(a>1?` · ${a} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),M.disabled=(e.requireSome??!0)&&r===0}let B=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),U();else if(n===`enter`)e.preventDefault(),M.click();else if(n===`i`)ee.click();else{let e=Ne.find(e=>e.key===n);e&&L(e.id)}},V=!0;function H(){V&&(V=!1,document.removeEventListener(`keydown`,B),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function U(){H(),e.onCancel()}return f.addEventListener(`click`,U),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,B),z(),{close:H,ids:()=>[...n].sort((e,t)=>e-t),el:u}}function Fe(e,t,n=S(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return K(i<0?0:i)}function Ie(e,t,n,r){let i=S(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=te(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(B(e).groups);function Le(e){q();let t=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=r,a=Z(r),o=ne(r,t()),s=null,l=!1,d=null,f=null,p=document.createElement(`div`);p.className=`grp-panel`;let g=document.createElement(`div`);g.className=`grp-head`;let v=document.createElement(`div`),y=document.createElement(`div`);y.className=`grp-head-title`,y.textContent=`Groups`;let b=document.createElement(`div`);b.className=`grp-head-meta`,v.append(y,b);let x=T(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=U();if(r.groups.length===0)return;let t=S(r.groups).length;Oe(``,0,e,()=>P({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],x)});g.append(v,x);let C=document.createElement(`div`);C.className=`grp-banner`,C.style.display=`none`;let E=document.createElement(`ul`);E.className=`grp-tree`,E.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let k=document.createElement(`div`);k.className=`grp-footer`;let A=c({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ae()}),ee=c({label:`Save`,icon:`save`,onClick:()=>void fe()});k.append(A,ee);let M=c({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});M.classList.add(`grp-send`),M.style.display=`none`;let N=document.createElement(`p`);N.className=`gsheet-note`,N.style.display=`none`,p.append(g,C,E,O,k,M,N);function P(e,n=!0){r=e,o=ne(r,t()),(!n||s!==null&&!o.byPath.has(s))&&(s=null),V()}function L(){let t=e.view();if(t){if(!l){t.setGroupColors(null);return}t.setGroupColors(Ie(r,o,e.map(),s))}}function V(){let n=S(r.groups);b.textContent=r.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${U()} of ${t()} LEDs grouped`,E.innerHTML=``;for(let e of n)E.append(te(e,n));if(E.style.display=n.length?``:`none`,O.style.display=n.length?`none`:``,!n.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}ee.disabled=Z(r)===a,L(),e.onLayout()}function U(){let e=new Set;for(let t of o.byPath.values())for(let n of t.members)e.add(n);return e.size}function te(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(s===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(w(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=o.byPath.get(e),c=a?a.members.length:0,l=i?G(i.ranges):[],u=a?a.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let f=document.createElement(`span`);f.className=`grp-swatch-dot`,f.style.background=J(Fe(r,e,t)),d.append(f),d.addEventListener(`click`,()=>le(e));let p=document.createElement(`button`);p.type=`button`,p.className=`grp-main`,p.setAttribute(`aria-pressed`,String(s===e));let m=document.createElement(`span`);m.className=`grp-name`+(i?``:` grp-name--implicit`),m.textContent=j(e);let h=document.createElement(`span`);h.className=`grp-count`;let g=_(l);h.textContent=`${c} LED${c===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(g>1?` · ${g} runs`:``),p.append(m,h),p.addEventListener(`click`,()=>{s=s===e?null:e,V()});let v=T(`more`,{title:`Options for ${e}`,className:`grp-more`});return v.addEventListener(`click`,()=>Ae(e,re(e),v)),n.append(d,p,v),n}function re(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>se(e)},{label:`Rename`,icon:`tag`,onClick:()=>ce(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ae(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ce(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>le(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>ue(e)}]}function ie(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function ae(e=``){de({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>oe(t,e)})}function oe(e,n){let i=S(r.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:t(),initialParent:n,initialColor:K(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>de({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>oe(e,n)}),onConfirm:(t,n)=>{let i=H({...r,groups:[...r.groups,{path:t,ranges:W(e),color:n}]});s=t,P(i),D(`Group '${t}' created: ${e.length} LEDs`)}})}function se(e){let t=r.groups.find(t=>t.path===e),n=t?G(t.ranges):[],i=new Set(n),a=o.byPath.get(e)?.members??new Uint32Array;de({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{P({...r,groups:ie(e,{ranges:W(t)})}),s=e,V()}})}function ce(e,i){Te({title:i,doc:r,ledCount:t(),initialName:j(e),initialParent:n(e),moving:e,showColor:!1,confirmLabel:i===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=h(r.groups,e,t);n!==null&&(s!==null&&(s===e||s.startsWith(e+`.`))&&(s=t+s.slice(e.length)),P({...r,groups:n}))}})}function le(e){De(`Colour of ${e}`,Fe(r,e),t=>P({...r,groups:ie(e,{color:t})}))}function ue(e){let t=S(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,o.byPath.get(e)?.members.length??0,()=>{P({...r,groups:F(r.groups,e)},!1),D(`Deleted '${e}'`)})}function de(t){let n=e.view();if(!n)return;d?.close();let r=s;s=null,L(),d=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{d=null,t.onNext(e)},onCancel:()=>{d=null,s=r,V()}})}async function fe(){let t=B({...r,mapId:e.map().mapId});await R.setGroups(e.mapId,t.groups.length?t:null),i=t,a=Z(r),V(),D(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let me=pe();function he(){let n=I.client;if(!n?.isConnected){D(`No device connected`,{error:!0});return}if(u(e.map())){D(m,{error:!0});return}let i=B({...r,mapId:e.map().mapId});if(f&&f.mapId!==i.mapId){D(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:n.welcome?.deviceName||`the device`,before:f?.groups?.groups??(f&&f.groupsHash===0?[]:null),deviceHasGroups:(f?.groupsHash??0)!==0,next:i,send:async()=>{Z(r)!==a&&await fe();let e=await me.send(n,i,t());return f=await me.read(n).catch(()=>f),_e(),e}})}function ge(){let t=I.client;if(M.style.display=`none`,N.style.display=`none`,!t?.isConnected){f=null,_e();return}if(!me.supported(t)){N.style.display=``,N.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}M.style.display=``,me.read(t).then(e=>{f=e,_e()}).catch(()=>{f=null,_e()}),e.onLayout()}function _e(){C.innerHTML=``;let t=B({...i,mapId:e.map().mapId}),n=t.groups.length?z(t):0,r=f!==null&&f.mapId===t.mapId&&f.groupsHash!==n;if(C.style.display=r?``:`none`,r&&f){let n=f,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(c({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=I.client;t?.isConnected&&me.pull(t).then(async t=>{f=t,P({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await fe(),_e()}).catch(e=>D(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),c({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),C.append(i,o)}e.onLayout()}return V(),{el:p,activate:()=>{l=!0,L(),ge()},deactivate:()=>{l=!1,s=null,d?.close(),d=null,V()},newGroup:()=>ae(),dirty:()=>Z(r)!==a,dispose:()=>{d?.close(),d=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=ne(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=I.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(t){Xe();let{name:n,map:r,topology:i}=t,a=e(`Export map`,{desktop:`details`}),o=ze(r),s=null,l=`y`,u=()=>{let e=Ue(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=P({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=P({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{l=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let g=(e,t,r)=>{try{ue(r(),Je(n,e),t)}catch(e){D(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(c({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>Ge(r,{topology:i,channels:s,up:l,groups:t.groups??null}))}),c({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>qe(r,{name:n,topology:i,channels:s}))})),a.body.append(d,_),Ze(o).then(e=>{e&&(s=e,u())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(e,n,r={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let o=document.createElement(`div`);o.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let f=document.createElement(`div`);f.className=`detail-meta metric`;let m=document.createElement(`div`);m.className=`detail-viewtoggles`;let h=document.createElement(`div`);h.className=`detail-stage`,h.append(l,m,f);let _=document.createElement(`div`);_.className=`detail-dock`;let y=document.createElement(`div`);y.className=`detail-toolrow`,y.addEventListener(`scroll`,Ve,{passive:!0});let x=document.createElement(`div`);x.className=`detail-tools`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let S=E();r.preview||x.append(S.el),y.append(x);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,Ve,{passive:!0});let T=r.preview?x:document.createElement(`div`);r.preview||(T.className=`detail-tools detail-actions`,T.setAttribute(`role`,`group`),T.setAttribute(`aria-label`,`Map actions`),w.append(T));let O={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},A=null,j=null,N=document.createElement(`div`);N.className=`detail-panelregion`,N.append(O.xform.el,O.topo.el,O.groups.el,O.mesh.el),r.preview||_.append(N),_.append(y),r.preview||_.append(w);let P=document.createElement(`div`);P.className=`detail-controls`,P.append(_),o.append(h,P);let F=!1,z=!1,B=null,V,H=null,U=null,W=null,G=!1,te=.5,ne={...$e},K=null,ue=null,ve=``,xe=null,q=null,Se=null,J=!1,Ce={coincident:!1,edges:!1,chords:!1},Y=null,we=0,Te=()=>{let e=Y?.stages??[];B?.setStage(we>0?e[we-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(k(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(k(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=O[e],i=X(t,n,t=>{let n=A===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),D(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(k(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!ue)return;let e=je(U);ue.disabled=e===`none`||e===ve},Ne=()=>{xe&&(xe.disabled=!F)};async function Pe(){if(r.preview)return Fe();let t=await R.get(n);if(z)return;if(!t){P.hidden=!0,o.replaceChildren(p(`Map not found.`));return}H=t,a.textContent=H.name||`Map`,a.title=a.textContent,I.setSelectedMap(n);let i=H.map;B=new L(l,i),B.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,B.setTrajectory(i.trajectory??null),B.setMesh(H.mesh??null),B.start(),f.textContent=`${i.ledCount} LEDs · rms ${(H.rmsReprojPx||0).toFixed(1)} px · ${new Date(H.updatedAt).toLocaleDateString()}`+(u(i)?` · ${b}`:``),m.append(De(`grid`,`Grid`,B.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,B.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{B&&(B.showTrajectory=e)})),O.mesh.content.append(be(n,H.mesh??null,e=>B?.setMesh(e))),K=Le({mapId:n,map:()=>H.map,topology:()=>U??H?.topology??null,view:()=>B,screenEl:o,stage:h,initial:H.groups??null,onLayout:()=>ze()}),O.groups.content.append(K.el),x.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),T.append(X(`download`,`Export`,()=>{H&&Re(H,U??H.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let s=H.map.leds.length===0;T.append(ke(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),s?`This map has no solved LEDs to register a new scan to.`:null)),le()&&T.append(ke(X(`alert`,`Bundle`,()=>void ut()),H.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(T,H.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(C(n))),H.topology&&H.topology.segments.length>0&&(U=d(H.topology),B.setTopology(U)),ve=je(H.topology??null),st(),r.topologyOpen?He(`topo`):r.groupsOpen&&He(`groups`)}function Fe(){if(H=ae(),H===null){P.hidden=!0,o.replaceChildren(p(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=H.map;B=new L(l,t),B.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,B.setTrajectory(t.trajectory??null),B.start();let n=re.lastPulled()?.info;f.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),m.append(De(`grid`,`Grid`,B.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,B.showTriad,e=>Z(`showTriad`,e))),H.topology&&H.topology.segments.length>0&&(U=d(H.topology),B.setTopology(U));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=u(t);r.textContent=i?b:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=c({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let t=I.client;if(!t?.isConnected){D(`No device connected`,{error:!0}),a.disabled=!1;return}re.save(t).then(t=>{D(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{a.disabled=!1,D(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(x.append(X(`download`,`Export`,()=>{H&&Re(H,U??null)})),i){P.prepend(p(r));return}Ie(x,`Calibrate`,()=>void ie(t=>e.navigate(t))),P.prepend(p(r,a))}function Ie(e,t,n){if(z)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let a=null,o,s=0;function c(){let t=I.client,n=t?.isConnected&&v(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===a&&c===o)return;a=n,o=c;let l=++s,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=ee(n);d===void 0&&r.remove(),u(d),i(n).then(e=>{l===s&&u(e)})}let l=I.subscribe(c);V=()=>{s++,l()},c()}function Z(e,t){B&&(B[e]=t)}let Re=async(e,t)=>{let r=(await R.get(n).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:r})};function ze(){let e=A?O[A].content.offsetHeight:0;N.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){S.position(A?O[A].tool:null)}function Ve(){for(let[e,t]of[[y,x],[w,T]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=A?O[A]:null,n=e?O[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),A=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(O)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&j?.unobserve(t.content),n&&j?.observe(n.content),o.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?K?.activate():K?.deactivate(),ze(),Be(),e===`topo`&&U===null&&ct()}let Ue=!1;function We(){F=!0,Me(),Ne()}function Q(e){if(H===null)return;let t=he(H.map,U??void 0,e);H.map=t.map,t.topology&&(U=t.topology),B?.update(H.map),U&&B?.setTopology(U),We()}function Ge(e){if(H===null)return;let t=Ke(),n=H.map,r=U??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=he(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(H.map=n,r&&(U=r),B?.update(H.map),U&&B?.setTopology(U),We())}function Ke(){let e=H?de(H.map):null;return e?e.centroid:[0,0,0]}function qe(){if(H===null)return;let e=me(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),B?.update(H.map),U&&B?.setTopology(U),We(),D(`Centered on origin`)}function Je(){if(H===null)return;let e=fe(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),B?.update(H.map),U&&B?.setTopology(U),We(),D(`Scaled to unit box`)}async function Ye(){let e=await R.get(n);e&&(H=e,U=e.topology&&e.topology.segments.length>0?e.topology:null,B?.update(H.map),B?.setTopology(U),F=!1,Me(),Ne(),D(`Reverted edits`))}async function Xe(){H===null||!F||(await R.setMap(n,H.map,U??void 0),F=!1,Ne(),ve=je(U),Me(),D(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=c({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));xe=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),xe),O.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=Y;$.textContent=ye(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${_e(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=O.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=M({label:`Cleanup`,min:0,max:1,step:.02,value:te,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{te=e,ct()}});e.append(n.el),q=n.el,Se=n.input;let r=Ae(`Fine-tune`,G),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=G?``:`none`;let a=()=>{q?.classList.toggle(`k-slider--disabled`,G),Se&&(Se.disabled=G)};a(),r.addEventListener(`click`,()=>{G=!G,i.style.display=G?``:`none`,r.classList.toggle(`topo-disclosure--open`,G),r.setAttribute(`aria-expanded`,String(G)),a()});let o=(e,t,n,r,a)=>{i.append(M({label:t,min:n,max:r,step:a,value:ne[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{ne[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=Ae(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,s.classList.toggle(`topo-disclosure--open`,l),s.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ee(e,!1,e=>{Ce[t]=e,B?.setDebugOverlay(Y,Ce)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=M({label:`Stage`,min:0,max:p.length,step:1,value:we,format:m,onInput:e=>{we=e,Te()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Ee(`Diagnostics`,J,e=>{J=e,g(),e?ct():(Y=null,we=0,h.input.value=`0`,h.setValueText(m(0)),B?.setStage(null),B?.setDebugOverlay(null,Ce),ot())});u.append(_,d,h.el,$,it,at),e.append(s,u),ot(),ue=c({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(ue),e.append(v),Me()}async function ct(e=!1){if(H===null||B===null)return;let t=H.map,n=e||G?{...ne}:et(te,ne);J&&(n.debug=!0),W?.abort();let r=new AbortController;W=r;let i=window.setTimeout(()=>{W===r&&(rt.style.display=``)},300);try{let e=await s(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,U=d(e),B.setTopology(U),Y=J?e.debug??null:null,B.setDebugOverlay(Y,Ce),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||D(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{W===r&&(W=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(U===null||U.segments.length===0){D(`No topology to save`,{error:!0});return}await R.setTopology(n,U),H&&(H.topology=U),ve=je(U),Me(),D(`Topology saved`)}async function ut(){if(!H)return;let e=await R.getObservations(n);if(!e){D(`This map kept no capture data`,{error:!0});return}let r=ce({name:H.name,map:H.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:t.version??null,gitCommit:t.gitCommit,gitDirty:t.gitDirty},solver:{version:null,wasmSha256:null},device:se()}),i=await oe.save(r);D(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}async function dt(){let e=I.client;if(e===null||!e.isConnected){D(`No device connected`,{error:!0}),ge();return}if(H!==null){if(u(H.map)){D(g,{error:!0,ms:9e3});return}try{await e.submitMap(H.map),U&&U.segments.length>0&&await e.submitTopology(U);let t=(await R.get(n))?.groups??null,r=pe();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:H.map.mapId},H.map.ledCount),D(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):D(`Sent to device`)}catch(e){D(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:o,title:a,details:P,onMount:()=>{j=new ResizeObserver(()=>{Ve(),A&&(ze(),Be())}),j.observe(y),j.observe(x),r.preview||(j.observe(w),j.observe(T)),Pe()},onUnmount:()=>{z=!0,j?.disconnect(),V?.(),W?.abort(),K?.dispose(),B?.stop(),B=null}}}export{nt as MapDetailScreen};