import{$ as e,An as t,Cn as n,Dn as r,En as i,Ft as a,Gn as o,Ir as s,It as c,J as l,Lr as u,On as d,Pr as f,Rr as p,Sn as m,Tn as h,Un as g,W as _,Xo as v,Yo as y,Zo as b,bn as x,fs as S,gn as C,gs as w,hl as T,jn as E,kn as D,ls as O,os as k,q as A,rs as j,ts as M,vn as N,wn as P,xn as F,yn as I}from"./app-startup-BrsWJsA7.js";import{a as L,c as R,i as ee,l as z,n as B,o as V,r as H,s as U,t as W}from"./ledGroups-DAPETH7V.js";import{o as te,r as ne,s as re}from"./deviceMapCard-BgFvST_v.js";import{m as ie,o as ae,p as oe,r as se}from"./captureBundleStore-BEJDSRZc.js";import{a as ce,i as le,n as ue,o as de,s as fe}from"./groupDevice-Csu2CVrO.js";import{r as pe}from"./deviceSheet-oaHZmyUG.js";import{t as G}from"./saveFile-CHdo0iew.js";function me(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function he(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ge(e){let t=e.coincident.length,n=he(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${me(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function _e(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(y({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),y({label:`Save mesh`,onClick:()=>{C.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>S(String(e),{error:!0}))}}),y({label:`Remove mesh`,variant:`danger`,onClick:()=>{C.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>S(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){S(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=g(new Uint8Array(t),e.name),d(),u()}).catch(e=>S(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var ve=!1;function K(){if(ve||typeof document>`u`)return;ve=!0;let e=document.createElement(`style`);e.textContent=ye,document.head.appendChild(e)}var ye=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var J=Array.from({length:12},(e,t)=>W(t));function be(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(h(n,r))return`A group can't go inside itself.`;if(D(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=D(e.groups,r,n);return Y({...e,groups:i},t,n)}return I(e.groups).includes(n)?`There's already a group called '${n}'.`:Y({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Y(e,t,n){let r=z(e,Math.max(1,t)).filter(e=>(e.path===void 0||h(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function xe(e){K();let t=!1,n=j(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let u=document.createElement(`label`);u.className=`gsheet-field`;let d=document.createElement(`span`);d.textContent=`Inside`;let f=document.createElement(`select`),p=document.createElement(`option`);p.value=``,p.textContent=`Top level`,f.append(p);for(let t of I(e.doc.groups)){if(e.moving!==void 0&&h(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,f.append(n)}f.value=e.initialParent??``,u.append(d,f),r.append(i,u);let m=e.initialColor??J[0],g=null;e.showColor!==!1&&(g=Se(m,e=>m=e).el,r.append(g));let _=y({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(y({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(v),n.body.append(r);let b=()=>{let e=R(o.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},x=()=>{let t=b(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?be(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return o.addEventListener(`input`,x),f.addEventListener(`change`,x),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=b();be(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,m))}),x(),l()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function Se(t,n){let r=document.createElement(`div`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=`Colour`;let a=document.createElement(`div`);a.className=`gsheet-swatches`,a.setAttribute(`role`,`radiogroup`),a.setAttribute(`aria-label`,`Colour`);let o=t,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===o))};for(let e of J){let t=document.createElement(`button`);t.type=`button`,t.className=`gsheet-swatch`,t.setAttribute(`role`,`radio`),t.setAttribute(`aria-label`,q(e)),t.dataset.c=String(e),t.style.background=q(e),t.addEventListener(`click`,()=>{o=e,c(),n(e)}),s.push(t),a.append(t)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=A({value:u(o),title:`Group colour`,display:e,onInput:e=>{o=d(e),c(),n(o)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,l.append(f.el,p),c(),r.append(i,a,l),{el:r}}function Ce(e,t,n){K();let r=j(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Se(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(y({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function we(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(e,t,n,r,i=we(e,t,n)){K();let a=j(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(y({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),y({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Te(e,t,n){K();let r=j(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(y({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ee(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(w(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(l()){let n=j(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+u+8>innerHeight?Math.max(8,s.top-u-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function De(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Oe(e){K();let t=j(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=n(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=De(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=y({label:`Send`,icon:`map-to-device`,block:!0}),m=y({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),r.append(i,o,d,f,h),t.body.append(r)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function ke(e){K();let n=e.map.leds.map(e=>e.id),r=new Set(e.initial??[]),i=new Set(e.locked??[]),a=`lasso`,o=!1,s=!0,c=e.topology?.associations??[],l=document.createElement(`div`);l.className=`gsel`;let u=document.createElement(`div`);u.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(w(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),u.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(w(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},y=document.createElement(`div`);y.className=`gsel-row gsel-tools`;let b=new Map;for(let e of Z){let t=v(e.label,e.icon,()=>R(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&c.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),b.set(e.id,t),y.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let T=document.createElement(`div`);T.className=`gsel-seg`,T.setAttribute(`role`,`radiogroup`),T.setAttribute(`aria-label`,`Add or remove`),T.setAttribute(`data-layout-joined`,``);let D=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{o=t,z()}),n},O=D(`Add`,!1),k=D(`Remove`,!0);T.append(O,k);let A=v(`Invert`,`invert`,()=>{r=P(r,n),z()});A.title=`Invert (I)`;let j=v(`Clear`,`eraser`,()=>{r=new Set,z()}),M=document.createElement(`button`);M.type=`button`,M.className=`k-btn gsel-next`,M.textContent=e.nextLabel,M.title=`${e.nextLabel} (Enter)`,M.addEventListener(`click`,()=>{if(M.disabled)return;let t=[...r].sort((e,t)=>e-t);H(),e.onNext(t)}),C.append(T,A,j,M);let N=document.createElement(`div`);N.className=`gsel-opts`;let F=document.createElement(`button`);F.type=`button`,F.className=`gsel-near`,F.setAttribute(`role`,`switch`);let I=document.createElement(`span`);I.textContent=`Nearest side only`,F.append(w(`eye`),I),F.title=`Lasso and box take only the LEDs facing you`,F.addEventListener(`click`,()=>{s=!s,z()});let L=document.createElement(`span`);L.className=`gsel-hint`,L.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(F,L),_.append(y,C,N),l.append(u,_);function R(t){if(t===`segment`&&c.length===0){S(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Te(e.map.ledCount,o,(t,n)=>{r=x(r,d(t,n,e.map.ledCount),o?`remove`:`add`),z()});return}a=t,z()}let ee=(e,t)=>{if(a===`segment`){let t=e[0];if(t===void 0)return;r=x(r,E(c,t),o?`remove`:`add`)}else r=t===`toggle`?x(r,e,`toggle`):x(r,e,o||t===`remove`?`remove`:`add`);z()};function z(){for(let[e,t]of b){let n=e===a;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}O.setAttribute(`aria-checked`,String(!o)),k.setAttribute(`aria-checked`,String(o)),F.setAttribute(`aria-pressed`,String(s)),F.setAttribute(`aria-checked`,String(s));let n=a===`lasso`||a===`box`?a:`tap`;e.view.setSelectionTool(n,ee),e.view.selectionNearestSide=s,e.view.setSelectedLeds(r),e.view.setLockedLeds(i.size?i:null);let c=r.size,l=t(r);g.textContent=`${c} LED${c===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),M.disabled=(e.requireSome??!0)&&c===0}let B=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),U();else if(n===`enter`)e.preventDefault(),M.click();else if(n===`i`)A.click();else{let e=Z.find(e=>e.key===n);e&&R(e.id)}},V=!0;function H(){V&&(V=!1,document.removeEventListener(`keydown`,B),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),l.remove())}function U(){H(),e.onCancel()}return f.addEventListener(`click`,U),e.screenEl.classList.add(`detail--selecting`),e.stage.append(l),document.addEventListener(`keydown`,B),z(),{close:H,ids:()=>[...r].sort((e,t)=>e-t),el:l}}function Ae(e,t,n=I(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return W(i<0?0:i)}function je(e,t,n,r){let i=I(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Ae(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=H(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Ae(e,r,i)),a.set(r,o)),o})}var Me=e=>JSON.stringify(L(e).groups);function Ne(e){K();let n=()=>e.map().ledCount,a=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},s=a,c=Me(a),l=U(a,n()),u=null,d=!1,f=null,p=null,h=document.createElement(`div`);h.className=`grp-panel`;let g=document.createElement(`div`);g.className=`grp-head`;let v=document.createElement(`div`),b=document.createElement(`div`);b.className=`grp-head-title`,b.textContent=`Groups`;let x=document.createElement(`div`);x.className=`grp-head-meta`,v.append(b,x);let w=M(`more`,{title:`More`,onClick:()=>Ee(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=te();if(a.groups.length===0)return;let t=I(a.groups).length;X(``,0,e,()=>R({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],w)});g.append(v,w);let T=document.createElement(`div`);T.className=`grp-banner`,T.style.display=`none`;let E=document.createElement(`ul`);E.className=`grp-tree`,E.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let k=document.createElement(`div`);k.className=`grp-footer`;let A=y({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ae()}),j=y({label:`Save`,icon:`save`,onClick:()=>void pe()});k.append(A,j);let N=y({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>me()});N.classList.add(`grp-send`),N.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,h.append(g,T,E,O,k,N,P);function R(e,t=!0){a=e,l=U(a,n()),(!t||u!==null&&!l.byPath.has(u))&&(u=null),H()}function z(){let t=e.view();if(t){if(!d){t.setGroupColors(null);return}t.setGroupColors(je(a,l,e.map(),u))}}function H(){let t=I(a.groups);x.textContent=a.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${te()} of ${n()} LEDs grouped`,E.innerHTML=``;for(let e of t)E.append(ne(e,t));if(E.style.display=t.length?``:`none`,O.style.display=t.length?`none`:``,!t.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}j.disabled=Me(a)===c,z(),e.onLayout()}function te(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function ne(e,n){let r=document.createElement(`li`);r.className=`grp-row`+(u===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(m(e))),r.dataset.path=e;let o=a.groups.find(t=>t.path===e),s=l.byPath.get(e),c=s?s.members.length:0,d=o?V(o.ranges):[],f=s?s.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let h=document.createElement(`span`);h.className=`grp-swatch-dot`,h.style.background=q(Ae(a,e,n)),p.append(h),p.addEventListener(`click`,()=>le(e));let g=document.createElement(`button`);g.type=`button`,g.className=`grp-main`,g.setAttribute(`aria-pressed`,String(u===e));let _=document.createElement(`span`);_.className=`grp-name`+(o?``:` grp-name--implicit`),_.textContent=i(e);let v=document.createElement(`span`);v.className=`grp-count`;let y=t(d);v.textContent=`${c} LED${c===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(y>1?` · ${y} runs`:``),g.append(_,v),g.addEventListener(`click`,()=>{u=u===e?null:e,H()});let b=M(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>Ee(e,re(e),b)),r.append(p,g,b),r}function re(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>se(e)},{label:`Rename`,icon:`tag`,onClick:()=>ce(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ae(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ce(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>le(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ie(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function ae(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>oe(t,e)})}function oe(e,t){let r=I(a.groups);xe({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:n(),initialParent:t,initialColor:W(r.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>oe(e,t)}),onConfirm:(t,n)=>{let r=ee({...a,groups:[...a.groups,{path:t,ranges:B(e),color:n}]});u=t,R(r),S(`Group '${t}' created: ${e.length} LEDs`)}})}function se(e){let t=a.groups.find(t=>t.path===e),n=t?V(t.ranges):[],r=new Set(n),i=l.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{R({...a,groups:ie(e,{ranges:B(t)})}),u=e,H()}})}function ce(e,t){xe({title:t,doc:a,ledCount:n(),initialName:i(e),initialParent:r(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=D(a.groups,e,t);n!==null&&(u!==null&&(u===e||u.startsWith(e+`.`))&&(u=t+u.slice(e.length)),R({...a,groups:n}))}})}function le(e){Ce(`Colour of ${e}`,Ae(a,e),t=>R({...a,groups:ie(e,{color:t})}))}function de(e){let t=I(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,t,l.byPath.get(e)?.members.length??0,()=>{R({...a,groups:F(a.groups,e)},!1),S(`Deleted '${e}'`)})}function fe(t){let n=e.view();if(!n)return;f?.close();let r=u;u=null,z(),f=ke({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{f=null,t.onNext(e)},onCancel:()=>{f=null,u=r,H()}})}async function pe(){let t=L({...a,mapId:e.map().mapId});await C.setGroups(e.mapId,t.groups.length?t:null),s=t,c=Me(a),H(),S(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let G=ue();function me(){let t=o.client;if(!t?.isConnected){S(`No device connected`,{error:!0});return}let r=L({...a,mapId:e.map().mapId});if(p&&p.mapId!==r.mapId){S(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Oe({deviceName:t.welcome?.deviceName||`the device`,before:p?.groups?.groups??(p&&p.groupsHash===0?[]:null),deviceHasGroups:(p?.groupsHash??0)!==0,next:r,send:async()=>{Me(a)!==c&&await pe();let e=await G.send(t,r,n());return p=await G.read(t).catch(()=>p),ge(),e}})}function he(){let t=o.client;if(N.style.display=`none`,P.style.display=`none`,!t?.isConnected){p=null,ge();return}if(!G.supported(t)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}N.style.display=``,G.read(t).then(e=>{p=e,ge()}).catch(()=>{p=null,ge()}),e.onLayout()}function ge(){T.innerHTML=``;let t=L({...s,mapId:e.map().mapId}),n=t.groups.length?_(t):0,r=p!==null&&p.mapId===t.mapId&&p.groupsHash!==n;if(T.style.display=r?``:`none`,r&&p){let n=p,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(y({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=o.client;t?.isConnected&&G.pull(t).then(async t=>{p=t,R({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await pe(),ge()}).catch(e=>S(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),y({label:`Send mine`,icon:`map-to-device`,onClick:()=>me()})),T.append(i,s)}e.onLayout()}return H(),{el:h,activate:()=>{d=!0,z(),he()},deactivate:()=>{d=!1,u=null,f?.close(),f=null,H()},newGroup:()=>ae(),dirty:()=>Me(a)!==c,dispose:()=>{f?.close(),f=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=U(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=o.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:t,map:n,topology:r}=e,i=j(`Export map`,{desktop:`details`}),a=Fe(n),o=null,s=`y`,c=()=>{let e=ze(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=b({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=b({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let m=(e,n,r)=>{try{G(r(),We(t,e),n)}catch(e){S(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},h=document.createElement(`div`);h.className=`mapexport-actions`,h.append(y({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>m(`csv`,`text/csv`,()=>Ve(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),y({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>m(`lxf`,`application/json`,()=>Ue(n,{name:t,topology:r,channels:o}))})),i.body.append(l,h),qe(a).then(e=>{e&&(o=e,c())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,t,n={}){let r=document.createElement(`span`);r.className=`detail-title`,r.textContent=n.preview?`Device map`:n.topologyOpen?`Topology`:n.groupsOpen?`Groups`:`Map`;let i=document.createElement(`div`);i.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let d=document.createElement(`div`);d.className=`detail-meta metric`;let m=document.createElement(`div`);m.className=`detail-viewtoggles`;let h=document.createElement(`div`);h.className=`detail-stage`,h.append(l,m,d);let g=document.createElement(`div`);g.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Re,{passive:!0});let b=document.createElement(`div`);b.className=`detail-tools`,b.setAttribute(`role`,`group`),b.setAttribute(`aria-label`,n.preview?`Map actions`:`Map editor tools`);let x=O();n.preview||b.append(x.el),_.append(b);let E=document.createElement(`div`);E.className=`detail-toolrow detail-actionrow`,E.addEventListener(`scroll`,Re,{passive:!0});let D=n.preview?b:document.createElement(`div`);n.preview||(D.className=`detail-tools detail-actions`,D.setAttribute(`role`,`group`),D.setAttribute(`aria-label`,`Map actions`),E.append(D));let A={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},j=null,M=null,P=document.createElement(`div`);P.className=`detail-panelregion`,P.append(A.xform.el,A.topo.el,A.groups.el,A.mesh.el),n.preview||g.append(P),g.append(_),n.preview||g.append(E);let F=document.createElement(`div`);F.className=`detail-controls`,F.append(g),i.append(h,F);let I=!1,L=!1,R=null,ee,z=null,B=null,V=null,H=!1,U=.5,W={...Ye},G=null,he=null,ve=``,K=null,ye=null,q=null,J=!1,be={coincident:!1,edges:!1,chords:!1},Y=null,xe=0,Se=()=>{let e=Y?.stages??[];R?.setStage(xe>0?e[xe-1]??null:null)},Ce=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},we=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(w(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(w(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Te=(e,t,n)=>{let r=A[e],i=X(t,n,t=>{let n=j===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ee=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),S(t)},{capture:!0}),e),De=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(w(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Oe=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Z=()=>{if(!he)return;let e=Oe(B);he.disabled=e===`none`||e===ve},ke=()=>{K&&(K.disabled=!I)};async function Ae(){if(n.preview)return je();let a=await C.get(t);if(L)return;if(!a){F.hidden=!0,i.replaceChildren(v(`Map not found.`));return}z=a,r.textContent=z.name||`Map`,r.title=r.textContent,o.setSelectedMap(t);let s=z.map;R=new N(l,s),R.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,R.setTrajectory(s.trajectory??null),R.setMesh(z.mesh??null),R.start(),d.textContent=`${s.ledCount} LEDs · rms ${(z.rmsReprojPx||0).toFixed(1)} px · ${new Date(z.updatedAt).toLocaleDateString()}`,m.append(we(`grid`,`Grid`,R.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,R.showTriad,e=>Pe(`showTriad`,e)),we(`camera-path`,`Camera path`,!1,e=>{R&&(R.showTrajectory=e)})),A.mesh.content.append(_e(t,z.mesh??null,e=>R?.setMesh(e))),G=Ne({mapId:t,map:()=>z.map,topology:()=>B??z?.topology??null,view:()=>R,screenEl:i,stage:h,initial:z.groups??null,onLayout:()=>Ie()}),A.groups.content.append(G.el),b.append(Te(`xform`,`move`,`Transform`),Te(`topo`,`tree`,`Topology`),Te(`groups`,`groups`,`Groups`),Te(`mesh`,`cube`,`Digital twin`)),D.append(X(`download`,`Export`,()=>{z&&Fe(z,B??z.topology??null)}),X(`map-to-device`,`Push`,()=>void ct()));let u=z.map.leds.length===0;D.append(Ee(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),u?`This map has no solved LEDs to register a new scan to.`:null)),ae()&&D.append(Ee(X(`alert`,`Bundle`,()=>void st()),z.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Me(D,z.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(f(t))),z.topology&&z.topology.segments.length>0&&(B=c(z.topology),R.setTopology(B)),ve=Oe(z.topology??null),it(),n.topologyOpen?ze(`topo`):n.groupsOpen&&ze(`groups`)}function je(){if(z=re(),z===null){F.hidden=!0,i.replaceChildren(v(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=z.map;R=new N(l,t),R.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,R.setTrajectory(t.trajectory??null),R.start();let n=te.lastPulled()?.info;d.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),m.append(we(`grid`,`Grid`,R.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,R.showTriad,e=>Pe(`showTriad`,e))),z.topology&&z.topology.segments.length>0&&(B=c(z.topology),R.setTopology(B));let r=document.createElement(`p`);r.className=`detail-preview-note`,r.textContent=`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=y({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let t=o.client;if(!t?.isConnected){S(`No device connected`,{error:!0}),a.disabled=!1;return}te.save(t).then(t=>{S(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{a.disabled=!1,S(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});b.append(X(`download`,`Export`,()=>{z&&Fe(z,B??null)})),Me(b,`Calibrate`,()=>void ne(t=>e.navigate(t))),F.prepend(v(r,a))}function Me(e,t,n){if(L)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,c=0;function l(){let t=o.client,n=t?.isConnected&&u(t.welcome)?t:null,l=n?.welcome?.sessionId;if(n===i&&l===a)return;i=n,a=l;let d=++c,f=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let m=p(n);m===void 0&&r.remove(),f(m),s(n).then(e=>{d===c&&f(e)})}let d=o.subscribe(l);ee=()=>{c++,d()},l()}function Pe(e,t){R&&(R[e]=t)}let Fe=async(e,n)=>{let r=(await C.get(t).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:n,groups:r})};function Ie(){let e=j?A[j].content.offsetHeight:0;P.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){x.position(j?A[j].tool:null)}function Re(){for(let[e,t]of[[_,b],[E,D]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=j?A[j]:null,n=e?A[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),j=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(A)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&M?.unobserve(t.content),n&&M?.observe(n.content),i.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),Ie(),Le(),e===`topo`&&B===null&&at()}let Be=!1;function Q(){I=!0,Z(),ke()}function Ve(e){if(z===null)return;let t=fe(z.map,B??void 0,e);z.map=t.map,t.topology&&(B=t.topology),R?.update(z.map),B&&R?.setTopology(B),Q()}function He(e){if(z===null)return;let t=Ue(),n=z.map,r=B??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=fe(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(z.map=n,r&&(B=r),R?.update(z.map),B&&R?.setTopology(B),Q())}function Ue(){let e=z?ce(z.map):null;return e?e.centroid:[0,0,0]}function We(){if(z===null)return;let e=de(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),R?.update(z.map),B&&R?.setTopology(B),Q(),S(`Centered on origin`)}function Ge(){if(z===null)return;let e=le(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),R?.update(z.map),B&&R?.setTopology(B),Q(),S(`Scaled to unit box`)}async function Ke(){let e=await C.get(t);e&&(z=e,B=e.topology&&e.topology.segments.length>0?e.topology:null,R?.update(z.map),R?.setTopology(B),I=!1,Z(),ke(),S(`Reverted edits`))}async function qe(){z===null||!I||(await C.setMap(t,z.map,B??void 0),I=!1,ke(),ve=Oe(B),Z(),S(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=y({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));K=X(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,We),X(`autoscale`,`Autoscale`,Ge),X(`reset`,`Reset`,()=>void Ke()),K),A.xform.content.append(t,n,r,i),ke()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=Y;$.textContent=ge(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${me(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=A.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=k({label:`Cleanup`,min:0,max:1,step:.02,value:U,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{U=e,at()}});e.append(n.el),ye=n.el,q=n.input;let r=De(`Fine-tune`,H),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=H?``:`none`;let a=()=>{ye?.classList.toggle(`k-slider--disabled`,H),q&&(q.disabled=H)};a(),r.addEventListener(`click`,()=>{H=!H,i.style.display=H?``:`none`,r.classList.toggle(`topo-disclosure--open`,H),r.setAttribute(`aria-expanded`,String(H)),a()});let o=(e,t,n,r,a)=>{i.append(k({label:t,min:n,max:r,step:a,value:W[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{W[e]=t,at(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,et);let s=De(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Ce(e,!1,e=>{be[t]=e,R?.setDebugOverlay(Y,be)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:Y?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=k({label:`Stage`,min:0,max:f.length,step:1,value:xe,format:p,onInput:e=>{xe=e,Se()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),m.el.classList.toggle(`topo-debug-layers--off`,!J)};h();let g=Ce(`Diagnostics`,J,e=>{J=e,h(),e?at():(Y=null,xe=0,m.input.value=`0`,m.setValueText(p(0)),R?.setStage(null),R?.setDebugOverlay(null,be),rt())});l.append(g,u,m.el,$,tt,nt),e.append(s,l),rt(),he=y({label:`Save`,icon:`save`,onClick:()=>void ot()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(he),e.append(_),Z()}async function at(e=!1){if(z===null||R===null)return;let t=z.map,n=e||H?{...W}:Xe(U,W);J&&(n.debug=!0),V?.abort();let r=new AbortController;V=r;let i=window.setTimeout(()=>{V===r&&(et.style.display=``)},300);try{let e=await a(t,n,{signal:r.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,B=c(e),R.setTopology(B),Y=J?e.debug??null:null,R.setDebugOverlay(Y,be),Se(),rt(),Z();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),o=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${o.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||S(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V===r&&(V=null,clearTimeout(i),et.style.display=`none`)}}async function ot(){if(B===null||B.segments.length===0){S(`No topology to save`,{error:!0});return}await C.setTopology(t,B),z&&(z.topology=B),ve=Oe(B),Z(),S(`Topology saved`)}async function st(){if(!z)return;let e=await C.getObservations(t);if(!e){S(`This map kept no capture data`,{error:!0});return}let n=oe({name:z.name,map:z.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:T.version??null,gitCommit:T.gitCommit,gitDirty:T.gitDirty},solver:{version:null,wasmSha256:null},device:ie()}),r=await se.save(n);S(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function ct(){let e=o.client;if(e===null||!e.isConnected){S(`No device connected`,{error:!0}),pe();return}if(z!==null)try{await e.submitMap(z.map),B&&B.segments.length>0&&await e.submitTopology(B);let n=(await C.get(t))?.groups??null,r=ue();n&&n.groups.length>0&&r.supported(e)?(await r.send(e,{...n,mapId:z.map.mapId},z.map.ledCount),S(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):S(`Sent to device`)}catch(e){S(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:i,title:r,details:F,onMount:()=>{M=new ResizeObserver(()=>{Re(),j&&(Ie(),Le())}),M.observe(_),M.observe(b),n.preview||(M.observe(E),M.observe(D)),Ae()},onUnmount:()=>{L=!0,M?.disconnect(),ee?.(),V?.abort(),G?.dispose(),R?.stop(),R=null}}}export{Qe as MapDetailScreen};