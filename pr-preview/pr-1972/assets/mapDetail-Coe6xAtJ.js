import{Ai as e,An as t,Cn as n,Dn as r,Ei as i,En as a,Fi as o,Ft as s,Gc as c,Gn as l,Hc as u,It as d,Jc as f,K as p,Lc as m,Li as h,Mc as g,Mn as _,Nc as v,Ni as y,Nn as b,Oi as ee,On as x,Pi as S,Pn as C,Qc as w,Sn as T,Tn as E,cr as D,fd as te,jc as O,jn as k,ki as ne,kn as A,oo as j,q as M,wn as N,wr as P,xn as F,yn as I,zc as L}from"./app-startup-CPdlWwVz.js";import{a as R,c as z,i as B,l as V,n as H,o as U,r as re,s as W,t as G}from"./ledGroups-DAPETH7V.js";import{o as ie,r as ae,s as oe}from"./deviceMapCard-BaHBkzY9.js";import{m as se,o as ce,p as le,r as ue}from"./captureBundleStore-CRIq1_-h.js";import{a as de,i as fe,n as pe,o as me,s as K}from"./groupDevice-C5htBkU_.js";import{t as he}from"./saveFile-CHdo0iew.js";import{r as ge}from"./deviceSheet-D7JyUn4z.js";function _e(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${_e(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(O({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),O({label:`Save mesh`,onClick:()=>{I.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>f(String(e),{error:!0}))}}),O({label:`Remove mesh`,variant:`danger`,onClick:()=>{I.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>f(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){f(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=D(new Uint8Array(t),e.name),d(),u()}).catch(e=>f(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var xe=!1;function q(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ce=Array.from({length:12},(e,t)=>G(t));function Y(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(x(n,r))return`A group can't go inside itself.`;if(_(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=_(e.groups,r,n);return we({...e,groups:i},t,n)}return T(e.groups).includes(n)?`There's already a group called '${n}'.`:we({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function we(e,t,n){let r=V(e,Math.max(1,t)).filter(e=>(e.path===void 0||x(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(e){q();let t=!1,n=L(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let l=document.createElement(`label`);l.className=`gsheet-field`;let u=document.createElement(`span`);u.textContent=`Inside`;let d=document.createElement(`select`),f=document.createElement(`option`);f.value=``,f.textContent=`Top level`,d.append(f);for(let t of T(e.doc.groups)){if(e.moving!==void 0&&x(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,d.append(n)}d.value=e.initialParent??``,l.append(u,d),r.append(i,l);let p=e.initialColor??Ce[0],m=null;e.showColor!==!1&&(m=Ee(p,e=>p=e).el,r.append(m));let h=O({label:e.confirmLabel,variant:`primary`,block:!0}),g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(h),e.onBack&&g.append(O({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(g),n.body.append(r);let _=()=>{let e=z(o.value);return d.value?e?`${d.value}.${e}`:`${d.value}.`:e},v=()=>{let t=_(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?Y(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),h.disabled=!n||r!==null};return o.addEventListener(`input`,v),d.addEventListener(`change`,v),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!h.disabled&&h.click()}),h.addEventListener(`click`,()=>{let r=_();Y(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,p))}),v(),M()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ce){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=p({value:u(a),title:`Group colour`,display:l,onInput:e=>{a=d(e),s(),t(a)}}),m=document.createElement(`span`);return m.textContent=`Custom…`,c.append(f.el,m),s(),n.append(r,i,c),{el:n}}function De(e,t,n){q();let r=L(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ee(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(O({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(e,t,n,r,i=X(e,t,n)){q();let a=L(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(O({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),O({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function ke(e,t,n){q();let r=L(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(O({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ae(e,t,n){q();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(w(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(M()){let n=L(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(e){q();let t=L(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=a(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=je(i),c=[`add`,`rem`,`chg`],l=[i.added.length,i.removed.length,i.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=O({label:`Send`,icon:`map-to-device`,block:!0}),m=O({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(r,o,d,f,h),t.body.append(n)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){q();let t=e.map.leds.map(e=>e.id),i=new Set(e.initial??[]),a=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let p=document.createElement(`button`);p.type=`button`,p.className=`k-btn k-btn--quiet gsel-cancel`,p.append(w(`close`));let m=document.createElement(`span`);m.textContent=`Cancel`,p.append(m);let h=document.createElement(`div`);h.className=`gsel-title`;let g=document.createElement(`b`);g.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),h.append(g,_),d.append(p,h);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(w(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},ee=document.createElement(`div`);ee.className=`gsel-row gsel-tools`;let x=new Map;for(let e of Ne){let t=y(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),ee.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let T=document.createElement(`div`);T.className=`gsel-seg`,T.setAttribute(`role`,`radiogroup`),T.setAttribute(`aria-label`,`Add or remove`),T.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,L()}),n},D=E(`Add`,!1),te=E(`Remove`,!0);T.append(D,te);let O=y(`Invert`,`invert`,()=>{i=r(i,t),L()});O.title=`Invert (I)`;let ne=y(`Clear`,`eraser`,()=>{i=new Set,L()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...i].sort((e,t)=>e-t);B(),e.onNext(t)}),S.append(T,O,ne,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(w(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,L()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),v.append(ee,S,j),u.append(d,v);function F(t){if(t===`segment`&&l.length===0){f(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,s,(t,r)=>{i=n(i,k(t,r,e.map.ledCount),s?`remove`:`add`),L()});return}o=t,L()}let I=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;i=n(i,C(l,t),s?`remove`:`add`)}else i=t===`toggle`?n(i,e,`toggle`):n(i,e,s||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of x){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),te.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,I),e.view.selectionNearestSide=c,e.view.setSelectedLeds(i),e.view.setLockedLeds(a.size?a:null);let n=i.size,r=b(i);_.textContent=`${n} LED${n===1?``:`s`}`+(r>1?` · ${r} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&n===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),V();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)O.click();else{let e=Ne.find(e=>e.key===n);e&&F(e.id)}},z=!0;function B(){z&&(z=!1,document.removeEventListener(`keydown`,R),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function V(){B(),e.onCancel()}return p.addEventListener(`click`,V),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,R),L(),{close:B,ids:()=>[...i].sort((e,t)=>e-t),el:u}}function Fe(e,t,n=T(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return G(i<0?0:i)}function Ie(e,t,n,r){let i=T(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=re(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(R(e).groups);function Le(e){q();let n=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=r,a=Z(r),o=W(r,n()),s=null,c=!1,l=null,u=null,d=document.createElement(`div`);d.className=`grp-panel`;let p=document.createElement(`div`);p.className=`grp-head`;let g=document.createElement(`div`),v=document.createElement(`div`);v.className=`grp-head-title`,v.textContent=`Groups`;let ee=document.createElement(`div`);ee.className=`grp-head-meta`,g.append(v,ee);let x=m(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=V();if(r.groups.length===0)return;let t=T(r.groups).length;Oe(``,0,e,()=>F({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],x)});p.append(g,x);let S=document.createElement(`div`);S.className=`grp-banner`,S.style.display=`none`;let C=document.createElement(`ul`);C.className=`grp-tree`,C.setAttribute(`aria-label`,`LED groups`);let w=document.createElement(`div`);w.className=`grp-empty`;let D=document.createElement(`div`);D.className=`grp-footer`;let te=O({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),k=O({label:`Save`,icon:`save`,onClick:()=>void me()});D.append(te,k);let ne=O({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});ne.classList.add(`grp-send`),ne.style.display=`none`;let M=document.createElement(`p`);M.className=`gsheet-note`,M.style.display=`none`,d.append(p,S,C,w,D,ne,M);function F(e,t=!0){r=e,o=W(r,n()),(!t||s!==null&&!o.byPath.has(s))&&(s=null),z()}function L(){let t=e.view();if(t){if(!c){t.setGroupColors(null);return}t.setGroupColors(Ie(r,o,e.map(),s))}}function z(){let t=T(r.groups);ee.textContent=r.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${V()} of ${n()} LEDs grouped`,C.innerHTML=``;for(let e of t)C.append(re(e,t));if(C.style.display=t.length?``:`none`,w.style.display=t.length?`none`:``,!t.length){w.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,w.append(e)}k.disabled=Z(r)===a,L(),e.onLayout()}function V(){let e=new Set;for(let t of o.byPath.values())for(let n of t.members)e.add(n);return e.size}function re(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(s===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(E(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=o.byPath.get(e),c=a?a.members.length:0,l=i?U(i.ranges):[],u=a?a.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let f=document.createElement(`span`);f.className=`grp-swatch-dot`,f.style.background=J(Fe(r,e,t)),d.append(f),d.addEventListener(`click`,()=>ue(e));let p=document.createElement(`button`);p.type=`button`,p.className=`grp-main`,p.setAttribute(`aria-pressed`,String(s===e));let h=document.createElement(`span`);h.className=`grp-name`+(i?``:` grp-name--implicit`),h.textContent=A(e);let g=document.createElement(`span`);g.className=`grp-count`;let _=b(l);g.textContent=`${c} LED${c===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(_>1?` · ${_} runs`:``),p.append(h,g),p.addEventListener(`click`,()=>{s=s===e?null:e,z()});let v=m(`more`,{title:`Options for ${e}`,className:`grp-more`});return v.addEventListener(`click`,()=>Ae(e,ie(e),v)),n.append(d,p,v),n}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ae(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function oe(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,t){let i=T(r.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:n(),initialParent:t,initialColor:G(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,t)}),onConfirm:(t,n)=>{let i=B({...r,groups:[...r.groups,{path:t,ranges:H(e),color:n}]});s=t,F(i),f(`Group '${t}' created: ${e.length} LEDs`)}})}function ce(e){let t=r.groups.find(t=>t.path===e),n=t?U(t.ranges):[],i=new Set(n),a=o.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{F({...r,groups:ae(e,{ranges:H(t)})}),s=e,z()}})}function le(e,i){Te({title:i,doc:r,ledCount:n(),initialName:A(e),initialParent:t(e),moving:e,showColor:!1,confirmLabel:i===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=_(r.groups,e,t);n!==null&&(s!==null&&(s===e||s.startsWith(e+`.`))&&(s=t+s.slice(e.length)),F({...r,groups:n}))}})}function ue(e){De(`Colour of ${e}`,Fe(r,e),t=>F({...r,groups:ae(e,{color:t})}))}function de(e){let t=T(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,o.byPath.get(e)?.members.length??0,()=>{F({...r,groups:N(r.groups,e)},!1),f(`Deleted '${e}'`)})}function fe(t){let n=e.view();if(!n)return;l?.close();let r=s;s=null,L(),l=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{l=null,t.onNext(e)},onCancel:()=>{l=null,s=r,z()}})}async function me(){let t=R({...r,mapId:e.map().mapId});await I.setGroups(e.mapId,t.groups.length?t:null),i=t,a=Z(r),z(),f(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let K=pe();function he(){let t=P.client;if(!t?.isConnected){f(`No device connected`,{error:!0});return}if(h(e.map())){f(y,{error:!0});return}let i=R({...r,mapId:e.map().mapId});if(u&&u.mapId!==i.mapId){f(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:t.welcome?.deviceName||`the device`,before:u?.groups?.groups??(u&&u.groupsHash===0?[]:null),deviceHasGroups:(u?.groupsHash??0)!==0,next:i,send:async()=>{Z(r)!==a&&await me();let e=await K.send(t,i,n());return u=await K.read(t).catch(()=>u),_e(),e}})}function ge(){let t=P.client;if(ne.style.display=`none`,M.style.display=`none`,!t?.isConnected){u=null,_e();return}if(!K.supported(t)){M.style.display=``,M.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}ne.style.display=``,K.read(t).then(e=>{u=e,_e()}).catch(()=>{u=null,_e()}),e.onLayout()}function _e(){S.innerHTML=``;let t=R({...i,mapId:e.map().mapId}),n=t.groups.length?j(t):0,r=u!==null&&u.mapId===t.mapId&&u.groupsHash!==n;if(S.style.display=r?``:`none`,r&&u){let n=u,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(O({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=P.client;t?.isConnected&&K.pull(t).then(async t=>{u=t,F({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),_e()}).catch(e=>f(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),O({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),S.append(i,o)}e.onLayout()}return z(),{el:d,activate:()=>{c=!0,L(),ge()},deactivate:()=>{c=!1,s=null,l?.close(),l=null,z()},newGroup:()=>oe(),dirty:()=>Z(r)!==a,dispose:()=>{l?.close(),l=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=W(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=P.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:r}=e,i=L(`Export map`,{desktop:`details`}),a=ze(n),o=null,s=`y`,c=()=>{let e=Ue(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=v({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=v({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,p);let h=(e,n,r)=>{try{he(r(),Je(t,e),n)}catch(e){f(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(O({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>Ge(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),O({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>qe(n,{name:t,topology:r,channels:o}))})),i.body.append(l,g),Ze(a).then(e=>{e&&(o=e,c())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(t,n,r={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let l=document.createElement(`div`);l.className=`screen screen--detail`;let p=document.createElement(`canvas`);p.className=`detail-canvas`,p.width=640,p.height=420;let m=document.createElement(`div`);m.className=`detail-meta metric`;let _=document.createElement(`div`);_.className=`detail-viewtoggles`;let v=document.createElement(`div`);v.className=`detail-stage`,v.append(p,_,m);let y=document.createElement(`div`);y.className=`detail-dock`;let b=document.createElement(`div`);b.className=`detail-toolrow`,b.addEventListener(`scroll`,Ve,{passive:!0});let x=document.createElement(`div`);x.className=`detail-tools`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let C=c();r.preview||x.append(C.el),b.append(x);let T=document.createElement(`div`);T.className=`detail-toolrow detail-actionrow`,T.addEventListener(`scroll`,Ve,{passive:!0});let E=r.preview?x:document.createElement(`div`);r.preview||(E.className=`detail-tools detail-actions`,E.setAttribute(`role`,`group`),E.setAttribute(`aria-label`,`Map actions`),T.append(E));let D={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},k=null,A=null,j=document.createElement(`div`);j.className=`detail-panelregion`,j.append(D.xform.el,D.topo.el,D.groups.el,D.mesh.el),r.preview||y.append(j),y.append(b),r.preview||y.append(T);let M=document.createElement(`div`);M.className=`detail-controls`,M.append(y),l.append(v,M);let N=!1,L=!1,R=null,z,B=null,V=null,H=null,U=!1,re=.5,W={...$e},G=null,he=null,ve=``,xe=null,q=null,Se=null,J=!1,Ce={coincident:!1,edges:!1,chords:!1},Y=null,we=0,Te=()=>{let e=Y?.stages??[];R?.setStage(we>0?e[we-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(w(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(w(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=D[e],i=X(t,n,t=>{let n=k===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),f(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(w(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!he)return;let e=je(V);he.disabled=e===`none`||e===ve},Ne=()=>{xe&&(xe.disabled=!N)};async function Pe(){if(r.preview)return Fe();let e=await I.get(n);if(L)return;if(!e){M.hidden=!0,l.replaceChildren(g(`Map not found.`));return}B=e,a.textContent=B.name||`Map`,a.title=a.textContent,P.setSelectedMap(n);let s=B.map;R=new F(p,s),R.hintRightInset=()=>_.offsetWidth?_.offsetWidth+8:0,R.setTrajectory(s.trajectory??null),R.setMesh(B.mesh??null),R.start(),m.textContent=`${s.ledCount} LEDs · rms ${(B.rmsReprojPx||0).toFixed(1)} px · ${new Date(B.updatedAt).toLocaleDateString()}`+(h(s)?` · ${o}`:``),_.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{R&&(R.showTrajectory=e)})),D.mesh.content.append(be(n,B.mesh??null,e=>R?.setMesh(e))),G=Le({mapId:n,map:()=>B.map,topology:()=>V??B?.topology??null,view:()=>R,screenEl:l,stage:v,initial:B.groups??null,onLayout:()=>ze()}),D.groups.content.append(G.el),x.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),E.append(X(`download`,`Export`,()=>{B&&Re(B,V??B.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let c=B.map.leds.length===0;E.append(ke(X(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),c?`This map has no solved LEDs to register a new scan to.`:null)),ce()&&E.append(ke(X(`alert`,`Bundle`,()=>void ut()),B.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(E,B.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(i(n))),B.topology&&B.topology.segments.length>0&&(V=d(B.topology),R.setTopology(V)),ve=je(B.topology??null),st(),r.topologyOpen?He(`topo`):r.groupsOpen&&He(`groups`)}function Fe(){if(B=oe(),B===null){M.hidden=!0,l.replaceChildren(g(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=B.map;R=new F(p,e),R.hintRightInset=()=>_.offsetWidth?_.offsetWidth+8:0,R.setTrajectory(e.trajectory??null),R.start();let n=ie.lastPulled()?.info;m.textContent=`${e.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),_.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e))),B.topology&&B.topology.segments.length>0&&(V=d(B.topology),R.setTopology(V));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=h(e);r.textContent=i?o:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=O({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let e=P.client;if(!e?.isConnected){f(`No device connected`,{error:!0}),a.disabled=!1;return}ie.save(e).then(e=>{f(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{a.disabled=!1,f(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(x.append(X(`download`,`Export`,()=>{B&&Re(B,V??null)})),i){M.prepend(g(r));return}Ie(x,`Calibrate`,()=>void ae(e=>t.navigate(e))),M.prepend(g(r,a))}function Ie(t,n,r){if(L)return;let i=X(`camera`,n,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,o,s=0;function c(){let n=P.client,r=n?.isConnected&&ne(n.welcome)?n:null,c=r?.welcome?.sessionId;if(r===a&&c===o)return;a=r,o=c;let l=++s,u=e=>{e!==void 0&&(i.disabled=e!==`ready`,e===`none`?i.remove():i.parentNode||t.append(i))};if(i.disabled=!0,!r){i.remove();return}let d=e(r);d===void 0&&i.remove(),u(d),ee(r).then(e=>{l===s&&u(e)})}let l=P.subscribe(c);z=()=>{s++,l()},c()}function Z(e,t){R&&(R[e]=t)}let Re=async(e,t)=>{let r=(await I.get(n).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:r})};function ze(){let e=k?D[k].content.offsetHeight:0;j.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){C.position(k?D[k].tool:null)}function Ve(){for(let[e,t]of[[b,x],[T,E]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=k?D[k]:null,n=e?D[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(D)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),l.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),ze(),Be(),e===`topo`&&V===null&&ct()}let Ue=!1;function We(){N=!0,Me(),Ne()}function Q(e){if(B===null)return;let t=K(B.map,V??void 0,e);B.map=t.map,t.topology&&(V=t.topology),R?.update(B.map),V&&R?.setTopology(V),We()}function Ge(e){if(B===null)return;let t=Ke(),n=B.map,r=V??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=K(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(B.map=n,r&&(V=r),R?.update(B.map),V&&R?.setTopology(V),We())}function Ke(){let e=B?de(B.map):null;return e?e.centroid:[0,0,0]}function qe(){if(B===null)return;let e=me(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),f(`Centered on origin`)}function Je(){if(B===null)return;let e=fe(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),f(`Scaled to unit box`)}async function Ye(){let e=await I.get(n);e&&(B=e,V=e.topology&&e.topology.segments.length>0?e.topology:null,R?.update(B.map),R?.setTopology(V),N=!1,Me(),Ne(),f(`Reverted edits`))}async function Xe(){B===null||!N||(await I.setMap(n,B.map,V??void 0),N=!1,Ne(),ve=je(V),Me(),f(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=O({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));xe=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),xe),D.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=Y;$.textContent=ye(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${_e(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=D.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=u({label:`Cleanup`,min:0,max:1,step:.02,value:re,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{re=e,ct()}});e.append(n.el),q=n.el,Se=n.input;let r=Ae(`Fine-tune`,U),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=U?``:`none`;let a=()=>{q?.classList.toggle(`k-slider--disabled`,U),Se&&(Se.disabled=U)};a(),r.addEventListener(`click`,()=>{U=!U,i.style.display=U?``:`none`,r.classList.toggle(`topo-disclosure--open`,U),r.setAttribute(`aria-expanded`,String(U)),a()});let o=(e,t,n,r,a)=>{i.append(u({label:t,min:n,max:r,step:a,value:W[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{W[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=Ae(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ee(e,!1,e=>{Ce[t]=e,R?.setDebugOverlay(Y,Ce)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=u({label:`Stage`,min:0,max:p.length,step:1,value:we,format:m,onInput:e=>{we=e,Te()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Ee(`Diagnostics`,J,e=>{J=e,g(),e?ct():(Y=null,we=0,h.input.value=`0`,h.setValueText(m(0)),R?.setStage(null),R?.setDebugOverlay(null,Ce),ot())});l.append(_,d,h.el,$,it,at),e.append(s,l),ot(),he=O({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(he),e.append(v),Me()}async function ct(e=!1){if(B===null||R===null)return;let t=B.map,n=e||U?{...W}:et(re,W);J&&(n.debug=!0),H?.abort();let r=new AbortController;H=r;let i=window.setTimeout(()=>{H===r&&(rt.style.display=``)},300);try{let e=await s(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,V=d(e),R.setTopology(V),Y=J?e.debug??null:null,R.setDebugOverlay(Y,Ce),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||f(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{H===r&&(H=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(V===null||V.segments.length===0){f(`No topology to save`,{error:!0});return}await I.setTopology(n,V),B&&(B.topology=V),ve=je(V),Me(),f(`Topology saved`)}async function ut(){if(!B)return;let e=await I.getObservations(n);if(!e){f(`This map kept no capture data`,{error:!0});return}let t=le({name:B.name,map:B.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:te.version??null,gitCommit:te.gitCommit,gitDirty:te.gitDirty},solver:{version:null,wasmSha256:null},device:se()}),r=await ue.save(t);f(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=P.client;if(e===null||!e.isConnected){f(`No device connected`,{error:!0}),ge();return}if(B!==null){if(h(B.map)){f(S,{error:!0,ms:9e3});return}try{await e.submitMap(B.map),V&&V.segments.length>0&&await e.submitTopology(V);let t=(await I.get(n))?.groups??null,r=pe();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:B.map.mapId},B.map.ledCount),f(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):f(`Sent to device`)}catch(e){f(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:l,title:a,details:M,onMount:()=>{A=new ResizeObserver(()=>{Ve(),k&&(ze(),Be())}),A.observe(b),A.observe(x),r.preview||(A.observe(T),A.observe(E)),Pe()},onUnmount:()=>{L=!0,A?.disconnect(),z?.(),H?.abort(),G?.dispose(),R?.stop(),R=null}}}export{nt as MapDetailScreen};