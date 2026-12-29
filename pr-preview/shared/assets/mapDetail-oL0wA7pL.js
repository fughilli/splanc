import{Ai as e,An as t,Bc as n,Cn as r,Dn as i,En as a,Fc as o,Fi as s,Ft as c,Gc as l,Gn as u,Hc as d,Ic as f,Ii as p,It as m,Jc as h,K as g,Li as _,Mi as v,Mn as y,Nn as b,Oi as x,On as S,Pc as C,Pn as w,Sn as T,Tn as E,Zc as D,_d as O,co as k,cr as A,ji as j,jn as M,kn as N,q as P,tl as F,wn as ee,wr as I,xn as te,yn as L,zi as R}from"./app-startup-4OWtZMOi.js";import{a as z,c as B,i as V,l as H,n as U,o as W,r as ne,s as re,t as G}from"./ledGroups-DAPETH7V.js";import{o as ie,r as ae,s as oe}from"./deviceMapCard-C_wjCDYi.js";import{m as se,o as ce,p as le,r as ue}from"./captureBundleStore-oWf_sJlQ.js";import{a as de,i as fe,n as pe,o as me,s as K}from"./groupDevice-GPmTwlRU.js";import{t as he}from"./saveFile-CHdo0iew.js";import{r as ge}from"./deviceSheet-DM-3j7OR.js";function _e(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${_e(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(C({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),C({label:`Save mesh`,onClick:()=>{L.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>D(String(e),{error:!0}))}}),C({label:`Remove mesh`,variant:`danger`,onClick:()=>{L.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>D(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){D(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=A(new Uint8Array(t),e.name),d(),u()}).catch(e=>D(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var xe=!1;function q(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ce=Array.from({length:12},(e,t)=>G(t));function Y(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(S(n,r))return`A group can't go inside itself.`;if(y(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=y(e.groups,r,n);return we({...e,groups:i},t,n)}return T(e.groups).includes(n)?`There's already a group called '${n}'.`:we({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function we(e,t,n){let r=H(e,Math.max(1,t)).filter(e=>(e.path===void 0||S(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(e){q();let t=!1,n=d(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let l=document.createElement(`label`);l.className=`gsheet-field`;let u=document.createElement(`span`);u.textContent=`Inside`;let f=document.createElement(`select`),p=document.createElement(`option`);p.value=``,p.textContent=`Top level`,f.append(p);for(let t of T(e.doc.groups)){if(e.moving!==void 0&&S(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,f.append(n)}f.value=e.initialParent??``,l.append(u,f),r.append(i,l);let m=e.initialColor??Ce[0],h=null;e.showColor!==!1&&(h=Ee(m,e=>m=e).el,r.append(h));let g=C({label:e.confirmLabel,variant:`primary`,block:!0}),_=document.createElement(`div`);_.className=`gsheet-btns`,_.append(g),e.onBack&&_.append(C({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(_),n.body.append(r);let v=()=>{let e=B(o.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},y=()=>{let t=v(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?Y(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),g.disabled=!n||r!==null};return o.addEventListener(`input`,y),f.addEventListener(`change`,y),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!g.disabled&&g.click()}),g.addEventListener(`click`,()=>{let r=v();Y(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,m))}),y(),P()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ce){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=g({value:l(a),title:`Group colour`,display:u,onInput:e=>{a=d(e),s(),t(a)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,c.append(f.el,p),s(),n.append(r,i,c),{el:n}}function De(e,t,n){q();let r=d(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ee(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(C({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(e,t,n,r,i=X(e,t,n)){q();let a=d(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(C({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),C({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function ke(e,t,n){q();let r=d(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(C({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ae(e,t,n){q();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(F(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(P()){let n=d(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(e){q();let t=d(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=a(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=je(i),c=[`add`,`rem`,`chg`],l=[i.added.length,i.removed.length,i.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=C({label:`Send`,icon:`map-to-device`,block:!0}),h=C({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),n.append(r,o,f,p,g),t.body.append(n)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){q();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),a=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(F(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(F(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},y=document.createElement(`div`);y.className=`gsel-row gsel-tools`;let x=new Map;for(let e of Ne){let t=v(e.label,e.icon,()=>te(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),y.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,R()}),n},E=T(`Add`,!1),O=T(`Remove`,!0);C.append(E,O);let k=v(`Invert`,`invert`,()=>{n=i(n,t),R()});k.title=`Invert (I)`;let A=v(`Clear`,`eraser`,()=>{n=new Set,R()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=e.nextLabel,j.title=`${e.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let t=[...n].sort((e,t)=>e-t);V(),e.onNext(t)}),S.append(C,k,A,j);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let ee=document.createElement(`span`);ee.textContent=`Nearest side only`,P.append(F(`eye`),ee),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{c=!c,R()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),_.append(y,S,N),u.append(d,_);function te(t){if(t===`segment`&&l.length===0){D(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,s,(t,i)=>{n=r(n,M(t,i,e.map.ledCount),s?`remove`:`add`),R()});return}o=t,R()}let L=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;n=r(n,w(l,t),s?`remove`:`add`)}else n=t===`toggle`?r(n,e,`toggle`):r(n,e,s||t===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of x){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!s)),O.setAttribute(`aria-checked`,String(s)),P.setAttribute(`aria-pressed`,String(c)),P.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,L),e.view.selectionNearestSide=c,e.view.setSelectedLeds(n),e.view.setLockedLeds(a.size?a:null);let r=n.size,i=b(n);g.textContent=`${r} LED${r===1?``:`s`}`+(i>1?` · ${i} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),j.disabled=(e.requireSome??!0)&&r===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),H();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)k.click();else{let e=Ne.find(e=>e.key===n);e&&te(e.id)}},B=!0;function V(){B&&(B=!1,document.removeEventListener(`keydown`,z),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function H(){V(),e.onCancel()}return f.addEventListener(`click`,H),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,z),R(),{close:V,ids:()=>[...n].sort((e,t)=>e-t),el:u}}function Fe(e,t,n=T(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return G(i<0?0:i)}function Ie(e,t,n,r){let i=T(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=ne(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(z(e).groups);function Le(e){q();let r=()=>e.map().ledCount,i=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},a=i,o=Z(i),c=re(i,r()),l=null,u=!1,d=null,f=null,p=document.createElement(`div`);p.className=`grp-panel`;let m=document.createElement(`div`);m.className=`grp-head`;let h=document.createElement(`div`),g=document.createElement(`div`);g.className=`grp-head-title`,g.textContent=`Groups`;let _=document.createElement(`div`);_.className=`grp-head-meta`,h.append(g,_);let v=n(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=H();if(i.groups.length===0)return;let t=T(i.groups).length;Oe(``,0,e,()=>F({...i,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],v)});m.append(h,v);let x=document.createElement(`div`);x.className=`grp-banner`,x.style.display=`none`;let S=document.createElement(`ul`);S.className=`grp-tree`,S.setAttribute(`aria-label`,`LED groups`);let w=document.createElement(`div`);w.className=`grp-empty`;let O=document.createElement(`div`);O.className=`grp-footer`;let A=C({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),j=C({label:`Save`,icon:`save`,onClick:()=>void me()});O.append(A,j);let M=C({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});M.classList.add(`grp-send`),M.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,p.append(m,x,S,w,O,M,P);function F(e,t=!0){i=e,c=re(i,r()),(!t||l!==null&&!c.byPath.has(l))&&(l=null),B()}function te(){let t=e.view();if(t){if(!u){t.setGroupColors(null);return}t.setGroupColors(Ie(i,c,e.map(),l))}}function B(){let t=T(i.groups);_.textContent=i.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${H()} of ${r()} LEDs grouped`,S.innerHTML=``;for(let e of t)S.append(ne(e,t));if(S.style.display=t.length?``:`none`,w.style.display=t.length?`none`:``,!t.length){w.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,w.append(e)}j.disabled=Z(i)===o,te(),e.onLayout()}function H(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function ne(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(l===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(E(e))),r.dataset.path=e;let a=i.groups.find(t=>t.path===e),o=c.byPath.get(e),s=o?o.members.length:0,u=a?W(a.ranges):[],d=o?o.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${e}`,f.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=J(Fe(i,e,t)),f.append(p),f.addEventListener(`click`,()=>ue(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(l===e));let h=document.createElement(`span`);h.className=`grp-name`+(a?``:` grp-name--implicit`),h.textContent=N(e);let g=document.createElement(`span`);g.className=`grp-count`;let _=b(u);g.textContent=`${s} LED${s===1?``:`s`}`+(d?` · ${d} subgroup${d===1?``:`s`}`:``)+(_>1?` · ${_} runs`:``),m.append(h,g),m.addEventListener(`click`,()=>{l=l===e?null:e,B()});let v=n(`more`,{title:`Options for ${e}`,className:`grp-more`});return v.addEventListener(`click`,()=>Ae(e,ie(e),v)),r.append(f,m,v),r}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ae(e,t){let n=i.groups.findIndex(t=>t.path===e);if(n>=0)return i.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;i.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let a=i.groups.slice();return a.splice(r+1,0,{path:e,ranges:[],...t}),a}function oe(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,t){let n=T(i.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:i,ledCount:r(),initialParent:t,initialColor:G(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,t)}),onConfirm:(t,n)=>{let r=V({...i,groups:[...i.groups,{path:t,ranges:U(e),color:n}]});l=t,F(r),D(`Group '${t}' created: ${e.length} LEDs`)}})}function ce(e){let t=i.groups.find(t=>t.path===e),n=t?W(t.ranges):[],r=new Set(n),a=c.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{F({...i,groups:ae(e,{ranges:U(t)})}),l=e,B()}})}function le(e,n){Te({title:n,doc:i,ledCount:r(),initialName:N(e),initialParent:t(e),moving:e,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=y(i.groups,e,t);n!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),F({...i,groups:n}))}})}function ue(e){De(`Colour of ${e}`,Fe(i,e),t=>F({...i,groups:ae(e,{color:t})}))}function de(e){let t=T(i.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,c.byPath.get(e)?.members.length??0,()=>{F({...i,groups:ee(i.groups,e)},!1),D(`Deleted '${e}'`)})}function fe(t){let n=e.view();if(!n)return;d?.close();let r=l;l=null,te(),d=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{d=null,t.onNext(e)},onCancel:()=>{d=null,l=r,B()}})}async function me(){let t=z({...i,mapId:e.map().mapId});await L.setGroups(e.mapId,t.groups.length?t:null),a=t,o=Z(i),B(),D(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let K=pe();function he(){let t=I.client;if(!t?.isConnected){D(`No device connected`,{error:!0});return}if(R(e.map())){D(s,{error:!0});return}let n=z({...i,mapId:e.map().mapId});if(f&&f.mapId!==n.mapId){D(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:t.welcome?.deviceName||`the device`,before:f?.groups?.groups??(f&&f.groupsHash===0?[]:null),deviceHasGroups:(f?.groupsHash??0)!==0,next:n,send:async()=>{Z(i)!==o&&await me();let e=await K.send(t,n,r());return f=await K.read(t).catch(()=>f),_e(),e}})}function ge(){let t=I.client;if(M.style.display=`none`,P.style.display=`none`,!t?.isConnected){f=null,_e();return}if(!K.supported(t)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}M.style.display=``,K.read(t).then(e=>{f=e,_e()}).catch(()=>{f=null,_e()}),e.onLayout()}function _e(){x.innerHTML=``;let t=z({...a,mapId:e.map().mapId}),n=t.groups.length?k(t):0,r=f!==null&&f.mapId===t.mapId&&f.groupsHash!==n;if(x.style.display=r?``:`none`,r&&f){let n=f,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(C({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=I.client;t?.isConnected&&K.pull(t).then(async t=>{f=t,F({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),_e()}).catch(e=>D(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),C({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),x.append(i,o)}e.onLayout()}return B(),{el:p,activate:()=>{u=!0,te(),ge()},deactivate:()=>{u=!1,l=null,d?.close(),d=null,B()},newGroup:()=>oe(),dirty:()=>Z(i)!==o,dispose:()=>{d?.close(),d=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=re(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=I.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:r}=e,i=d(`Export map`,{desktop:`details`}),a=ze(n),o=null,s=`y`,c=()=>{let e=Ue(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let p=f({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=f({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{s=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,p,m);let g=(e,n,r)=>{try{he(r(),Je(t,e),n)}catch(e){D(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(C({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>Ge(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),C({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>qe(n,{name:t,topology:r,channels:o}))})),i.body.append(l,_),Ze(a).then(e=>{e&&(o=e,c())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(t,n,r={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let a=document.createElement(`div`);a.className=`screen screen--detail`;let s=document.createElement(`canvas`);s.className=`detail-canvas`,s.width=640,s.height=420;let u=document.createElement(`div`);u.className=`detail-meta metric`;let d=document.createElement(`div`);d.className=`detail-viewtoggles`;let f=document.createElement(`div`);f.className=`detail-stage`,f.append(s,d,u);let g=document.createElement(`div`);g.className=`detail-dock`;let y=document.createElement(`div`);y.className=`detail-toolrow`,y.addEventListener(`scroll`,Ve,{passive:!0});let b=document.createElement(`div`);b.className=`detail-tools`,b.setAttribute(`role`,`group`),b.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let S=h();r.preview||b.append(S.el),y.append(b);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,Ve,{passive:!0});let T=r.preview?b:document.createElement(`div`);r.preview||(T.className=`detail-tools detail-actions`,T.setAttribute(`role`,`group`),T.setAttribute(`aria-label`,`Map actions`),w.append(T));let E={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},k=null,A=null,M=document.createElement(`div`);M.className=`detail-panelregion`,M.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),r.preview||g.append(M),g.append(y),r.preview||g.append(w);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(g),a.append(f,N);let P=!1,ee=!1,z=null,B,V=null,H=null,U=null,W=!1,ne=.5,re={...$e},G=null,he=null,ve=``,xe=null,q=null,Se=null,J=!1,Ce={coincident:!1,edges:!1,chords:!1},Y=null,we=0,Te=()=>{let e=Y?.stages??[];z?.setStage(we>0?e[we-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(F(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(F(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=E[e],i=X(t,n,t=>{let n=k===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),D(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(F(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!he)return;let e=je(H);he.disabled=e===`none`||e===ve},Ne=()=>{xe&&(xe.disabled=!P)};async function Pe(){if(r.preview)return Fe();let e=await L.get(n);if(ee)return;if(!e){N.hidden=!0,a.replaceChildren(o(`Map not found.`));return}V=e,i.textContent=V.name||`Map`,i.title=i.textContent,I.setSelectedMap(n);let c=V.map;z=new te(s,c),z.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,z.setTrajectory(c.trajectory??null),z.setMesh(V.mesh??null),z.start(),u.textContent=`${c.ledCount} LEDs · rms ${(V.rmsReprojPx||0).toFixed(1)} px · ${new Date(V.updatedAt).toLocaleDateString()}`+(R(c)?` · ${_}`:``),d.append(De(`grid`,`Grid`,z.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,z.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{z&&(z.showTrajectory=e)})),E.mesh.content.append(be(n,V.mesh??null,e=>z?.setMesh(e))),G=Le({mapId:n,map:()=>V.map,topology:()=>H??V?.topology??null,view:()=>z,screenEl:a,stage:f,initial:V.groups??null,onLayout:()=>ze()}),E.groups.content.append(G.el),b.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),T.append(X(`download`,`Export`,()=>{V&&Re(V,H??V.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let l=V.map.leds.length===0;T.append(ke(X(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),l?`This map has no solved LEDs to register a new scan to.`:null)),ce()&&T.append(ke(X(`alert`,`Bundle`,()=>void ut()),V.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(T,V.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(x(n))),V.topology&&V.topology.segments.length>0&&(H=m(V.topology),z.setTopology(H)),ve=je(V.topology??null),st(),r.topologyOpen?He(`topo`):r.groupsOpen&&He(`groups`)}function Fe(){if(V=oe(),V===null){N.hidden=!0,a.replaceChildren(o(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=V.map;z=new te(s,e),z.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,z.setTrajectory(e.trajectory??null),z.start();let n=ie.lastPulled()?.info;u.textContent=`${e.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),d.append(De(`grid`,`Grid`,z.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,z.showTriad,e=>Z(`showTriad`,e))),V.topology&&V.topology.segments.length>0&&(H=m(V.topology),z.setTopology(H));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=R(e);r.textContent=i?_:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let c=C({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{c.disabled=!0;let e=I.client;if(!e?.isConnected){D(`No device connected`,{error:!0}),c.disabled=!1;return}ie.save(e).then(e=>{D(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{c.disabled=!1,D(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(b.append(X(`download`,`Export`,()=>{V&&Re(V,H??null)})),i){N.prepend(o(r));return}Ie(b,`Calibrate`,()=>void ae(e=>t.navigate(e))),N.prepend(o(r,c))}function Ie(t,n,r){if(ee)return;let i=X(`camera`,n,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,o,s=0;function c(){let n=I.client,r=n?.isConnected&&j(n.welcome)?n:null,c=r?.welcome?.sessionId;if(r===a&&c===o)return;a=r,o=c;let l=++s,u=e=>{e!==void 0&&(i.disabled=e!==`ready`,e===`none`?i.remove():i.parentNode||t.append(i))};if(i.disabled=!0,!r){i.remove();return}let d=v(r);d===void 0&&i.remove(),u(d),e(r).then(e=>{l===s&&u(e)})}let l=I.subscribe(c);B=()=>{s++,l()},c()}function Z(e,t){z&&(z[e]=t)}let Re=async(e,t)=>{let r=(await L.get(n).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:r})};function ze(){let e=k?E[k].content.offsetHeight:0;M.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){S.position(k?E[k].tool:null)}function Ve(){for(let[e,t]of[[y,b],[w,T]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=k?E[k]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),a.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),ze(),Be(),e===`topo`&&H===null&&ct()}let Ue=!1;function We(){P=!0,Me(),Ne()}function Q(e){if(V===null)return;let t=K(V.map,H??void 0,e);V.map=t.map,t.topology&&(H=t.topology),z?.update(V.map),H&&z?.setTopology(H),We()}function Ge(e){if(V===null)return;let t=Ke(),n=V.map,r=H??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=K(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(V.map=n,r&&(H=r),z?.update(V.map),H&&z?.setTopology(H),We())}function Ke(){let e=V?de(V.map):null;return e?e.centroid:[0,0,0]}function qe(){if(V===null)return;let e=me(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),z?.update(V.map),H&&z?.setTopology(H),We(),D(`Centered on origin`)}function Je(){if(V===null)return;let e=fe(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),z?.update(V.map),H&&z?.setTopology(H),We(),D(`Scaled to unit box`)}async function Ye(){let e=await L.get(n);e&&(V=e,H=e.topology&&e.topology.segments.length>0?e.topology:null,z?.update(V.map),z?.setTopology(H),P=!1,Me(),Ne(),D(`Reverted edits`))}async function Xe(){V===null||!P||(await L.setMap(n,V.map,H??void 0),P=!1,Ne(),ve=je(H),Me(),D(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=C({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));xe=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),xe),E.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=Y;$.textContent=ye(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${_e(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=E.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=l({label:`Cleanup`,min:0,max:1,step:.02,value:ne,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ne=e,ct()}});e.append(n.el),q=n.el,Se=n.input;let r=Ae(`Fine-tune`,W),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=W?``:`none`;let a=()=>{q?.classList.toggle(`k-slider--disabled`,W),Se&&(Se.disabled=W)};a(),r.addEventListener(`click`,()=>{W=!W,i.style.display=W?``:`none`,r.classList.toggle(`topo-disclosure--open`,W),r.setAttribute(`aria-expanded`,String(W)),a()});let o=(e,t,n,r,a)=>{i.append(l({label:t,min:n,max:r,step:a,value:re[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{re[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=Ae(`Debug`,!1),c=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,u.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ee(e,!1,e=>{Ce[t]=e,z?.setDebugOverlay(Y,Ce)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=l({label:`Stage`,min:0,max:p.length,step:1,value:we,format:m,onInput:e=>{we=e,Te()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Ee(`Diagnostics`,J,e=>{J=e,g(),e?ct():(Y=null,we=0,h.input.value=`0`,h.setValueText(m(0)),z?.setStage(null),z?.setDebugOverlay(null,Ce),ot())});u.append(_,d,h.el,$,it,at),e.append(s,u),ot(),he=C({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(he),e.append(v),Me()}async function ct(e=!1){if(V===null||z===null)return;let t=V.map,n=e||W?{...re}:et(ne,re);J&&(n.debug=!0),U?.abort();let r=new AbortController;U=r;let i=window.setTimeout(()=>{U===r&&(rt.style.display=``)},300);try{let e=await c(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,H=m(e),z.setTopology(H),Y=J?e.debug??null:null,z.setDebugOverlay(Y,Ce),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||D(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{U===r&&(U=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(H===null||H.segments.length===0){D(`No topology to save`,{error:!0});return}await L.setTopology(n,H),V&&(V.topology=H),ve=je(H),Me(),D(`Topology saved`)}async function ut(){if(!V)return;let e=await L.getObservations(n);if(!e){D(`This map kept no capture data`,{error:!0});return}let t=le({name:V.name,map:V.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:O.version??null,gitCommit:O.gitCommit,gitDirty:O.gitDirty},solver:{version:null,wasmSha256:null},device:se()}),r=await ue.save(t);D(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=I.client;if(e===null||!e.isConnected){D(`No device connected`,{error:!0}),ge();return}if(V!==null){if(R(V.map)){D(p,{error:!0,ms:9e3});return}try{await e.submitMap(V.map),H&&H.segments.length>0&&await e.submitTopology(H);let t=(await L.get(n))?.groups??null,r=pe();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:V.map.mapId},V.map.ledCount),D(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):D(`Sent to device`)}catch(e){D(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:a,title:i,details:N,onMount:()=>{A=new ResizeObserver(()=>{Ve(),k&&(ze(),Be())}),A.observe(y),A.observe(b),r.preview||(A.observe(w),A.observe(T)),Pe()},onUnmount:()=>{ee=!0,A?.disconnect(),B?.(),U?.abort(),G?.dispose(),z?.stop(),z=null}}}export{nt as MapDetailScreen};