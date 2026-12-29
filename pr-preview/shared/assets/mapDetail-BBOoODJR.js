import{An as e,Bi as t,Cn as n,Dn as r,En as i,Ft as a,Gn as o,Hc as s,Ii as c,It as l,K as u,Li as d,Mi as f,Mn as p,Ni as m,Nn as h,On as g,Pn as _,Qc as v,Ri as y,Sn as b,Td as x,Tn as ee,Uc as S,Vc as C,Yc as w,cl as T,cr as E,ho as D,il as O,ji as te,jn as k,ki as ne,kn as A,q as j,qc as M,tl as N,wn as P,wr as F,xn as re,yn as I}from"./app-startup-BxsApdM4.js";import{a as L,c as R,i as z,l as B,n as V,o as H,r as ie,s as U,t as W}from"./ledGroups-DAPETH7V.js";import{o as ae,r as oe,s as se}from"./deviceMapCard-s0nmqAHV.js";import{m as ce,o as le,p as ue,r as de}from"./captureBundleStore-CUCv7Y0S.js";import{a as fe,i as pe,n as me,o as he,s as ge}from"./groupDevice-B71lqXbm.js";import{t as _e}from"./saveFile-CHdo0iew.js";import{r as ve}from"./deviceSheet-DJNRswBV.js";function ye(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function be(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function xe(e){let t=e.coincident.length,n=be(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ye(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function Se(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(C({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),C({label:`Save mesh`,onClick:()=>{I.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>O(String(e),{error:!0}))}}),C({label:`Remove mesh`,variant:`danger`,onClick:()=>{I.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>O(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){O(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=E(new Uint8Array(t),e.name),d(),u()}).catch(e=>O(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var Ce=!1;function G(){if(Ce||typeof document>`u`)return;Ce=!0;let e=document.createElement(`style`);e.textContent=we,document.head.appendChild(e)}var we=`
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
`;function K(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Te=Array.from({length:12},(e,t)=>W(t));function q(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(g(n,r))return`A group can't go inside itself.`;if(p(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=p(e.groups,r,n);return J({...e,groups:i},t,n)}return b(e.groups).includes(n)?`There's already a group called '${n}'.`:J({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function J(e,t,n){let r=B(e,Math.max(1,t)).filter(e=>(e.path===void 0||g(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Ee(e){G();let t=!1,n=w(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let l=document.createElement(`label`);l.className=`gsheet-field`;let u=document.createElement(`span`);u.textContent=`Inside`;let d=document.createElement(`select`),f=document.createElement(`option`);f.value=``,f.textContent=`Top level`,d.append(f);for(let t of b(e.doc.groups)){if(e.moving!==void 0&&g(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,d.append(n)}d.value=e.initialParent??``,l.append(u,d),r.append(i,l);let p=e.initialColor??Te[0],m=null;e.showColor!==!1&&(m=De(p,e=>p=e).el,r.append(m));let h=C({label:e.confirmLabel,variant:`primary`,block:!0}),_=document.createElement(`div`);_.className=`gsheet-btns`,_.append(h),e.onBack&&_.append(C({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(_),n.body.append(r);let v=()=>{let e=R(o.value);return d.value?e?`${d.value}.${e}`:`${d.value}.`:e},y=()=>{let t=v(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?q(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),h.disabled=!n||r!==null};return o.addEventListener(`input`,y),d.addEventListener(`change`,y),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!h.disabled&&h.click()}),h.addEventListener(`click`,()=>{let r=v();q(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,p))}),y(),j()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function De(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Te){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,K(e)),n.dataset.c=String(e),n.style.background=K(e),n.addEventListener(`click`,()=>{a=e,c(),t(e)}),s.push(n),i.append(n)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let d=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],f=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),p=u({value:d(a),title:`Group colour`,display:o,onInput:e=>{a=f(e),c(),t(a)}}),m=document.createElement(`span`);return m.textContent=`Custom…`,l.append(p.el,m),c(),n.append(r,i,l),{el:n}}function Oe(e,t,n){G();let r=w(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(De(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(C({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Y(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function ke(e,t,n,r,i=Y(e,t,n)){G();let a=w(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(C({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),C({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Ae(e,t,n){G();let r=w(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(C({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function je(e,t,n){G();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(T(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(j()){let n=w(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Me(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Ne(e){G();let t=w(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=i(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Me(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=C({label:`Send`,icon:`map-to-device`,block:!0}),m=C({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(r,o,d,f,h),t.body.append(n)}var Pe=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Fe(e){G();let t=e.map.leds.map(e=>e.id),i=new Set(e.initial??[]),a=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(T(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let g=document.createElement(`b`);g.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let v=document.createElement(`span`);v.className=`gsel-count`,v.setAttribute(`aria-live`,`polite`),m.append(g,v),d.append(f,m);let y=document.createElement(`div`);y.className=`gsel-bar`,y.setAttribute(`role`,`toolbar`),y.setAttribute(`aria-label`,`Select LEDs`);let b=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(T(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},x=document.createElement(`div`);x.className=`gsel-row gsel-tools`;let ee=new Map;for(let e of Pe){let t=b(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),ee.set(e.id,t),x.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let w=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,I()}),n},E=w(`Add`,!1),D=w(`Remove`,!0);C.append(E,D);let te=b(`Invert`,`invert`,()=>{i=r(i,t),I()});te.title=`Invert (I)`;let ne=b(`Clear`,`eraser`,()=>{i=new Set,I()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...i].sort((e,t)=>e-t);z(),e.onNext(t)}),S.append(C,te,ne,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(T(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,I()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),y.append(x,S,j),u.append(d,y);function F(t){if(t===`segment`&&l.length===0){O(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Ae(e.map.ledCount,s,(t,r)=>{i=n(i,k(t,r,e.map.ledCount),s?`remove`:`add`),I()});return}o=t,I()}let re=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;i=n(i,_(l,t),s?`remove`:`add`)}else i=t===`toggle`?n(i,e,`toggle`):n(i,e,s||t===`remove`?`remove`:`add`);I()};function I(){for(let[e,t]of ee){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!s)),D.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,re),e.view.selectionNearestSide=c,e.view.setSelectedLeds(i),e.view.setLockedLeds(a.size?a:null);let n=i.size,r=h(i);v.textContent=`${n} LED${n===1?``:`s`}`+(r>1?` · ${r} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&n===0}let L=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),B();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)te.click();else{let e=Pe.find(e=>e.key===n);e&&F(e.id)}},R=!0;function z(){R&&(R=!1,document.removeEventListener(`keydown`,L),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function B(){z(),e.onCancel()}return f.addEventListener(`click`,B),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,L),I(),{close:z,ids:()=>[...i].sort((e,t)=>e-t),el:u}}function Ie(e,t,n=b(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return W(i<0?0:i)}function Le(e,t,n,r){let i=b(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=K(Ie(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=ie(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=K(Ie(e,r,i)),a.set(r,o)),o})}var X=e=>JSON.stringify(L(e).groups);function Re(n){G();let r=()=>n.map().ledCount,i=n.initial?{mapId:n.map().mapId,groups:n.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:n.map().mapId,groups:[]},a=i,o=X(i),s=U(i,r()),l=null,u=!1,d=null,f=null,m=document.createElement(`div`);m.className=`grp-panel`;let g=document.createElement(`div`);g.className=`grp-head`;let _=document.createElement(`div`),v=document.createElement(`div`);v.className=`grp-head-title`,v.textContent=`Groups`;let y=document.createElement(`div`);y.className=`grp-head-meta`,_.append(v,y);let x=M(`more`,{title:`More`,onClick:()=>je(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=B();if(i.groups.length===0)return;let t=b(i.groups).length;ke(``,0,e,()=>N({...i,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],x)});g.append(_,x);let S=document.createElement(`div`);S.className=`grp-banner`,S.style.display=`none`;let w=document.createElement(`ul`);w.className=`grp-tree`,w.setAttribute(`aria-label`,`LED groups`);let T=document.createElement(`div`);T.className=`grp-empty`;let E=document.createElement(`div`);E.className=`grp-footer`;let te=C({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>se()}),k=C({label:`Save`,icon:`save`,onClick:()=>void he()});E.append(te,k);let ne=C({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>_e()});ne.classList.add(`grp-send`),ne.style.display=`none`;let j=document.createElement(`p`);j.className=`gsheet-note`,j.style.display=`none`,m.append(g,S,w,T,E,ne,j);function N(e,t=!0){i=e,s=U(i,r()),(!t||l!==null&&!s.byPath.has(l))&&(l=null),R()}function re(){let e=n.view();if(e){if(!u){e.setGroupColors(null);return}e.setGroupColors(Le(i,s,n.map(),l))}}function R(){let e=b(i.groups);y.textContent=i.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${B()} of ${r()} LEDs grouped`,w.innerHTML=``;for(let t of e)w.append(ie(t,e));if(w.style.display=e.length?``:`none`,T.style.display=e.length?`none`:``,!e.length){T.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,T.append(e)}k.disabled=X(i)===o,re(),n.onLayout()}function B(){let e=new Set;for(let t of s.byPath.values())for(let n of t.members)e.add(n);return e.size}function ie(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(l===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(ee(e))),n.dataset.path=e;let r=i.groups.find(t=>t.path===e),a=s.byPath.get(e),o=a?a.members.length:0,c=r?H(r.ranges):[],u=a?a.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let f=document.createElement(`span`);f.className=`grp-swatch-dot`,f.style.background=K(Ie(i,e,t)),d.append(f),d.addEventListener(`click`,()=>de(e));let p=document.createElement(`button`);p.type=`button`,p.className=`grp-main`,p.setAttribute(`aria-pressed`,String(l===e));let m=document.createElement(`span`);m.className=`grp-name`+(r?``:` grp-name--implicit`),m.textContent=A(e);let g=document.createElement(`span`);g.className=`grp-count`;let _=h(c);g.textContent=`${o} LED${o===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(_>1?` · ${_} runs`:``),p.append(m,g),p.addEventListener(`click`,()=>{l=l===e?null:e,R()});let v=M(`more`,{title:`Options for ${e}`,className:`grp-more`});return v.addEventListener(`click`,()=>je(e,ae(e),v)),n.append(d,p,v),n}function ae(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>le(e)},{label:`Rename`,icon:`tag`,onClick:()=>ue(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>se(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ue(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>de(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>fe(e)}]}function oe(e,t){let n=i.groups.findIndex(t=>t.path===e);if(n>=0)return i.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;i.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let a=i.groups.slice();return a.splice(r+1,0,{path:e,ranges:[],...t}),a}function se(e=``){pe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ce(t,e)})}function ce(e,t){let n=b(i.groups);Ee({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:i,ledCount:r(),initialParent:t,initialColor:W(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>pe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ce(e,t)}),onConfirm:(t,n)=>{let r=z({...i,groups:[...i.groups,{path:t,ranges:V(e),color:n}]});l=t,N(r),O(`Group '${t}' created: ${e.length} LEDs`)}})}function le(e){let t=i.groups.find(t=>t.path===e),n=t?H(t.ranges):[],r=new Set(n),a=s.byPath.get(e)?.members??new Uint32Array;pe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{N({...i,groups:oe(e,{ranges:V(t)})}),l=e,R()}})}function ue(t,n){Ee({title:n,doc:i,ledCount:r(),initialName:A(t),initialParent:e(t),moving:t,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:e=>{let n=p(i.groups,t,e);n!==null&&(l!==null&&(l===t||l.startsWith(t+`.`))&&(l=e+l.slice(t.length)),N({...i,groups:n}))}})}function de(e){Oe(`Colour of ${e}`,Ie(i,e),t=>N({...i,groups:oe(e,{color:t})}))}function fe(e){let t=b(i.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;ke(e,t,s.byPath.get(e)?.members.length??0,()=>{N({...i,groups:P(i.groups,e)},!1),O(`Deleted '${e}'`)})}function pe(e){let t=n.view();if(!t)return;d?.close();let r=l;l=null,re(),d=Fe({screenEl:n.screenEl,stage:n.stage,view:t,map:n.map(),topology:n.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{d=null,e.onNext(t)},onCancel:()=>{d=null,l=r,R()}})}async function he(){let e=L({...i,mapId:n.map().mapId});await I.setGroups(n.mapId,e.groups.length?e:null),a=e,o=X(i),R(),O(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let ge=me();function _e(){let e=F.client;if(!e?.isConnected){O(`No device connected`,{error:!0});return}if(t(n.map())){O(c,{error:!0});return}let a=L({...i,mapId:n.map().mapId});if(f&&f.mapId!==a.mapId){O(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Ne({deviceName:e.welcome?.deviceName||`the device`,before:f?.groups?.groups??(f&&f.groupsHash===0?[]:null),deviceHasGroups:(f?.groupsHash??0)!==0,next:a,send:async()=>{X(i)!==o&&await he();let t=await ge.send(e,a,r());return f=await ge.read(e).catch(()=>f),ye(),t}})}function ve(){let e=F.client;if(ne.style.display=`none`,j.style.display=`none`,!e?.isConnected){f=null,ye();return}if(!ge.supported(e)){j.style.display=``,j.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,n.onLayout();return}ne.style.display=``,ge.read(e).then(e=>{f=e,ye()}).catch(()=>{f=null,ye()}),n.onLayout()}function ye(){S.innerHTML=``;let e=L({...a,mapId:n.map().mapId}),t=e.groups.length?D(e):0,r=f!==null&&f.mapId===e.mapId&&f.groupsHash!==t;if(S.style.display=r?``:`none`,r&&f){let t=f,r=t.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?t.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(C({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=F.client;e?.isConnected&&ge.pull(e).then(async e=>{f=e,N({mapId:n.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await he(),ye()}).catch(e=>O(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),C({label:`Send mine`,icon:`map-to-device`,onClick:()=>_e()})),S.append(i,o)}n.onLayout()}return R(),{el:m,activate:()=>{u=!0,re(),ve()},deactivate:()=>{u=!1,l=null,d?.close(),d=null,R()},newGroup:()=>se(),dirty:()=>X(i)!==o,dispose:()=>{d?.close(),d=null}}}var ze=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Be(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ve(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function He(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Ue(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function We(e,t={}){let n=Be(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ge(t.groups??null,n),d=Ve(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=He(s[p-1],s[p])),f.push({index:p,xyz:Ue(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ge(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=U(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Z(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ke(e,t={}){let n=[ze.join(`,`)];for(let r of We(e,t))n.push([r.index,Z(r.xyz[0],5),Z(r.xyz[1],5),Z(r.xyz[2],5),+!!r.mapped,Z(r.confidence,3),r.channel,r.channelIndex,r.segment,Z(r.arclength,5),Z(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function qe(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Je(e,t={}){let n=We(e,{...t,up:`y`}),r=Ve(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Z(e.xyz[0],5)),y:Number(Z(e.xyz[1],5)),z:Number(Z(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:qe(o)}};return JSON.stringify(c,null,2)}function Ye(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Xe=!1;function Ze(){if(Xe||typeof document>`u`)return;Xe=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Qe(e){let t=F.client;if(!t?.isConnected)return null;try{return Ve(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function $e(e){Ze();let{name:t,map:n,topology:r}=e,i=w(`Export map`,{desktop:`details`}),a=Be(n),o=null,s=`y`,c=()=>{let e=We(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=S({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=S({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let m=(e,n,r)=>{try{_e(r(),Ye(t,e),n)}catch(e){O(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},h=document.createElement(`div`);h.className=`mapexport-actions`,h.append(C({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>m(`csv`,`text/csv`,()=>Ke(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),C({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>m(`lxf`,`application/json`,()=>Je(n,{name:t,topology:r,channels:o}))})),i.body.append(l,h),Qe(a).then(e=>{e&&(o=e,c())})}var et={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function tt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function nt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function rt(e,n,r={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let o=document.createElement(`div`);o.className=`screen screen--detail`;let c=document.createElement(`canvas`);c.className=`detail-canvas`,c.width=640,c.height=420;let u=document.createElement(`div`);u.className=`detail-meta metric`;let p=document.createElement(`div`);p.className=`detail-viewtoggles`;let h=document.createElement(`div`);h.className=`detail-stage`,h.append(c,p,u);let g=document.createElement(`div`);g.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,He,{passive:!0});let b=document.createElement(`div`);b.className=`detail-tools`,b.setAttribute(`role`,`group`),b.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let ee=N();r.preview||b.append(ee.el),_.append(b);let S=document.createElement(`div`);S.className=`detail-toolrow detail-actionrow`,S.addEventListener(`scroll`,He,{passive:!0});let w=r.preview?b:document.createElement(`div`);r.preview||(w.className=`detail-tools detail-actions`,w.setAttribute(`role`,`group`),w.setAttribute(`aria-label`,`Map actions`),S.append(w));let E={xform:nt(`xform`,`detail-xform`),topo:nt(`topo`),groups:nt(`groups`,`detail-groups`),mesh:nt(`mesh`)},D=null,k=null,A=document.createElement(`div`);A.className=`detail-panelregion`,A.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),r.preview||g.append(A),g.append(_),r.preview||g.append(S);let j=document.createElement(`div`);j.className=`detail-controls`,j.append(g),o.append(h,j);let M=!1,P=!1,L=null,R,z=null,B=null,V=null,H=!1,ie=.5,U={...et},W=null,_e=null,be=``,Ce=null,G=null,we=null,K=!1,Te={coincident:!1,edges:!1,chords:!1},q=null,J=0,Ee=()=>{let e=q?.stages??[];L?.setStage(J>0?e[J-1]??null:null)},De=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Oe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(T(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},Y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(T(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},ke=(e,t,n)=>{let r=E[e],i=Y(t,n,t=>{let n=D===e?null:e;Ue(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ae=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),O(t)},{capture:!0}),e),je=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(T(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Me=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Ne=()=>{if(!_e)return;let e=Me(B);_e.disabled=e===`none`||e===be},Pe=()=>{Ce&&(Ce.disabled=!M)};async function Fe(){if(r.preview)return Ie();let a=await I.get(n);if(P)return;if(!a){j.hidden=!0,o.replaceChildren(s(`Map not found.`));return}z=a,i.textContent=z.name||`Map`,i.title=i.textContent,F.setSelectedMap(n);let d=z.map;L=new re(c,d),L.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,L.setTrajectory(d.trajectory??null),L.setMesh(z.mesh??null),L.start(),u.textContent=`${d.ledCount} LEDs · rms ${(z.rmsReprojPx||0).toFixed(1)} px · ${new Date(z.updatedAt).toLocaleDateString()}`+(t(d)?` · ${y}`:``),p.append(Oe(`grid`,`Grid`,L.showGrid,e=>X(`showGrid`,e)),Oe(`triad`,`World triad`,L.showTriad,e=>X(`showTriad`,e)),Oe(`camera-path`,`Camera path`,!1,e=>{L&&(L.showTrajectory=e)})),E.mesh.content.append(Se(n,z.mesh??null,e=>L?.setMesh(e))),W=Re({mapId:n,map:()=>z.map,topology:()=>B??z?.topology??null,view:()=>L,screenEl:o,stage:h,initial:z.groups??null,onLayout:()=>Be()}),E.groups.content.append(W.el),b.append(ke(`xform`,`move`,`Transform`),ke(`topo`,`tree`,`Topology`),ke(`groups`,`groups`,`Groups`),ke(`mesh`,`cube`,`Digital twin`)),w.append(Y(`download`,`Export`,()=>{z&&ze(z,B??z.topology??null)}),Y(`map-to-device`,`Push`,()=>void dt()));let f=z.map.leds.length===0;w.append(Ae(Y(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),f?`This map has no solved LEDs to register a new scan to.`:null)),le()&&w.append(Ae(Y(`alert`,`Bundle`,()=>void ut()),z.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Le(w,z.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(ne(n))),z.topology&&z.topology.segments.length>0&&(B=l(z.topology),L.setTopology(B)),be=Me(z.topology??null),st(),r.topologyOpen?Ue(`topo`):r.groupsOpen&&Ue(`groups`)}function Ie(){if(z=se(),z===null){j.hidden=!0,o.replaceChildren(s(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=z.map;L=new re(c,n),L.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,L.setTrajectory(n.trajectory??null),L.start();let r=ae.lastPulled()?.info;u.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),p.append(Oe(`grid`,`Grid`,L.showGrid,e=>X(`showGrid`,e)),Oe(`triad`,`World triad`,L.showTriad,e=>X(`showTriad`,e))),z.topology&&z.topology.segments.length>0&&(B=l(z.topology),L.setTopology(B));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=t(n);i.textContent=a?y:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let d=C({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{d.disabled=!0;let t=F.client;if(!t?.isConnected){O(`No device connected`,{error:!0}),d.disabled=!1;return}ae.save(t).then(t=>{O(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{d.disabled=!1,O(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(b.append(Y(`download`,`Export`,()=>{z&&ze(z,B??null)})),a){j.prepend(s(i));return}Le(b,`Calibrate`,()=>void oe(t=>e.navigate(t))),j.prepend(s(i,d))}function Le(e,t,n){if(P)return;let r=Y(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=F.client,n=t?.isConnected&&f(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=m(n);u===void 0&&r.remove(),l(u),te(n).then(e=>{c===o&&l(e)})}let c=F.subscribe(s);R=()=>{o++,c()},s()}function X(e,t){L&&(L[e]=t)}let ze=async(e,t)=>{let r=(await I.get(n).catch(()=>void 0))?.groups??e.groups??null;$e({name:e.name,map:e.map,topology:t,groups:r})};function Be(){let e=D?E[D].content.offsetHeight:0;A.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Ve(){ee.position(D?E[D].tool:null)}function He(){for(let[e,t]of[[_,b],[S,w]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ue(e){let t=D?E[D]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),D=e,e===`xform`&&!We&&(Qe(),We=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),o.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?W?.activate():W?.deactivate(),Be(),Ve(),e===`topo`&&B===null&&ct()}let We=!1;function Ge(){M=!0,Ne(),Pe()}function Z(e){if(z===null)return;let t=ge(z.map,B??void 0,e);z.map=t.map,t.topology&&(B=t.topology),L?.update(z.map),B&&L?.setTopology(B),Ge()}function Ke(e){if(z===null)return;let t=qe(),n=z.map,r=B??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ge(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(z.map=n,r&&(B=r),L?.update(z.map),B&&L?.setTopology(B),Ge())}function qe(){let e=z?fe(z.map):null;return e?e.centroid:[0,0,0]}function Je(){if(z===null)return;let e=he(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),L?.update(z.map),B&&L?.setTopology(B),Ge(),O(`Centered on origin`)}function Ye(){if(z===null)return;let e=pe(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),L?.update(z.map),B&&L?.setTopology(B),Ge(),O(`Scaled to unit box`)}async function Xe(){let e=await I.get(n);e&&(z=e,B=e.topology&&e.topology.segments.length>0?e.topology:null,L?.update(z.map),L?.setTopology(B),M=!1,Ne(),Pe(),O(`Reverted edits`))}async function Ze(){z===null||!M||(await I.setMap(n,z.map,B??void 0),M=!1,Pe(),be=Me(B),Ne(),O(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=C({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Z({translate:e})),n=e(`Rotate`,0,e=>Ke(e)),r=e(`Scale`,1,e=>Z({scale:e,pivot:qe()}));Ce=Y(`save`,`Save`,()=>void Ze());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Y(`center`,`Center`,Je),Y(`autoscale`,`Autoscale`,Ye),Y(`reset`,`Reset`,()=>void Xe()),Ce),E.xform.content.append(t,n,r,i),Pe()}let rt=document.createElement(`div`);rt.className=`topo-summary metric`;let it=document.createElement(`div`);it.className=`topo-progress`,it.style.display=`none`;let Q=document.createElement(`div`);Q.className=`topo-debug-summary metric`;let at=document.createElement(`div`);at.className=`topo-debug-hint`,at.style.display=`none`,at.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let $=document.createElement(`div`);$.className=`topo-debug-list metric`;function ot(){if(!K){Q.textContent=``,Q.classList.remove(`topo-debug-summary--warn`),at.style.display=`none`,$.innerHTML=``;return}if(q===null){Q.textContent=`Diagnostics on — extracting…`,Q.classList.remove(`topo-debug-summary--warn`),at.style.display=`none`,$.innerHTML=``;return}let e=q;Q.textContent=xe(e),Q.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),at.style.display=e.coincident.length>0?``:`none`,$.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ye(e.dist)}`,$.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,$.append(n)}}function st(){let e=E.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,rt);let n=v({label:`Cleanup`,min:0,max:1,step:.02,value:ie,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ie=e,ct()}});e.append(n.el),G=n.el,we=n.input;let r=je(`Fine-tune`,H),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=H?``:`none`;let a=()=>{G?.classList.toggle(`k-slider--disabled`,H),we&&(we.disabled=H)};a(),r.addEventListener(`click`,()=>{H=!H,i.style.display=H?``:`none`,r.classList.toggle(`topo-disclosure--open`,H),r.setAttribute(`aria-expanded`,String(H)),a()});let o=(e,t,n,r,a)=>{i.append(v({label:t,min:n,max:r,step:a,value:U[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{U[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,it);let s=je(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>De(e,!1,e=>{Te[t]=e,L?.setDebugOverlay(q,Te)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:q?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=v({label:`Stage`,min:0,max:f.length,step:1,value:J,format:p,onInput:e=>{J=e,Ee()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!K),m.el.classList.toggle(`topo-debug-layers--off`,!K)};h();let g=De(`Diagnostics`,K,e=>{K=e,h(),e?ct():(q=null,J=0,m.input.value=`0`,m.setValueText(p(0)),L?.setStage(null),L?.setDebugOverlay(null,Te),ot())});l.append(g,u,m.el,Q,at,$),e.append(s,l),ot(),_e=C({label:`Save`,icon:`save`,onClick:()=>void lt()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(_e),e.append(_),Ne()}async function ct(e=!1){if(z===null||L===null)return;let t=z.map,n=e||H?{...U}:tt(ie,U);K&&(n.debug=!0),V?.abort();let r=new AbortController;V=r;let i=window.setTimeout(()=>{V===r&&(it.style.display=``)},300);try{let e=await a(t,n,{signal:r.signal,onProgress:e=>it.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,B=l(e),L.setTopology(B),q=K?e.debug??null:null,L.setDebugOverlay(q,Te),Ee(),ot(),Ne();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),o=e.segments.reduce((e,t)=>e+t.length,0);rt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${o.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||O(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V===r&&(V=null,clearTimeout(i),it.style.display=`none`)}}async function lt(){if(B===null||B.segments.length===0){O(`No topology to save`,{error:!0});return}await I.setTopology(n,B),z&&(z.topology=B),be=Me(B),Ne(),O(`Topology saved`)}async function ut(){if(!z)return;let e=await I.getObservations(n);if(!e){O(`This map kept no capture data`,{error:!0});return}let t=ue({name:z.name,map:z.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:x.version??null,gitCommit:x.gitCommit,gitDirty:x.gitDirty},solver:{version:null,wasmSha256:null},device:ce()}),r=await de.save(t);O(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=F.client;if(e===null||!e.isConnected){O(`No device connected`,{error:!0}),ve();return}if(z!==null){if(t(z.map)){O(d,{error:!0,ms:9e3});return}try{await e.submitMap(z.map),B&&B.segments.length>0&&await e.submitTopology(B);let t=(await I.get(n))?.groups??null,r=me();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:z.map.mapId},z.map.ledCount),O(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):O(`Sent to device`)}catch(e){O(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:o,title:i,details:j,onMount:()=>{k=new ResizeObserver(()=>{He(),D&&(Be(),Ve())}),k.observe(_),k.observe(b),r.preview||(k.observe(S),k.observe(w)),Fe()},onUnmount:()=>{P=!0,k?.disconnect(),R?.(),V?.abort(),W?.dispose(),L?.stop(),L=null}}}export{rt as MapDetailScreen};