import{Al as e,An as t,Bn as n,Bt as r,Cl as i,Dn as a,Fn as o,Gi as s,Hi as c,Ii as l,Il as u,In as d,Li as f,Ln as p,Mn as m,Nl as h,Nn as g,Ol as _,On as v,Pi as y,Pn as b,Q as x,Ri as S,Rn as C,Ro as w,Sl as T,Tn as E,Ui as D,Ul as O,Vi as k,Vt as A,Z as j,Zn as M,jn as N,jr as P,kn as F,mr as I,sf as L,wl as R,zl as z,zn as ee}from"./app-startup-oS18t3Pn.js";import{a as B,c as V,i as te,l as ne,n as re,o as ie,r as H,s as ae,t as U}from"./ledGroups-DAPETH7V.js";import{o as oe,r as se,s as ce}from"./deviceMapCard-BKGYD-xR.js";import{a as le,m as ue,p as de,t as fe}from"./debugMode-BqGmx8eS.js";import{t as W}from"./saveFile-CHdo0iew.js";import{n as G,t as pe}from"./mapNotOnLamp-B1HFwtKa.js";import{a as me,i as he,n as ge,o as _e,s as ve}from"./groupDevice-CTT_gepT.js";import{r as ye}from"./deviceSheet-D1UrYoxi.js";function be(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function xe(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Se(e){let t=e.coincident.length,n=xe(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${be(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function Ce(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(T({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),T({label:`Save mesh`,onClick:()=>{E.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>z(String(e),{error:!0}))}}),T({label:`Remove mesh`,variant:`danger`,onClick:()=>{E.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>z(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){z(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=I(new Uint8Array(t),e.name),d(),u()}).catch(e=>z(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var K=!1;function q(){if(K||typeof document>`u`)return;K=!0;let e=document.createElement(`style`);e.textContent=we,document.head.appendChild(e)}var we=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Te=Array.from({length:12},(e,t)=>U(t));function Ee(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(b(n,r))return`A group can't go inside itself.`;if(C(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=C(e.groups,r,n);return De({...e,groups:i},t,n)}return v(e.groups).includes(n)?`There's already a group called '${n}'.`:De({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function De(e,t,n){let r=ne(e,Math.max(1,t)).filter(e=>(e.path===void 0||b(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Oe(t){q();let n=!1,r=e(t.title,{onClose:()=>{n||t.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,t.step){let e=document.createElement(`p`);e.className=`gsheet-step`,e.textContent=t.step,i.append(e)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=t.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),a.append(o,s,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let d=document.createElement(`span`);d.textContent=`Inside`;let f=document.createElement(`select`),p=document.createElement(`option`);p.value=``,p.textContent=`Top level`,f.append(p);for(let e of v(t.doc.groups)){if(t.moving!==void 0&&b(e,t.moving)||e.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=e,n.textContent=e,f.append(n)}f.value=t.initialParent??``,u.append(d,f),i.append(a,u);let m=t.initialColor??Te[0],h=null;t.showColor!==!1&&(h=ke(m,e=>m=e).el,i.append(h));let g=T({label:t.confirmLabel,variant:`primary`,block:!0}),_=document.createElement(`div`);_.className=`gsheet-btns`,_.append(g),t.onBack&&_.append(T({label:t.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,r.close(),t.onBack?.()}})),i.append(_),r.body.append(i);let y=()=>{let e=V(s.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},S=()=>{let e=y(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${e}`:``;let r=n?Ee(t.doc,t.ledCount,e,t.moving):null;l.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),g.disabled=!n||r!==null};return s.addEventListener(`input`,S),f.addEventListener(`change`,S),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!g.disabled&&g.click()}),g.addEventListener(`click`,()=>{let e=y();Ee(t.doc,t.ledCount,e,t.moving)===null&&(n=!0,r.close(),t.onConfirm(e,m))}),S(),x()||requestAnimationFrame(()=>s.focus()),{close:r.close}}function ke(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Te){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=j({value:l(a),title:`Group colour`,display:M,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function Y(t,n,r){q();let i=e(t),a=document.createElement(`div`);a.className=`gsheet`;let o=n;a.append(ke(n,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(T({label:`Use this colour`,block:!0,onClick:()=>{i.close(),r(o)}})),a.append(s),i.body.append(a)}function Ae(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(t,n,r,i,a=Ae(t,n,r)){q();let o=e(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let c=document.createElement(`p`);c.className=`gsheet-msg`,c.style.margin=`0`,c.textContent=a;let l=document.createElement(`p`);l.className=`gsheet-note`,l.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(T({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),T({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(c,l,u),o.body.append(s)}function je(t,n,r){q();let i=e(n?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,t-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let c=(e,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=e;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,t-1)),a.value=String(n),r.append(i,a),s.append(r),a},l=c(`From LED`,0),u=c(`To LED`,Math.max(0,t-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(T({label:n?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),r(Number(l.value),Number(u.value))}})),a.append(o,s,d),i.body.append(a)}function Me(t,n,r){q();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(O(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(x()){let r=e(t),a=document.createElement(`div`);a.className=`gsheet gmenu-list`,a.style.gap=`var(--sp-2)`;for(let e of n){let t=i(e,r.close);t.style.minHeight=`48px`,a.append(t)}r.body.append(a);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,t);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of n)a.append(i(e,s));document.body.append(a);let c=r.getBoundingClientRect(),l=a.offsetWidth,u=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,a.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function Ne(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Pe(t){q();let n=e(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${t.next.groups.length} group${t.next.groups.length===1?``:`s`} to ${t.deviceName}.`;let a=m(t.before??[],t.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Ne(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),t.before===null&&t.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=T({label:`Send`,icon:`map-to-device`,block:!0}),h=T({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,t.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(p,h),r.append(i,o,d,f,g),n.body.append(r)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Fe(e){q();let t=e.map.leds.map(e=>e.id),r=new Set(e.initial??[]),i=new Set(e.locked??[]),a=`lasso`,o=!1,s=!0,c=e.topology?.associations??[],l=document.createElement(`div`);l.className=`gsel`;let u=document.createElement(`div`);u.className=`gsel-top`;let d=document.createElement(`button`);d.type=`button`,d.className=`k-btn k-btn--quiet gsel-cancel`,d.append(O(`close`));let f=document.createElement(`span`);f.textContent=`Cancel`,d.append(f);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),m.append(h,_),u.append(d,m);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(O(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of Z){let t=y(e.label,e.icon,()=>I(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&c.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let w=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{o=t,R()}),n},T=w(`Add`,!1),E=w(`Remove`,!0);C.append(T,E);let D=y(`Invert`,`invert`,()=>{r=g(r,t),R()});D.title=`Invert (I)`;let k=y(`Clear`,`eraser`,()=>{r=new Set,R()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...r].sort((e,t)=>e-t);te(),e.onNext(t)}),S.append(C,D,k,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(O(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{s=!s,R()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),v.append(b,S,j),l.append(u,v);function I(t){if(t===`segment`&&c.length===0){z(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){je(e.map.ledCount,o,(t,n)=>{r=F(r,p(t,n,e.map.ledCount),o?`remove`:`add`),R()});return}a=t,R()}let L=(e,t)=>{if(a===`segment`){let t=e[0];if(t===void 0)return;r=F(r,n(c,t),o?`remove`:`add`)}else r=t===`toggle`?F(r,e,`toggle`):F(r,e,o||t===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of x){let n=e===a;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}T.setAttribute(`aria-checked`,String(!o)),E.setAttribute(`aria-checked`,String(o)),M.setAttribute(`aria-pressed`,String(s)),M.setAttribute(`aria-checked`,String(s));let t=a===`lasso`||a===`box`?a:`tap`;e.view.setSelectionTool(t,L),e.view.selectionNearestSide=s,e.view.setSelectedLeds(r),e.view.setLockedLeds(i.size?i:null);let n=r.size,c=ee(r);_.textContent=`${n} LED${n===1?``:`s`}`+(c>1?` · ${c} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&n===0}let B=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ne();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)D.click();else{let e=Z.find(e=>e.key===n);e&&I(e.id)}},V=!0;function te(){V&&(V=!1,document.removeEventListener(`keydown`,B),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),l.remove())}function ne(){te(),e.onCancel()}return d.addEventListener(`click`,ne),e.screenEl.classList.add(`detail--selecting`),e.stage.append(l),document.addEventListener(`keydown`,B),R(),{close:te,ids:()=>[...r].sort((e,t)=>e-t),el:l}}function Ie(e,t,n=v(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return U(i<0?0:i)}function Le(e,t,n,r){let i=v(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Ie(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=H(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Ie(e,r,i)),a.set(r,o)),o})}var Q=e=>JSON.stringify(B(e).groups);function Re(e){q();let n=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=r,a=Q(r),c=ae(r,n()),l=null,u=!1,f=null,p=null,m=document.createElement(`div`);m.className=`grp-panel`;let h=document.createElement(`div`);h.className=`grp-head`;let g=document.createElement(`div`),y=document.createElement(`div`);y.className=`grp-head-title`,y.textContent=`Groups`;let b=document.createElement(`div`);b.className=`grp-head-meta`,g.append(y,b);let x=_(`more`,{title:`More`,onClick:()=>Me(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ne();if(r.groups.length===0)return;let t=v(r.groups).length;X(``,0,e,()=>L({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],x)});h.append(g,x);let S=document.createElement(`div`);S.className=`grp-banner`,S.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let A=document.createElement(`div`);A.className=`grp-footer`;let j=T({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ce()}),M=T({label:`Save`,icon:`save`,onClick:()=>void pe()});A.append(j,M);let F=T({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});F.classList.add(`grp-send`),F.style.display=`none`;let I=document.createElement(`p`);I.className=`gsheet-note`,I.style.display=`none`,m.append(h,S,D,O,A,F,I);function L(e,t=!0){r=e,c=ae(r,n()),(!t||l!==null&&!c.byPath.has(l))&&(l=null),V()}function R(){let t=e.view();if(t){if(!u){t.setGroupColors(null);return}t.setGroupColors(Le(r,c,e.map(),l))}}function V(){let t=v(r.groups);b.textContent=r.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${ne()} of ${n()} LEDs grouped`,D.innerHTML=``;for(let e of t)D.append(H(e,t));if(D.style.display=t.length?``:`none`,O.style.display=t.length?`none`:``,!t.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}M.disabled=Q(r)===a,R(),e.onLayout()}function ne(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function H(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(l===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(N(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=c.byPath.get(e),s=a?a.members.length:0,u=i?ie(i.ranges):[],d=a?a.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${e}`,f.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=J(Ie(r,e,t)),f.append(p),f.addEventListener(`click`,()=>fe(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(l===e));let h=document.createElement(`span`);h.className=`grp-name`+(i?``:` grp-name--implicit`),h.textContent=o(e);let g=document.createElement(`span`);g.className=`grp-count`;let v=ee(u);g.textContent=`${s} LED${s===1?``:`s`}`+(d?` · ${d} subgroup${d===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),m.append(h,g),m.addEventListener(`click`,()=>{l=l===e?null:e,V()});let y=_(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Me(e,oe(e),y)),n.append(f,m,y),n}function oe(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ue(e)},{label:`Rename`,icon:`tag`,onClick:()=>de(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ce(e)},{label:`Move under…`,icon:`folder`,onClick:()=>de(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>fe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>W(e)}]}function se(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function ce(e=``){G({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>le(t,e)})}function le(e,t){let i=v(r.groups);Oe({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:n(),initialParent:t,initialColor:U(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>G({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>le(e,t)}),onConfirm:(t,n)=>{let i=te({...r,groups:[...r.groups,{path:t,ranges:re(e),color:n}]});l=t,L(i),z(`Group '${t}' created: ${e.length} LEDs`)}})}function ue(e){let t=r.groups.find(t=>t.path===e),n=t?ie(t.ranges):[],i=new Set(n),a=c.byPath.get(e)?.members??new Uint32Array;G({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{L({...r,groups:se(e,{ranges:re(t)})}),l=e,V()}})}function de(e,t){Oe({title:t,doc:r,ledCount:n(),initialName:o(e),initialParent:d(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=C(r.groups,e,t);n!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),L({...r,groups:n}))}})}function fe(e){Y(`Colour of ${e}`,Ie(r,e),t=>L({...r,groups:se(e,{color:t})}))}function W(e){let n=v(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,n,c.byPath.get(e)?.members.length??0,()=>{L({...r,groups:t(r.groups,e)},!1),z(`Deleted '${e}'`)})}function G(t){let n=e.view();if(!n)return;f?.close();let r=l;l=null,R(),f=Fe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{f=null,t.onNext(e)},onCancel:()=>{f=null,l=r,V()}})}async function pe(){let t=B({...r,mapId:e.map().mapId});await E.setGroups(e.mapId,t.groups.length?t:null),i=t,a=Q(r),V(),z(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let me=ge();function he(){let t=P.client;if(!t?.isConnected){z(`No device connected`,{error:!0});return}if(s(e.map())){z(k,{error:!0});return}let i=B({...r,mapId:e.map().mapId});if(p&&p.mapId!==i.mapId){z(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Pe({deviceName:t.welcome?.deviceName||`the device`,before:p?.groups?.groups??(p&&p.groupsHash===0?[]:null),deviceHasGroups:(p?.groupsHash??0)!==0,next:i,send:async()=>{Q(r)!==a&&await pe();let e=await me.send(t,i,n());return p=await me.read(t).catch(()=>p),ve(),e}})}function _e(){let t=P.client;if(F.style.display=`none`,I.style.display=`none`,!t?.isConnected){p=null,ve();return}if(!me.supported(t)){I.style.display=``,I.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}F.style.display=``,me.read(t).then(e=>{p=e,ve()}).catch(()=>{p=null,ve()}),e.onLayout()}function ve(){S.innerHTML=``;let t=B({...i,mapId:e.map().mapId}),n=t.groups.length?w(t):0,r=p!==null&&p.mapId===t.mapId&&p.groupsHash!==n;if(S.style.display=r?``:`none`,r&&p){let n=p,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(T({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=P.client;t?.isConnected&&me.pull(t).then(async t=>{p=t,L({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await pe(),ve()}).catch(e=>z(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),T({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),S.append(i,o)}e.onLayout()}return V(),{el:m,activate:()=>{u=!0,R(),_e()},deactivate:()=>{u=!1,l=null,f?.close(),f=null,V()},newGroup:()=>ce(),dirty:()=>Q(r)!==a,dispose:()=>{f?.close(),f=null}}}var ze=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Be(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ve(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function He(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Ue(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function We(e,t={}){let n=Be(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ge(t.groups??null,n),d=Ve(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=He(s[p-1],s[p])),f.push({index:p,xyz:Ue(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ge(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=ae(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function $(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ke(e,t={}){let n=[ze.join(`,`)];for(let r of We(e,t))n.push([r.index,$(r.xyz[0],5),$(r.xyz[1],5),$(r.xyz[2],5),+!!r.mapped,$(r.confidence,3),r.channel,r.channelIndex,r.segment,$(r.arclength,5),$(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function qe(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Je(e,t={}){let n=We(e,{...t,up:`y`}),r=Ve(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number($(e.xyz[0],5)),y:Number($(e.xyz[1],5)),z:Number($(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:qe(o)}};return JSON.stringify(c,null,2)}function Ye(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Xe=!1;function Ze(){if(Xe||typeof document>`u`)return;Xe=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Qe(e){let t=P.client;if(!t?.isConnected)return null;try{return Ve(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function $e(t){Ze();let{name:n,map:r,topology:i}=t,a=e(`Export map`,{desktop:`details`}),o=Be(r),s=null,c=`y`,l=()=>{let e=We(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=R({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=R({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,t,r)=>{try{W(r(),Ye(n,e),t)}catch(e){z(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(T({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>Ke(r,{topology:i,channels:s,up:c,groups:t.groups??null}))}),T({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Je(r,{name:n,topology:i,channels:s}))})),a.body.append(u,g),Qe(o).then(e=>{e&&(s=e,l())})}var et={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function tt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function nt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function rt(e,t,n={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=n.preview?`Device map`:n.topologyOpen?`Topology`:n.groupsOpen?`Groups`:`Map`;let d=document.createElement(`div`);d.className=`screen screen--detail`;let p=document.createElement(`canvas`);p.className=`detail-canvas`,p.width=640,p.height=420;let m=document.createElement(`div`);m.className=`detail-meta metric`;let g=document.createElement(`div`);g.className=`detail-viewtoggles`;let _=document.createElement(`div`);_.className=`detail-stage`,_.append(p,g,m);let v=document.createElement(`div`);v.className=`detail-dock`;let b=document.createElement(`div`);b.className=`detail-toolrow`,b.addEventListener(`scroll`,qe,{passive:!0});let x=document.createElement(`div`);x.className=`detail-tools`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,n.preview?`Map actions`:`Map editor tools`);let C=u();n.preview||x.append(C.el),b.append(x);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,qe,{passive:!0});let k=n.preview?x:document.createElement(`div`);n.preview||(k.className=`detail-tools detail-actions`,k.setAttribute(`role`,`group`),k.setAttribute(`aria-label`,`Map actions`),w.append(k));let j={xform:nt(`xform`,`detail-xform`),topo:nt(`topo`),groups:nt(`groups`,`detail-groups`),mesh:nt(`mesh`)},M=null,N=null,F=document.createElement(`div`);F.className=`detail-panelregion`,F.append(j.xform.el,j.topo.el,j.groups.el,j.mesh.el),n.preview||v.append(F),v.append(b),n.preview||v.append(w);let I=document.createElement(`div`);I.className=`detail-controls`,I.append(v);let R=document.createElement(`div`);R.className=`detail-unsent`,R.setAttribute(`role`,`status`),R.hidden=!0;let ee=document.createElement(`p`),B=T({label:`Send again`,onClick:()=>void bt()});R.append(ee,B),d.append(_,R,I);let V=!1,te=[],ne=null,re=!1,ie=!1,H=null,ae,U=null,W=null,xe=null,K=!1,q=.5,we={...et},J=null,Te=null,Ee=``,De=null,Oe=null,ke=null,Y=!1,Ae={coincident:!1,edges:!1,chords:!1},X=null,je=0,Me=()=>{let e=X?.stages??[];H?.setStage(je>0?e[je-1]??null:null)},Ne=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Pe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(O(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},Z=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(O(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Fe=(e,t,n)=>{let r=j[e],i=Z(t,n,t=>{let n=M===e?null:e;Je(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ie=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),z(t)},{capture:!0}),e),Le=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(O(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Q=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},ze=()=>{if(!Te)return;let e=Q(W);Te.disabled=e===`none`||e===Ee},Be=()=>{De&&(De.disabled=!re)};async function Ve(){if(n.preview)return He();let r=await E.get(t);if(ie)return;if(!r){I.hidden=!0,d.replaceChildren(i(`Map not found.`));return}U=r,yt(),o.textContent=U.name||`Map`,o.title=o.textContent,P.setSelectedMap(t);let c=U.map;H=new a(p,c),H.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,H.setTrajectory(c.trajectory??null),H.setMesh(U.mesh??null),H.start(),m.textContent=`${c.ledCount} LEDs · rms ${(U.rmsReprojPx||0).toFixed(1)} px · ${new Date(U.updatedAt).toLocaleDateString()}`+(s(c)?` · ${D}`:``),g.append(Pe(`grid`,`Grid`,H.showGrid,e=>We(`showGrid`,e)),Pe(`triad`,`World triad`,H.showTriad,e=>We(`showTriad`,e)),Pe(`camera-path`,`Camera path`,!1,e=>{H&&(H.showTrajectory=e)})),j.mesh.content.append(Ce(t,U.mesh??null,e=>H?.setMesh(e))),J=Re({mapId:t,map:()=>U.map,topology:()=>W??U?.topology??null,view:()=>H,screenEl:d,stage:_,initial:U.groups??null,onLayout:()=>$()}),j.groups.content.append(J.el),x.append(Fe(`xform`,`move`,`Transform`),Fe(`topo`,`tree`,`Topology`),Fe(`groups`,`groups`,`Groups`),Fe(`mesh`,`cube`,`Digital twin`)),k.append(Z(`download`,`Export`,()=>{U&&Ge(U,W??U.topology??null)}),Z(`map-to-device`,`Push`,()=>void bt()));let l=U.map.leds.length===0;k.append(Ie(Z(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),l?`This map has no solved LEDs to register a new scan to.`:null)),fe()&&k.append(Ie(Z(`alert`,`Bundle`,()=>void vt()),U.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ue(k,U.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(y(t))),U.topology&&U.topology.segments.length>0&&(W=A(U.topology),H.setTopology(W)),Ee=Q(U.topology??null),ht(),n.topologyOpen?Je(`topo`):n.groupsOpen&&Je(`groups`)}function He(){if(U=ce(),U===null){I.hidden=!0,d.replaceChildren(i(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=U.map;H=new a(p,t),H.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,H.setTrajectory(t.trajectory??null),H.start();let n=oe.lastPulled()?.info;m.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),g.append(Pe(`grid`,`Grid`,H.showGrid,e=>We(`showGrid`,e)),Pe(`triad`,`World triad`,H.showTriad,e=>We(`showTriad`,e))),U.topology&&U.topology.segments.length>0&&(W=A(U.topology),H.setTopology(W));let r=document.createElement(`p`);r.className=`detail-preview-note`;let o=s(t);r.textContent=o?D:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let c=T({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{c.disabled=!0;let t=P.client;if(!t?.isConnected){z(`No device connected`,{error:!0}),c.disabled=!1;return}oe.save(t).then(t=>{z(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{c.disabled=!1,z(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(x.append(Z(`download`,`Export`,()=>{U&&Ge(U,W??null)})),o){I.prepend(i(r));return}Ue(x,`Calibrate`,()=>void se(t=>e.navigate(t))),I.prepend(i(r,c))}function Ue(e,t,n){if(ie)return;let r=Z(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=P.client,n=t?.isConnected&&f(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=S(n);d===void 0&&r.remove(),u(d),l(n).then(e=>{c===o&&u(e)})}let c=P.subscribe(s);ae=()=>{o++,c()},s()}function We(e,t){H&&(H[e]=t)}let Ge=async(e,n)=>{let r=(await E.get(t).catch(()=>void 0))?.groups??e.groups??null;$e({name:e.name,map:e.map,topology:n,groups:r})};function $(){let e=M?j[M].content.offsetHeight:0;F.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Ke(){C.position(M?j[M].tool:null)}function qe(){for(let[e,t]of[[b,x],[w,k]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Je(e){let t=M?j[M]:null,n=e?j[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),M=e,e===`xform`&&!Ye&&(ct(),Ye=!0);for(let e of Object.values(j)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&N?.unobserve(t.content),n&&N?.observe(n.content),d.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?J?.activate():J?.deactivate(),$(),Ke(),e===`topo`&&W===null&&gt()}let Ye=!1;function Xe(){re=!0,ze(),Be()}function Ze(e){if(U===null)return;let t=ve(U.map,W??void 0,e);U.map=t.map,t.topology&&(W=t.topology),H?.update(U.map),W&&H?.setTopology(W),Xe()}function Qe(e){if(U===null)return;let t=rt(),n=U.map,r=W??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ve(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(U.map=n,r&&(W=r),H?.update(U.map),W&&H?.setTopology(W),Xe())}function rt(){let e=U?me(U.map):null;return e?e.centroid:[0,0,0]}function it(){if(U===null)return;let e=_e(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),H?.update(U.map),W&&H?.setTopology(W),Xe(),z(`Centered on origin`)}function at(){if(U===null)return;let e=he(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),H?.update(U.map),W&&H?.setTopology(W),Xe(),z(`Scaled to unit box`)}async function ot(){let e=await E.get(t);e&&(U=e,W=e.topology&&e.topology.segments.length>0?e.topology:null,H?.update(U.map),H?.setTopology(W),re=!1,ze(),Be(),z(`Reverted edits`))}async function st(){U===null||!re||(await E.setMap(t,U.map,W??void 0),re=!1,Be(),Ee=Q(W),ze(),z(`Transform saved`))}function ct(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=T({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ze({translate:e})),n=e(`Rotate`,0,e=>Qe(e)),r=e(`Scale`,1,e=>Ze({scale:e,pivot:rt()}));De=Z(`save`,`Save`,()=>void st());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Z(`center`,`Center`,it),Z(`autoscale`,`Autoscale`,at),Z(`reset`,`Reset`,()=>void ot()),De),j.xform.content.append(t,n,r,i),Be()}let lt=document.createElement(`div`);lt.className=`topo-summary metric`;let ut=document.createElement(`div`);ut.className=`topo-progress`,ut.style.display=`none`;let dt=document.createElement(`div`);dt.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!Y){dt.textContent=``,dt.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(X===null){dt.textContent=`Diagnostics on — extracting…`,dt.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=X;dt.textContent=Se(e),dt.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${be(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=j.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,lt);let n=h({label:`Cleanup`,min:0,max:1,step:.02,value:q,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{q=e,gt()}});e.append(n.el),Oe=n.el,ke=n.input;let r=Le(`Fine-tune`,K),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=K?``:`none`;let a=()=>{Oe?.classList.toggle(`k-slider--disabled`,K),ke&&(ke.disabled=K)};a(),r.addEventListener(`click`,()=>{K=!K,i.style.display=K?``:`none`,r.classList.toggle(`topo-disclosure--open`,K),r.setAttribute(`aria-expanded`,String(K)),a()});let o=(e,t,n,r,a)=>{i.append(h({label:t,min:n,max:r,step:a,value:we[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{we[e]=t,gt(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,ut);let s=Le(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Ne(e,!1,e=>{Ae[t]=e,H?.setDebugOverlay(X,Ae)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:X?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=h({label:`Stage`,min:0,max:f.length,step:1,value:je,format:p,onInput:e=>{je=e,Me()}});m.el.classList.add(`topo-debug-stage`);let g=()=>{u.classList.toggle(`topo-debug-layers--off`,!Y),m.el.classList.toggle(`topo-debug-layers--off`,!Y)};g();let _=Ne(`Diagnostics`,Y,e=>{Y=e,g(),e?gt():(X=null,je=0,m.input.value=`0`,m.setValueText(p(0)),H?.setStage(null),H?.setDebugOverlay(null,Ae),mt())});l.append(_,u,m.el,dt,ft,pt),e.append(s,l),mt(),Te=T({label:`Save`,icon:`save`,onClick:()=>void _t()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(Te),e.append(v),ze()}async function gt(e=!1){if(U===null||H===null)return;let t=U.map,n=e||K?{...we}:tt(q,we);Y&&(n.debug=!0),xe?.abort();let i=new AbortController;xe=i;let a=window.setTimeout(()=>{xe===i&&(ut.style.display=``)},300);try{let e=await r(t,n,{signal:i.signal,onProgress:e=>ut.textContent=`Extracting… ${Math.round(e*100)}%`});if(i.signal.aborted)return;e.mapId=t.mapId,W=A(e),H.setTopology(W),X=Y?e.debug??null:null,H.setDebugOverlay(X,Ae),Me(),mt(),ze();let a=e.segments.reduce((e,t)=>e+t.polyline.length,0),o=e.segments.reduce((e,t)=>e+t.length,0);lt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${a} verts · ${o.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||z(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{xe===i&&(xe=null,clearTimeout(a),ut.style.display=`none`)}}async function _t(){if(W===null||W.segments.length===0){z(`No topology to save`,{error:!0});return}await E.setTopology(t,W),U&&(U.topology=W),Ee=Q(W),ze(),z(`Topology saved`)}async function vt(){if(!U)return;let e=await E.getObservations(t);if(!e){z(`This map kept no capture data`,{error:!0});return}let n=de({name:U.name,map:U.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:L.version??null,gitCommit:L.gitCommit,gitDirty:L.gitDirty},solver:{version:null,wasmSha256:null},device:ue()}),r=await le.save(n);z(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}function yt(){if(ie)return;let e=n.preview||U===null?null:G.get(t);if(R.hidden=e===null,B.disabled=V,e===null)return;let r=V?`Sending the map to the lamp…`:`${pe} ${e.reason}`;ee.textContent!==r&&(ee.textContent=r);let i=P.client;!e.maybeThere||V||!i?.isConnected||ne===i.welcome||(ne=i.welcome,oe.probe(i).then(e=>{!ie&&`info`in e&&e.info.mapId===U?.map.mapId&&G.clear(t)}))}async function bt(){if(V)return;let e=P.client;if(e===null||!e.isConnected){z(`No device connected`,{error:!0}),ye();return}if(U!==null){if(s(U.map)){z(c,{error:!0,ms:9e3});return}V=!0,yt();try{let n=await G.trySend(e,U.map,G.get(t)?.maybeThere);if(G.record(t,n),n!==null)return;W&&W.segments.length>0&&await e.submitTopology(W);let r=(await E.get(t))?.groups??null,i=ge();r&&r.groups.length>0&&i.supported(e)?(await i.send(e,{...r,mapId:U.map.mapId},U.map.ledCount),z(`Sent to device with ${r.groups.length} LED group${r.groups.length===1?``:`s`}`)):z(`Sent to device`)}catch(e){z(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V=!1,yt()}}}return{el:d,title:o,details:I,onMount:()=>{N=new ResizeObserver(()=>{qe(),M&&($(),Ke())}),N.observe(b),N.observe(x),n.preview||(N.observe(w),N.observe(k)),n.preview||(te=[G.subscribe(yt),P.subscribe(yt)]),Ve()},onUnmount:()=>{ie=!0;for(let e of te)e();N?.disconnect(),ae?.(),xe?.abort(),J?.dispose(),H?.stop(),H=null}}}export{rt as MapDetailScreen};