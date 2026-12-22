import{$ as e,An as t,Bl as n,Cn as r,Dn as i,En as a,Gr as o,It as s,J as c,Jr as l,Kn as u,Lt as d,Mn as f,On as p,Os as m,Sn as h,Tn as g,W as _,Wn as v,Yr as y,_n as b,bn as x,cs as S,hs as C,jn as w,kn as T,ls as E,ps as D,q as O,qr as k,ss as A,vs as j,wn as M,ws as N,xn as P,xs as F,yn as I}from"./app-startup-Frazo1O6.js";import{a as L,c as R,i as ee,l as z,n as B,o as V,r as H,s as U,t as W}from"./ledGroups-DAPETH7V.js";import{o as te,r as ne,s as re}from"./deviceMapCard-DfEOYEIn.js";import{m as ie,o as ae,p as oe,r as se}from"./captureBundleStore-BTjq5Ezv.js";import{a as ce,i as le,n as ue,o as de,s as fe}from"./groupDevice-BTWTBe9D.js";import{t as G}from"./saveFile-CHdo0iew.js";import{r as pe}from"./deviceSheet-I_SqjNcs.js";function me(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function he(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ge(e){let t=e.coincident.length,n=he(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${me(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function _e(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(A({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),A({label:`Save mesh`,onClick:()=>{b.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>N(String(e),{error:!0}))}}),A({label:`Remove mesh`,variant:`danger`,onClick:()=>{b.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>N(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){N(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=v(new Uint8Array(t),e.name),d(),u()}).catch(e=>N(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var ve=!1;function K(){if(ve||typeof document>`u`)return;ve=!0;let e=document.createElement(`style`);e.textContent=ye,document.head.appendChild(e)}var ye=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var J=Array.from({length:12},(e,t)=>W(t));function be(e,n,r,i){if(r===``||r.endsWith(`.`))return`Type a name.`;if(i!==void 0){if(r===i)return null;if(a(r,i))return`A group can't go inside itself.`;if(t(e.groups,i,r)===null)return`There's already a group called '${r}'.`;let o=t(e.groups,i,r);return Y({...e,groups:o},n,r)}return x(e.groups).includes(r)?`There's already a group called '${r}'.`:Y({...e,groups:[...e.groups,{path:r,ranges:[0,1]}]},n,r)}function Y(e,t,n){let r=z(e,Math.max(1,t)).filter(e=>(e.path===void 0||a(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function xe(e){K();let t=!1,n=C(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let l=document.createElement(`div`);l.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),i.append(o,s,l,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let f=document.createElement(`span`);f.textContent=`Inside`;let p=document.createElement(`select`),m=document.createElement(`option`);m.value=``,m.textContent=`Top level`,p.append(m);for(let t of x(e.doc.groups)){if(e.moving!==void 0&&a(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,p.append(n)}p.value=e.initialParent??``,d.append(f,p),r.append(i,d);let h=e.initialColor??J[0],g=null;e.showColor!==!1&&(g=Se(h,e=>h=e).el,r.append(g));let _=A({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(A({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(v),n.body.append(r);let y=()=>{let e=R(s.value);return p.value?e?`${p.value}.${e}`:`${p.value}.`:e},b=()=>{let t=y(),n=s.value.trim()!==``;l.textContent=n?`Saved as ${t}`:``;let r=n?be(e.doc,e.ledCount,t,e.moving):null;u.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return s.addEventListener(`input`,b),p.addEventListener(`change`,b),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=y();be(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,h))}),b(),c()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Se(t,n){let r=document.createElement(`div`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=`Colour`;let a=document.createElement(`div`);a.className=`gsheet-swatches`,a.setAttribute(`role`,`radiogroup`),a.setAttribute(`aria-label`,`Colour`);let o=t,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===o))};for(let e of J){let t=document.createElement(`button`);t.type=`button`,t.className=`gsheet-swatch`,t.setAttribute(`role`,`radio`),t.setAttribute(`aria-label`,q(e)),t.dataset.c=String(e),t.style.background=q(e),t.addEventListener(`click`,()=>{o=e,c(),n(e)}),s.push(t),a.append(t)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=O({value:u(o),title:`Group colour`,display:e,onInput:e=>{o=d(e),c(),n(o)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,l.append(f.el,p),c(),r.append(i,a,l),{el:r}}function Ce(e,t,n){K();let r=C(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Se(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(A({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function we(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(e,t,n,r,i=we(e,t,n)){K();let a=C(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(A({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),A({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Te(e,t,n){K();let r=C(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(A({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ee(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(m(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(c()){let n=C(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),l=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-l,innerWidth-l-8))}px`,i.style.top=`${s.bottom+u+8>innerHeight?Math.max(8,s.top-u-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function De(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Oe(e){K();let t=C(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=M(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=De(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let d=document.createElement(`pre`);d.className=`gsheet-report`,d.style.display=`none`;let f=A({label:`Send`,icon:`map-to-device`,block:!0}),p=A({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});f.addEventListener(`click`,()=>{f.disabled=!0,f.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{d.style.display=``,d.textContent=e.join(`
`)||`Sent.`,f.style.display=`none`,p.querySelector(`span`).textContent=`Done`}).catch(e=>{d.style.display=``,d.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,f.disabled=!1,f.querySelector(`span`).textContent=`Try again`})});let m=document.createElement(`div`);m.className=`gsheet-btns`,m.append(f,p),n.append(r,a,u,d,m),t.body.append(n)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function ke(e){K();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),i=`lasso`,a=!1,o=!0,s=e.topology?.associations??[],c=document.createElement(`div`);c.className=`gsel`;let l=document.createElement(`div`);l.className=`gsel-top`;let u=document.createElement(`button`);u.type=`button`,u.className=`k-btn k-btn--quiet gsel-cancel`,u.append(m(`close`));let d=document.createElement(`span`);d.textContent=`Cancel`,u.append(d);let p=document.createElement(`div`);p.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),p.append(h,_),l.append(u,p);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(m(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of Z){let t=y(e.label,e.icon,()=>R(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&s.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{a=t,z()}),n},D=E(`Add`,!1),O=E(`Remove`,!0);C.append(D,O);let k=y(`Invert`,`invert`,()=>{n=g(n,t),z()});k.title=`Invert (I)`;let A=y(`Clear`,`eraser`,()=>{n=new Set,z()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=e.nextLabel,j.title=`${e.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let t=[...n].sort((e,t)=>e-t);H(),e.onNext(t)}),S.append(C,k,A,j);let M=document.createElement(`div`);M.className=`gsel-opts`;let F=document.createElement(`button`);F.type=`button`,F.className=`gsel-near`,F.setAttribute(`role`,`switch`);let I=document.createElement(`span`);I.textContent=`Nearest side only`,F.append(m(`eye`),I),F.title=`Lasso and box take only the LEDs facing you`,F.addEventListener(`click`,()=>{o=!o,z()});let L=document.createElement(`span`);L.className=`gsel-hint`,L.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,M.append(F,L),v.append(b,S,M),c.append(l,v);function R(t){if(t===`segment`&&s.length===0){N(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Te(e.map.ledCount,a,(t,r)=>{n=P(n,T(t,r,e.map.ledCount),a?`remove`:`add`),z()});return}i=t,z()}let ee=(e,t)=>{if(i===`segment`){let t=e[0];if(t===void 0)return;n=P(n,f(s,t),a?`remove`:`add`)}else n=t===`toggle`?P(n,e,`toggle`):P(n,e,a||t===`remove`?`remove`:`add`);z()};function z(){for(let[e,t]of x){let n=e===i;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!a)),O.setAttribute(`aria-checked`,String(a)),F.setAttribute(`aria-pressed`,String(o)),F.setAttribute(`aria-checked`,String(o));let t=i===`lasso`||i===`box`?i:`tap`;e.view.setSelectionTool(t,ee),e.view.selectionNearestSide=o,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let s=n.size,c=w(n);_.textContent=`${s} LED${s===1?``:`s`}`+(c>1?` · ${c} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),j.disabled=(e.requireSome??!0)&&s===0}let B=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),U();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)k.click();else{let e=Z.find(e=>e.key===n);e&&R(e.id)}},V=!0;function H(){V&&(V=!1,document.removeEventListener(`keydown`,B),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),c.remove())}function U(){H(),e.onCancel()}return u.addEventListener(`click`,U),e.screenEl.classList.add(`detail--selecting`),e.stage.append(c),document.addEventListener(`keydown`,B),z(),{close:H,ids:()=>[...n].sort((e,t)=>e-t),el:c}}function Ae(e,t,n=x(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return W(i<0?0:i)}function je(e,t,n,r){let i=x(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Ae(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=H(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Ae(e,r,i)),a.set(r,o)),o})}var Me=e=>JSON.stringify(L(e).groups);function Ne(e){K();let n=()=>e.map().ledCount,a=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},o=a,s=Me(a),c=U(a,n()),l=null,d=!1,f=null,m=null,g=document.createElement(`div`);g.className=`grp-panel`;let v=document.createElement(`div`);v.className=`grp-head`;let y=document.createElement(`div`),S=document.createElement(`div`);S.className=`grp-head-title`,S.textContent=`Groups`;let C=document.createElement(`div`);C.className=`grp-head-meta`,y.append(S,C);let T=D(`more`,{title:`More`,onClick:()=>Ee(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=te();if(a.groups.length===0)return;let t=x(a.groups).length;X(``,0,e,()=>R({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],T)});v.append(y,T);let E=document.createElement(`div`);E.className=`grp-banner`,E.style.display=`none`;let O=document.createElement(`ul`);O.className=`grp-tree`,O.setAttribute(`aria-label`,`LED groups`);let k=document.createElement(`div`);k.className=`grp-empty`;let j=document.createElement(`div`);j.className=`grp-footer`;let M=A({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ae()}),P=A({label:`Save`,icon:`save`,onClick:()=>void G()});j.append(M,P);let F=A({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>me()});F.classList.add(`grp-send`),F.style.display=`none`;let I=document.createElement(`p`);I.className=`gsheet-note`,I.style.display=`none`,g.append(v,E,O,k,j,F,I);function R(e,t=!0){a=e,c=U(a,n()),(!t||l!==null&&!c.byPath.has(l))&&(l=null),H()}function z(){let t=e.view();if(t){if(!d){t.setGroupColors(null);return}t.setGroupColors(je(a,c,e.map(),l))}}function H(){let t=x(a.groups);C.textContent=a.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${te()} of ${n()} LEDs grouped`,O.innerHTML=``;for(let e of t)O.append(ne(e,t));if(O.style.display=t.length?``:`none`,k.style.display=t.length?`none`:``,!t.length){k.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,k.append(e)}P.disabled=Me(a)===s,z(),e.onLayout()}function te(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function ne(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(l===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(r(e))),n.dataset.path=e;let o=a.groups.find(t=>t.path===e),s=c.byPath.get(e),u=s?s.members.length:0,d=o?V(o.ranges):[],f=s?s.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=q(Ae(a,e,t)),p.append(m),p.addEventListener(`click`,()=>le(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(l===e));let g=document.createElement(`span`);g.className=`grp-name`+(o?``:` grp-name--implicit`),g.textContent=i(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=w(d);_.textContent=`${u} LED${u===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{l=l===e?null:e,H()});let y=D(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Ee(e,re(e),y)),n.append(p,h,y),n}function re(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>se(e)},{label:`Rename`,icon:`tag`,onClick:()=>ce(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ae(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ce(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>le(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ie(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function ae(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>oe(t,e)})}function oe(e,t){let r=x(a.groups);xe({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:n(),initialParent:t,initialColor:W(r.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>oe(e,t)}),onConfirm:(t,n)=>{let r=ee({...a,groups:[...a.groups,{path:t,ranges:B(e),color:n}]});l=t,R(r),N(`Group '${t}' created: ${e.length} LEDs`)}})}function se(e){let t=a.groups.find(t=>t.path===e),n=t?V(t.ranges):[],r=new Set(n),i=c.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{R({...a,groups:ie(e,{ranges:B(t)})}),l=e,H()}})}function ce(e,r){xe({title:r,doc:a,ledCount:n(),initialName:i(e),initialParent:p(e),moving:e,showColor:!1,confirmLabel:r===`Rename`?`Rename`:`Move`,onConfirm:n=>{let r=t(a.groups,e,n);r!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=n+l.slice(e.length)),R({...a,groups:r}))}})}function le(e){Ce(`Colour of ${e}`,Ae(a,e),t=>R({...a,groups:ie(e,{color:t})}))}function de(e){let t=x(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,t,c.byPath.get(e)?.members.length??0,()=>{R({...a,groups:h(a.groups,e)},!1),N(`Deleted '${e}'`)})}function fe(t){let n=e.view();if(!n)return;f?.close();let r=l;l=null,z(),f=ke({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{f=null,t.onNext(e)},onCancel:()=>{f=null,l=r,H()}})}async function G(){let t=L({...a,mapId:e.map().mapId});await b.setGroups(e.mapId,t.groups.length?t:null),o=t,s=Me(a),H(),N(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let pe=ue();function me(){let t=u.client;if(!t?.isConnected){N(`No device connected`,{error:!0});return}let r=L({...a,mapId:e.map().mapId});if(m&&m.mapId!==r.mapId){N(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Oe({deviceName:t.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:r,send:async()=>{Me(a)!==s&&await G();let e=await pe.send(t,r,n());return m=await pe.read(t).catch(()=>m),ge(),e}})}function he(){let t=u.client;if(F.style.display=`none`,I.style.display=`none`,!t?.isConnected){m=null,ge();return}if(!pe.supported(t)){I.style.display=``,I.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}F.style.display=``,pe.read(t).then(e=>{m=e,ge()}).catch(()=>{m=null,ge()}),e.onLayout()}function ge(){E.innerHTML=``;let t=L({...o,mapId:e.map().mapId}),n=t.groups.length?_(t):0,r=m!==null&&m.mapId===t.mapId&&m.groupsHash!==n;if(E.style.display=r?``:`none`,r&&m){let n=m,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(A({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=u.client;t?.isConnected&&pe.pull(t).then(async t=>{m=t,R({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await G(),ge()}).catch(e=>N(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),A({label:`Send mine`,icon:`map-to-device`,onClick:()=>me()})),E.append(i,o)}e.onLayout()}return H(),{el:g,activate:()=>{d=!0,z(),he()},deactivate:()=>{d=!1,l=null,f?.close(),f=null,H()},newGroup:()=>ae(),dirty:()=>Me(a)!==s,dispose:()=>{f?.close(),f=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=U(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=u.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:t,map:n,topology:r}=e,i=C(`Export map`,{desktop:`details`}),a=Fe(n),o=null,s=`y`,c=()=>{let e=ze(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=E({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=E({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let m=(e,n,r)=>{try{G(r(),We(t,e),n)}catch(e){N(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},h=document.createElement(`div`);h.className=`mapexport-actions`,h.append(A({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>m(`csv`,`text/csv`,()=>Ve(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),A({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>m(`lxf`,`application/json`,()=>Ue(n,{name:t,topology:r,channels:o}))})),i.body.append(l,h),qe(a).then(e=>{e&&(o=e,c())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,t,r={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let a=document.createElement(`div`);a.className=`screen screen--detail`;let c=document.createElement(`canvas`);c.className=`detail-canvas`,c.width=640,c.height=420;let f=document.createElement(`div`);f.className=`detail-meta metric`;let p=document.createElement(`div`);p.className=`detail-viewtoggles`;let h=document.createElement(`div`);h.className=`detail-stage`,h.append(c,p,f);let g=document.createElement(`div`);g.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Re,{passive:!0});let v=document.createElement(`div`);v.className=`detail-tools`,v.setAttribute(`role`,`group`),v.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let x=F();r.preview||v.append(x.el),_.append(v);let C=document.createElement(`div`);C.className=`detail-toolrow detail-actionrow`,C.addEventListener(`scroll`,Re,{passive:!0});let w=r.preview?v:document.createElement(`div`);r.preview||(w.className=`detail-tools detail-actions`,w.setAttribute(`role`,`group`),w.setAttribute(`aria-label`,`Map actions`),C.append(w));let T={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},E=null,D=null,O=document.createElement(`div`);O.className=`detail-panelregion`,O.append(T.xform.el,T.topo.el,T.groups.el,T.mesh.el),r.preview||g.append(O),g.append(_),r.preview||g.append(C);let M=document.createElement(`div`);M.className=`detail-controls`,M.append(g),a.append(h,M);let P=!1,L=!1,R=null,ee,z=null,B=null,V=null,H=!1,U=.5,W={...Ye},G=null,he=null,ve=``,K=null,ye=null,q=null,J=!1,be={coincident:!1,edges:!1,chords:!1},Y=null,xe=0,Se=()=>{let e=Y?.stages??[];R?.setStage(xe>0?e[xe-1]??null:null)},Ce=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},we=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(m(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(m(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Te=(e,t,n)=>{let r=T[e],i=X(t,n,t=>{let n=E===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ee=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),N(t)},{capture:!0}),e),De=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(m(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Oe=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Z=()=>{if(!he)return;let e=Oe(B);he.disabled=e===`none`||e===ve},ke=()=>{K&&(K.disabled=!P)};async function Ae(){if(r.preview)return je();let n=await b.get(t);if(L)return;if(!n){M.hidden=!0,a.replaceChildren(S(`Map not found.`));return}z=n,i.textContent=z.name||`Map`,i.title=i.textContent,u.setSelectedMap(t);let s=z.map;R=new I(c,s),R.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,R.setTrajectory(s.trajectory??null),R.setMesh(z.mesh??null),R.start(),f.textContent=`${s.ledCount} LEDs · rms ${(z.rmsReprojPx||0).toFixed(1)} px · ${new Date(z.updatedAt).toLocaleDateString()}`,p.append(we(`grid`,`Grid`,R.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,R.showTriad,e=>Pe(`showTriad`,e)),we(`camera-path`,`Camera path`,!1,e=>{R&&(R.showTrajectory=e)})),T.mesh.content.append(_e(t,z.mesh??null,e=>R?.setMesh(e))),G=Ne({mapId:t,map:()=>z.map,topology:()=>B??z?.topology??null,view:()=>R,screenEl:a,stage:h,initial:z.groups??null,onLayout:()=>Ie()}),T.groups.content.append(G.el),v.append(Te(`xform`,`move`,`Transform`),Te(`topo`,`tree`,`Topology`),Te(`groups`,`groups`,`Groups`),Te(`mesh`,`cube`,`Digital twin`)),w.append(X(`download`,`Export`,()=>{z&&Fe(z,B??z.topology??null)}),X(`map-to-device`,`Push`,()=>void ct()));let l=z.map.leds.length===0;w.append(Ee(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),l?`This map has no solved LEDs to register a new scan to.`:null)),ae()&&w.append(Ee(X(`alert`,`Bundle`,()=>void st()),z.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Me(w,z.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(o(t))),z.topology&&z.topology.segments.length>0&&(B=d(z.topology),R.setTopology(B)),ve=Oe(z.topology??null),it(),r.topologyOpen?ze(`topo`):r.groupsOpen&&ze(`groups`)}function je(){if(z=re(),z===null){M.hidden=!0,a.replaceChildren(S(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=z.map;R=new I(c,t),R.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,R.setTrajectory(t.trajectory??null),R.start();let n=te.lastPulled()?.info;f.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),p.append(we(`grid`,`Grid`,R.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,R.showTriad,e=>Pe(`showTriad`,e))),z.topology&&z.topology.segments.length>0&&(B=d(z.topology),R.setTopology(B));let r=document.createElement(`p`);r.className=`detail-preview-note`,r.textContent=`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let i=A({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{i.disabled=!0;let t=u.client;if(!t?.isConnected){N(`No device connected`,{error:!0}),i.disabled=!1;return}te.save(t).then(t=>{N(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{i.disabled=!1,N(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});v.append(X(`download`,`Export`,()=>{z&&Fe(z,B??null)})),Me(v,`Calibrate`,()=>void ne(t=>e.navigate(t))),M.prepend(S(r,i))}function Me(e,t,n){if(L)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=u.client,n=t?.isConnected&&l(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,d=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let f=y(n);f===void 0&&r.remove(),d(f),k(n).then(e=>{c===o&&d(e)})}let c=u.subscribe(s);ee=()=>{o++,c()},s()}function Pe(e,t){R&&(R[e]=t)}let Fe=async(e,n)=>{let r=(await b.get(t).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:n,groups:r})};function Ie(){let e=E?T[E].content.offsetHeight:0;O.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){x.position(E?T[E].tool:null)}function Re(){for(let[e,t]of[[_,v],[C,w]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=E?T[E]:null,n=e?T[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),E=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(T)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&D?.unobserve(t.content),n&&D?.observe(n.content),a.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),Ie(),Le(),e===`topo`&&B===null&&at()}let Be=!1;function Q(){P=!0,Z(),ke()}function Ve(e){if(z===null)return;let t=fe(z.map,B??void 0,e);z.map=t.map,t.topology&&(B=t.topology),R?.update(z.map),B&&R?.setTopology(B),Q()}function He(e){if(z===null)return;let t=Ue(),n=z.map,r=B??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=fe(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(z.map=n,r&&(B=r),R?.update(z.map),B&&R?.setTopology(B),Q())}function Ue(){let e=z?ce(z.map):null;return e?e.centroid:[0,0,0]}function We(){if(z===null)return;let e=de(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),R?.update(z.map),B&&R?.setTopology(B),Q(),N(`Centered on origin`)}function Ge(){if(z===null)return;let e=le(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),R?.update(z.map),B&&R?.setTopology(B),Q(),N(`Scaled to unit box`)}async function Ke(){let e=await b.get(t);e&&(z=e,B=e.topology&&e.topology.segments.length>0?e.topology:null,R?.update(z.map),R?.setTopology(B),P=!1,Z(),ke(),N(`Reverted edits`))}async function qe(){z===null||!P||(await b.setMap(t,z.map,B??void 0),P=!1,ke(),ve=Oe(B),Z(),N(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=A({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));K=X(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,We),X(`autoscale`,`Autoscale`,Ge),X(`reset`,`Reset`,()=>void Ke()),K),T.xform.content.append(t,n,r,i),ke()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=Y;$.textContent=ge(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${me(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=T.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=j({label:`Cleanup`,min:0,max:1,step:.02,value:U,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{U=e,at()}});e.append(n.el),ye=n.el,q=n.input;let r=De(`Fine-tune`,H),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=H?``:`none`;let a=()=>{ye?.classList.toggle(`k-slider--disabled`,H),q&&(q.disabled=H)};a(),r.addEventListener(`click`,()=>{H=!H,i.style.display=H?``:`none`,r.classList.toggle(`topo-disclosure--open`,H),r.setAttribute(`aria-expanded`,String(H)),a()});let o=(e,t,n,r,a)=>{i.append(j({label:t,min:n,max:r,step:a,value:W[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{W[e]=t,at(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,et);let s=De(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Ce(e,!1,e=>{be[t]=e,R?.setDebugOverlay(Y,be)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:Y?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=j({label:`Stage`,min:0,max:f.length,step:1,value:xe,format:p,onInput:e=>{xe=e,Se()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),m.el.classList.toggle(`topo-debug-layers--off`,!J)};h();let g=Ce(`Diagnostics`,J,e=>{J=e,h(),e?at():(Y=null,xe=0,m.input.value=`0`,m.setValueText(p(0)),R?.setStage(null),R?.setDebugOverlay(null,be),rt())});l.append(g,u,m.el,$,tt,nt),e.append(s,l),rt(),he=A({label:`Save`,icon:`save`,onClick:()=>void ot()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(he),e.append(_),Z()}async function at(e=!1){if(z===null||R===null)return;let t=z.map,n=e||H?{...W}:Xe(U,W);J&&(n.debug=!0),V?.abort();let r=new AbortController;V=r;let i=window.setTimeout(()=>{V===r&&(et.style.display=``)},300);try{let e=await s(t,n,{signal:r.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,B=d(e),R.setTopology(B),Y=J?e.debug??null:null,R.setDebugOverlay(Y,be),Se(),rt(),Z();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||N(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V===r&&(V=null,clearTimeout(i),et.style.display=`none`)}}async function ot(){if(B===null||B.segments.length===0){N(`No topology to save`,{error:!0});return}await b.setTopology(t,B),z&&(z.topology=B),ve=Oe(B),Z(),N(`Topology saved`)}async function st(){if(!z)return;let e=await b.getObservations(t);if(!e){N(`This map kept no capture data`,{error:!0});return}let r=oe({name:z.name,map:z.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:n.version??null,gitCommit:n.gitCommit,gitDirty:n.gitDirty},solver:{version:null,wasmSha256:null},device:ie()}),i=await se.save(r);N(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}async function ct(){let e=u.client;if(e===null||!e.isConnected){N(`No device connected`,{error:!0}),pe();return}if(z!==null)try{await e.submitMap(z.map),B&&B.segments.length>0&&await e.submitTopology(B);let n=(await b.get(t))?.groups??null,r=ue();n&&n.groups.length>0&&r.supported(e)?(await r.send(e,{...n,mapId:z.map.mapId},z.map.ledCount),N(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):N(`Sent to device`)}catch(e){N(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:a,title:i,details:M,onMount:()=>{D=new ResizeObserver(()=>{Re(),E&&(Ie(),Le())}),D.observe(_),D.observe(v),r.preview||(D.observe(C),D.observe(w)),Ae()},onUnmount:()=>{L=!0,D?.disconnect(),ee?.(),V?.abort(),G?.dispose(),R?.stop(),R=null}}}export{Qe as MapDetailScreen};