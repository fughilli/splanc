import{An as e,Ar as t,Bi as n,Bt as r,Dn as i,En as a,Fi as o,Fn as s,Hi as c,Ii as l,In as u,Li as d,Ln as f,Mn as p,Ni as m,Nn as h,On as g,Oo as _,Pn as v,Rn as y,Sl as b,Tl as x,Vi as ee,Wi as te,X as S,Xn as C,Z as w,cl as T,gl as E,jn as D,kl as O,kn as k,ll as A,ml as j,pr as M,qd as N,ul as P,wn as F,yl as I,zn as L,zt as R}from"./app-startup-ChisRYGe.js";import{a as z,c as B,i as V,l as H,n as U,o as W,r as ne,s as G,t as K}from"./ledGroups-DAPETH7V.js";import{o as re,r as ie,s as ae}from"./deviceMapCard-CUoWG-gb.js";import{a as oe,m as se,p as ce,t as le}from"./debugMode-BJJz8suU.js";import{t as ue}from"./saveFile-CHdo0iew.js";import{a as de,i as fe,n as pe,o as me,s as he}from"./groupDevice-CbK6hGC2.js";import{r as ge}from"./deviceSheet-Co9vOG7a.js";function _e(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${_e(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(T({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),T({label:`Save mesh`,onClick:()=>{F.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>x(String(e),{error:!0}))}}),T({label:`Remove mesh`,variant:`danger`,onClick:()=>{F.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>x(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){x(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=M(new Uint8Array(t),e.name),d(),u()}).catch(e=>x(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var xe=!1;function q(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ce=Array.from({length:12},(e,t)=>K(t));function Y(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(h(n,r))return`A group can't go inside itself.`;if(f(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=f(e.groups,r,n);return we({...e,groups:i},t,n)}return i(e.groups).includes(n)?`There's already a group called '${n}'.`:we({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function we(e,t,n){let r=H(e,Math.max(1,t)).filter(e=>(e.path===void 0||h(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(e){q();let t=!1,n=E(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),a.append(o,s,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let d=document.createElement(`span`);d.textContent=`Inside`;let f=document.createElement(`select`),p=document.createElement(`option`);p.value=``,p.textContent=`Top level`,f.append(p);for(let t of i(e.doc.groups)){if(e.moving!==void 0&&h(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,f.append(n)}f.value=e.initialParent??``,u.append(d,f),r.append(a,u);let m=e.initialColor??Ce[0],g=null;e.showColor!==!1&&(g=Ee(m,e=>m=e).el,r.append(g));let _=T({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(T({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(v),n.body.append(r);let y=()=>{let e=B(s.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},b=()=>{let t=y(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?Y(e.doc,e.ledCount,t,e.moving):null;l.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return s.addEventListener(`input`,b),f.addEventListener(`change`,b),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=y();Y(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,m))}),b(),w()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ce){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=S({value:l(a),title:`Group colour`,display:C,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function De(e,t,n){q();let r=E(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ee(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(T({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(e,t,n,r,i=X(e,t,n)){q();let a=E(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(T({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),T({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function ke(e,t,n){q();let r=E(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(T({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ae(e,t,n){q();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(O(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(w()){let n=E(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(e){q();let t=E(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=D(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=je(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let d=document.createElement(`pre`);d.className=`gsheet-report`,d.style.display=`none`;let f=T({label:`Send`,icon:`map-to-device`,block:!0}),p=T({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});f.addEventListener(`click`,()=>{f.disabled=!0,f.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{d.style.display=``,d.textContent=e.join(`
`)||`Sent.`,f.style.display=`none`,p.querySelector(`span`).textContent=`Done`}).catch(e=>{d.style.display=``,d.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,f.disabled=!1,f.querySelector(`span`).textContent=`Try again`})});let m=document.createElement(`div`);m.className=`gsheet-btns`,m.append(f,p),n.append(r,a,u,d,m),t.body.append(n)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){q();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),i=`lasso`,a=!1,o=!0,s=e.topology?.associations??[],c=document.createElement(`div`);c.className=`gsel`;let l=document.createElement(`div`);l.className=`gsel-top`;let d=document.createElement(`button`);d.type=`button`,d.className=`k-btn k-btn--quiet gsel-cancel`,d.append(O(`close`));let f=document.createElement(`span`);f.textContent=`Cancel`,d.append(f);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),m.append(h,_),l.append(d,m);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let b=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(O(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},ee=document.createElement(`div`);ee.className=`gsel-row gsel-tools`;let te=new Map;for(let e of Ne){let t=b(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&s.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),te.set(e.id,t),ee.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let w=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{a=t,R()}),n},T=w(`Add`,!1),E=w(`Remove`,!0);C.append(T,E);let D=b(`Invert`,`invert`,()=>{n=p(n,t),R()});D.title=`Invert (I)`;let k=b(`Clear`,`eraser`,()=>{n=new Set,R()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...n].sort((e,t)=>e-t);V(),e.onNext(t)}),S.append(C,D,k,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(O(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{o=!o,R()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),v.append(ee,S,j),c.append(l,v);function F(t){if(t===`segment`&&s.length===0){x(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,a,(t,r)=>{n=g(n,u(t,r,e.map.ledCount),a?`remove`:`add`),R()});return}i=t,R()}let I=(e,t)=>{if(i===`segment`){let t=e[0];if(t===void 0)return;n=g(n,L(s,t),a?`remove`:`add`)}else n=t===`toggle`?g(n,e,`toggle`):g(n,e,a||t===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of te){let n=e===i;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}T.setAttribute(`aria-checked`,String(!a)),E.setAttribute(`aria-checked`,String(a)),M.setAttribute(`aria-pressed`,String(o)),M.setAttribute(`aria-checked`,String(o));let t=i===`lasso`||i===`box`?i:`tap`;e.view.setSelectionTool(t,I),e.view.selectionNearestSide=o,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let s=n.size,c=y(n);_.textContent=`${s} LED${s===1?``:`s`}`+(c>1?` · ${c} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&s===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),H();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)D.click();else{let e=Ne.find(e=>e.key===n);e&&F(e.id)}},B=!0;function V(){B&&(B=!1,document.removeEventListener(`keydown`,z),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),c.remove())}function H(){V(),e.onCancel()}return d.addEventListener(`click`,H),e.screenEl.classList.add(`detail--selecting`),e.stage.append(c),document.addEventListener(`keydown`,z),R(),{close:V,ids:()=>[...n].sort((e,t)=>e-t),el:c}}function Fe(e,t,n=i(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let a=n.indexOf(t);return K(a<0?0:a)}function Ie(e,t,n,r){let a=i(e.groups);if(r!==null){let i=t.byPath.get(r),o=new Set(i?Array.from(i.members):[]),s=J(Fe(e,r,a));return n.leds.map(e=>o.has(e.id)?s:null)}let o=new Map;return n.leds.map(n=>{let r=ne(t,n.id);if(r===null)return null;let i=o.get(r);return i===void 0&&(i=J(Fe(e,r,a)),o.set(r,i)),i})}var Z=e=>JSON.stringify(z(e).groups);function Le(r){q();let a=()=>r.map().ledCount,o=r.initial?{mapId:r.map().mapId,groups:r.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:r.map().mapId,groups:[]},c=o,l=Z(o),u=G(o,a()),d=null,p=!1,m=null,h=null,g=document.createElement(`div`);g.className=`grp-panel`;let b=document.createElement(`div`);b.className=`grp-head`;let ee=document.createElement(`div`),S=document.createElement(`div`);S.className=`grp-head-title`,S.textContent=`Groups`;let C=document.createElement(`div`);C.className=`grp-head-meta`,ee.append(S,C);let w=j(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=H();if(o.groups.length===0)return;let t=i(o.groups).length;Oe(``,0,e,()=>L({...o,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],w)});b.append(ee,w);let E=document.createElement(`div`);E.className=`grp-banner`,E.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let A=document.createElement(`div`);A.className=`grp-footer`;let M=T({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ae()}),N=T({label:`Save`,icon:`save`,onClick:()=>void fe()});A.append(M,N);let P=T({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});P.classList.add(`grp-send`),P.style.display=`none`;let I=document.createElement(`p`);I.className=`gsheet-note`,I.style.display=`none`,g.append(b,E,D,O,A,P,I);function L(e,t=!0){o=e,u=G(o,a()),(!t||d!==null&&!u.byPath.has(d))&&(d=null),B()}function R(){let e=r.view();if(e){if(!p){e.setGroupColors(null);return}e.setGroupColors(Ie(o,u,r.map(),d))}}function B(){let e=i(o.groups);C.textContent=o.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${H()} of ${a()} LEDs grouped`,D.innerHTML=``;for(let t of e)D.append(ne(t,e));if(D.style.display=e.length?``:`none`,O.style.display=e.length?`none`:``,!e.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}N.disabled=Z(o)===l,R(),r.onLayout()}function H(){let e=new Set;for(let t of u.byPath.values())for(let n of t.members)e.add(n);return e.size}function ne(t,n){let r=document.createElement(`li`);r.className=`grp-row`+(d===t?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(e(t))),r.dataset.path=t;let i=o.groups.find(e=>e.path===t),a=u.byPath.get(t),s=a?a.members.length:0,c=i?W(i.ranges):[],l=a?a.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${t}`,f.setAttribute(`aria-label`,`Colour of ${t}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=J(Fe(o,t,n)),f.append(p),f.addEventListener(`click`,()=>le(t));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(d===t));let h=document.createElement(`span`);h.className=`grp-name`+(i?``:` grp-name--implicit`),h.textContent=v(t);let g=document.createElement(`span`);g.className=`grp-count`;let _=y(c);g.textContent=`${s} LED${s===1?``:`s`}`+(l?` · ${l} subgroup${l===1?``:`s`}`:``)+(_>1?` · ${_} runs`:``),m.append(h,g),m.addEventListener(`click`,()=>{d=d===t?null:t,B()});let b=j(`more`,{title:`Options for ${t}`,className:`grp-more`});return b.addEventListener(`click`,()=>Ae(t,re(t),b)),r.append(f,m,b),r}function re(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>se(e)},{label:`Rename`,icon:`tag`,onClick:()=>ce(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ae(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ce(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>le(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>ue(e)}]}function ie(e,t){let n=o.groups.findIndex(t=>t.path===e);if(n>=0)return o.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;o.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=o.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function ae(e=``){de({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>oe(t,e)})}function oe(e,t){let n=i(o.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:o,ledCount:a(),initialParent:t,initialColor:K(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>de({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>oe(e,t)}),onConfirm:(t,n)=>{let r=V({...o,groups:[...o.groups,{path:t,ranges:U(e),color:n}]});d=t,L(r),x(`Group '${t}' created: ${e.length} LEDs`)}})}function se(e){let t=o.groups.find(t=>t.path===e),n=t?W(t.ranges):[],r=new Set(n),i=u.byPath.get(e)?.members??new Uint32Array;de({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{L({...o,groups:ie(e,{ranges:U(t)})}),d=e,B()}})}function ce(e,t){Te({title:t,doc:o,ledCount:a(),initialName:v(e),initialParent:s(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=f(o.groups,e,t);n!==null&&(d!==null&&(d===e||d.startsWith(e+`.`))&&(d=t+d.slice(e.length)),L({...o,groups:n}))}})}function le(e){De(`Colour of ${e}`,Fe(o,e),t=>L({...o,groups:ie(e,{color:t})}))}function ue(e){let t=i(o.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,u.byPath.get(e)?.members.length??0,()=>{L({...o,groups:k(o.groups,e)},!1),x(`Deleted '${e}'`)})}function de(e){let t=r.view();if(!t)return;m?.close();let n=d;d=null,R(),m=Pe({screenEl:r.screenEl,stage:r.stage,view:t,map:r.map(),topology:r.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{m=null,e.onNext(t)},onCancel:()=>{m=null,d=n,B()}})}async function fe(){let e=z({...o,mapId:r.map().mapId});await F.setGroups(r.mapId,e.groups.length?e:null),c=e,l=Z(o),B(),x(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let me=pe();function he(){let e=t.client;if(!e?.isConnected){x(`No device connected`,{error:!0});return}if(te(r.map())){x(n,{error:!0});return}let i=z({...o,mapId:r.map().mapId});if(h&&h.mapId!==i.mapId){x(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:e.welcome?.deviceName||`the device`,before:h?.groups?.groups??(h&&h.groupsHash===0?[]:null),deviceHasGroups:(h?.groupsHash??0)!==0,next:i,send:async()=>{Z(o)!==l&&await fe();let t=await me.send(e,i,a());return h=await me.read(e).catch(()=>h),_e(),t}})}function ge(){let e=t.client;if(P.style.display=`none`,I.style.display=`none`,!e?.isConnected){h=null,_e();return}if(!me.supported(e)){I.style.display=``,I.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,r.onLayout();return}P.style.display=``,me.read(e).then(e=>{h=e,_e()}).catch(()=>{h=null,_e()}),r.onLayout()}function _e(){E.innerHTML=``;let e=z({...c,mapId:r.map().mapId}),n=e.groups.length?_(e):0,i=h!==null&&h.mapId===e.mapId&&h.groupsHash!==n;if(E.style.display=i?``:`none`,i&&h){let n=h,i=n.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,i===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(T({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=t.client;e?.isConnected&&me.pull(e).then(async e=>{h=e,L({mapId:r.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await fe(),_e()}).catch(e=>x(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),T({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),E.append(a,s)}r.onLayout()}return B(),{el:g,activate:()=>{p=!0,R(),ge()},deactivate:()=>{p=!1,d=null,m?.close(),m=null,B()},newGroup:()=>ae(),dirty:()=>Z(o)!==l,dispose:()=>{m?.close(),m=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=G(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let n=t.client;if(!n?.isConnected)return null;try{return Be(e,(await Promise.race([n.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:r}=e,i=E(`Export map`,{desktop:`details`}),a=ze(n),o=null,s=`y`,c=()=>{let e=Ue(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=P({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=P({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let m=(e,n,r)=>{try{ue(r(),Je(t,e),n)}catch(e){x(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},h=document.createElement(`div`);h.className=`mapexport-actions`,h.append(T({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>m(`csv`,`text/csv`,()=>Ge(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),T({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>m(`lxf`,`application/json`,()=>qe(n,{name:t,topology:r,channels:o}))})),i.body.append(l,h),Ze(a).then(e=>{e&&(o=e,c())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(e,n,i={}){let s=document.createElement(`span`);s.className=`detail-title`,s.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let u=document.createElement(`div`);u.className=`screen screen--detail`;let f=document.createElement(`canvas`);f.className=`detail-canvas`,f.width=640,f.height=420;let p=document.createElement(`div`);p.className=`detail-meta metric`;let h=document.createElement(`div`);h.className=`detail-viewtoggles`;let g=document.createElement(`div`);g.className=`detail-stage`,g.append(f,h,p);let _=document.createElement(`div`);_.className=`detail-dock`;let v=document.createElement(`div`);v.className=`detail-toolrow`,v.addEventListener(`scroll`,Ve,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let S=b();i.preview||y.append(S.el),v.append(y);let C=document.createElement(`div`);C.className=`detail-toolrow detail-actionrow`,C.addEventListener(`scroll`,Ve,{passive:!0});let w=i.preview?y:document.createElement(`div`);i.preview||(w.className=`detail-tools detail-actions`,w.setAttribute(`role`,`group`),w.setAttribute(`aria-label`,`Map actions`),C.append(w));let E={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},D=null,k=null,j=document.createElement(`div`);j.className=`detail-panelregion`,j.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),i.preview||_.append(j),_.append(v),i.preview||_.append(C);let M=document.createElement(`div`);M.className=`detail-controls`,M.append(_),u.append(g,M);let P=!1,L=!1,z=null,B,V=null,H=null,U=null,W=!1,ne=.5,G={...$e},K=null,ue=null,ve=``,xe=null,q=null,Se=null,J=!1,Ce={coincident:!1,edges:!1,chords:!1},Y=null,we=0,Te=()=>{let e=Y?.stages??[];z?.setStage(we>0?e[we-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(O(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(O(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=E[e],i=X(t,n,t=>{let n=D===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),x(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(O(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!ue)return;let e=je(H);ue.disabled=e===`none`||e===ve},Ne=()=>{xe&&(xe.disabled=!P)};async function Pe(){if(i.preview)return Fe();let o=await F.get(n);if(L)return;if(!o){M.hidden=!0,u.replaceChildren(A(`Map not found.`));return}V=o,s.textContent=V.name||`Map`,s.title=s.textContent,t.setSelectedMap(n);let l=V.map;z=new a(f,l),z.hintRightInset=()=>h.offsetWidth?h.offsetWidth+8:0,z.setTrajectory(l.trajectory??null),z.setMesh(V.mesh??null),z.start(),p.textContent=`${l.ledCount} LEDs · rms ${(V.rmsReprojPx||0).toFixed(1)} px · ${new Date(V.updatedAt).toLocaleDateString()}`+(te(l)?` · ${c}`:``),h.append(De(`grid`,`Grid`,z.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,z.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{z&&(z.showTrajectory=e)})),E.mesh.content.append(be(n,V.mesh??null,e=>z?.setMesh(e))),K=Le({mapId:n,map:()=>V.map,topology:()=>H??V?.topology??null,view:()=>z,screenEl:u,stage:g,initial:V.groups??null,onLayout:()=>ze()}),E.groups.content.append(K.el),y.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),w.append(X(`download`,`Export`,()=>{V&&Re(V,H??V.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let d=V.map.leds.length===0;w.append(ke(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),d?`This map has no solved LEDs to register a new scan to.`:null)),le()&&w.append(ke(X(`alert`,`Bundle`,()=>void ut()),V.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(w,V.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(m(n))),V.topology&&V.topology.segments.length>0&&(H=r(V.topology),z.setTopology(H)),ve=je(V.topology??null),st(),i.topologyOpen?He(`topo`):i.groupsOpen&&He(`groups`)}function Fe(){if(V=ae(),V===null){M.hidden=!0,u.replaceChildren(A(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=V.map;z=new a(f,n),z.hintRightInset=()=>h.offsetWidth?h.offsetWidth+8:0,z.setTrajectory(n.trajectory??null),z.start();let i=re.lastPulled()?.info;p.textContent=`${n.ledCount} LEDs`+(i?.mapped===void 0?``:` · ${i.mapped} mapped · ${i.interpolated??0} interpolated`),h.append(De(`grid`,`Grid`,z.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,z.showTriad,e=>Z(`showTriad`,e))),V.topology&&V.topology.segments.length>0&&(H=r(V.topology),z.setTopology(H));let o=document.createElement(`p`);o.className=`detail-preview-note`;let s=te(n);o.textContent=s?c:`Preview of the map on ${i?.deviceName??`the device`}. It hasn't been saved to your library.`;let l=T({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{l.disabled=!0;let n=t.client;if(!n?.isConnected){x(`No device connected`,{error:!0}),l.disabled=!1;return}re.save(n).then(t=>{x(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{l.disabled=!1,x(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(y.append(X(`download`,`Export`,()=>{V&&Re(V,H??null)})),s){M.prepend(A(o));return}Ie(y,`Calibrate`,()=>void ie(t=>e.navigate(t))),M.prepend(A(o,l))}function Ie(e,n,r){if(L)return;let i=X(`camera`,n,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,s,c=0;function u(){let n=t.client,r=n?.isConnected&&l(n.welcome)?n:null,u=r?.welcome?.sessionId;if(r===a&&u===s)return;a=r,s=u;let f=++c,p=t=>{t!==void 0&&(i.disabled=t!==`ready`,t===`none`?i.remove():i.parentNode||e.append(i))};if(i.disabled=!0,!r){i.remove();return}let m=d(r);m===void 0&&i.remove(),p(m),o(r).then(e=>{f===c&&p(e)})}let f=t.subscribe(u);B=()=>{c++,f()},u()}function Z(e,t){z&&(z[e]=t)}let Re=async(e,t)=>{let r=(await F.get(n).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:r})};function ze(){let e=D?E[D].content.offsetHeight:0;j.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){S.position(D?E[D].tool:null)}function Ve(){for(let[e,t]of[[v,y],[C,w]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=D?E[D]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),D=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),u.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?K?.activate():K?.deactivate(),ze(),Be(),e===`topo`&&H===null&&ct()}let Ue=!1;function We(){P=!0,Me(),Ne()}function Q(e){if(V===null)return;let t=he(V.map,H??void 0,e);V.map=t.map,t.topology&&(H=t.topology),z?.update(V.map),H&&z?.setTopology(H),We()}function Ge(e){if(V===null)return;let t=Ke(),n=V.map,r=H??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=he(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(V.map=n,r&&(H=r),z?.update(V.map),H&&z?.setTopology(H),We())}function Ke(){let e=V?de(V.map):null;return e?e.centroid:[0,0,0]}function qe(){if(V===null)return;let e=me(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),z?.update(V.map),H&&z?.setTopology(H),We(),x(`Centered on origin`)}function Je(){if(V===null)return;let e=fe(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),z?.update(V.map),H&&z?.setTopology(H),We(),x(`Scaled to unit box`)}async function Ye(){let e=await F.get(n);e&&(V=e,H=e.topology&&e.topology.segments.length>0?e.topology:null,z?.update(V.map),z?.setTopology(H),P=!1,Me(),Ne(),x(`Reverted edits`))}async function Xe(){V===null||!P||(await F.setMap(n,V.map,H??void 0),P=!1,Ne(),ve=je(H),Me(),x(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=T({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));xe=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),xe),E.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=Y;$.textContent=ye(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${_e(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=E.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=I({label:`Cleanup`,min:0,max:1,step:.02,value:ne,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ne=e,ct()}});e.append(n.el),q=n.el,Se=n.input;let r=Ae(`Fine-tune`,W),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=W?``:`none`;let a=()=>{q?.classList.toggle(`k-slider--disabled`,W),Se&&(Se.disabled=W)};a(),r.addEventListener(`click`,()=>{W=!W,i.style.display=W?``:`none`,r.classList.toggle(`topo-disclosure--open`,W),r.setAttribute(`aria-expanded`,String(W)),a()});let o=(e,t,n,r,a)=>{i.append(I({label:t,min:n,max:r,step:a,value:G[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{G[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=Ae(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Ee(e,!1,e=>{Ce[t]=e,z?.setDebugOverlay(Y,Ce)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:Y?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=I({label:`Stage`,min:0,max:f.length,step:1,value:we,format:p,onInput:e=>{we=e,Te()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),m.el.classList.toggle(`topo-debug-layers--off`,!J)};h();let g=Ee(`Diagnostics`,J,e=>{J=e,h(),e?ct():(Y=null,we=0,m.input.value=`0`,m.setValueText(p(0)),z?.setStage(null),z?.setDebugOverlay(null,Ce),ot())});l.append(g,u,m.el,$,it,at),e.append(s,l),ot(),ue=T({label:`Save`,icon:`save`,onClick:()=>void lt()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(ue),e.append(_),Me()}async function ct(e=!1){if(V===null||z===null)return;let t=V.map,n=e||W?{...G}:et(ne,G);J&&(n.debug=!0),U?.abort();let i=new AbortController;U=i;let a=window.setTimeout(()=>{U===i&&(rt.style.display=``)},300);try{let e=await R(t,n,{signal:i.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(i.signal.aborted)return;e.mapId=t.mapId,H=r(e),z.setTopology(H),Y=J?e.debug??null:null,z.setDebugOverlay(Y,Ce),Te(),ot(),Me();let a=e.segments.reduce((e,t)=>e+t.polyline.length,0),o=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${a} verts · ${o.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||x(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{U===i&&(U=null,clearTimeout(a),rt.style.display=`none`)}}async function lt(){if(H===null||H.segments.length===0){x(`No topology to save`,{error:!0});return}await F.setTopology(n,H),V&&(V.topology=H),ve=je(H),Me(),x(`Topology saved`)}async function ut(){if(!V)return;let e=await F.getObservations(n);if(!e){x(`This map kept no capture data`,{error:!0});return}let t=ce({name:V.name,map:V.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:N.version??null,gitCommit:N.gitCommit,gitDirty:N.gitDirty},solver:{version:null,wasmSha256:null},device:se()}),r=await oe.save(t);x(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=t.client;if(e===null||!e.isConnected){x(`No device connected`,{error:!0}),ge();return}if(V!==null){if(te(V.map)){x(ee,{error:!0,ms:9e3});return}try{await e.submitMap(V.map),H&&H.segments.length>0&&await e.submitTopology(H);let t=(await F.get(n))?.groups??null,r=pe();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:V.map.mapId},V.map.ledCount),x(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):x(`Sent to device`)}catch(e){x(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:u,title:s,details:M,onMount:()=>{k=new ResizeObserver(()=>{Ve(),D&&(ze(),Be())}),k.observe(v),k.observe(y),i.preview||(k.observe(C),k.observe(w)),Pe()},onUnmount:()=>{L=!0,k?.disconnect(),B?.(),U?.abort(),K?.dispose(),z?.stop(),z=null}}}export{nt as MapDetailScreen};