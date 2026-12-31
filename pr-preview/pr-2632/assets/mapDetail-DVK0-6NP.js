import{Al as e,An as t,Bl as n,Bn as r,En as i,Fi as a,Fl as o,Fn as s,Hi as c,In as l,It as u,J as d,Ki as f,Kl as p,Li as m,Ll as h,Ln as g,Lt as _,Mn as v,Mr as y,Nn as b,On as x,Pn as S,Qn as C,Ri as w,Rn as T,Ui as E,Ul as D,Vn as O,Wi as ee,Xl as k,hr as A,jl as j,jn as M,kl as N,kn as P,mf as F,q as I,zi as te,zn as L,zo as R}from"./app-startup-7AWf2_AC.js";import{a as z,c as B,i as ne,l as re,n as ie,o as ae,r as V,s as oe,t as H}from"./ledGroups-DAPETH7V.js";import{o as se,r as ce,s as le}from"./deviceMapCard-71H5uD08.js";import{a as ue,m as de,p as fe,t as pe}from"./debugMode-8NQ6NEIX.js";import{t as U}from"./saveFile-CHdo0iew.js";import{n as W,t as me}from"./mapNotOnLamp-CL6KrgNz.js";import{a as he,i as ge,n as _e,o as ve,s as ye}from"./groupDevice-Bg2s9_ZC.js";import{r as be}from"./deviceSheet-NnjSdsl_.js";function xe(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function Se(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Ce(e){let t=e.coincident.length,n=Se(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${xe(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function we(e,t,n){let r=t?structuredClone(t):null,a=document.createElement(`div`);a.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),a.append(o,s,c,l,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=r.visible,t.append(a,` Show mesh`),a.addEventListener(`change`,()=>{r&&(r.visible=a.checked,d())}),t.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,l.append(t,o),o.append(N({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),N({label:`Save mesh`,onClick:()=>{i.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>p(String(e),{error:!0}))}}),N({label:`Remove mesh`,variant:`danger`,onClick:()=>{i.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>p(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){p(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{r=A(new Uint8Array(t),e.name),f(),d()}).catch(e=>p(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),a}var G=!1;function K(){if(G||typeof document>`u`)return;G=!0;let e=document.createElement(`style`);e.textContent=Te,document.head.appendChild(e)}var Te=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ee=Array.from({length:12},(e,t)=>H(t));function De(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(s(n,r))return`A group can't go inside itself.`;if(L(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=L(e.groups,r,n);return Oe({...e,groups:i},t,n)}return P(e.groups).includes(n)?`There's already a group called '${n}'.`:Oe({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Oe(e,t,n){let r=re(e,Math.max(1,t)).filter(e=>(e.path===void 0||s(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function ke(e){K();let t=!1,n=h(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),i.append(a,o,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let f=document.createElement(`span`);f.textContent=`Inside`;let p=document.createElement(`select`),m=document.createElement(`option`);m.value=``,m.textContent=`Top level`,p.append(m);for(let t of P(e.doc.groups)){if(e.moving!==void 0&&s(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,p.append(n)}p.value=e.initialParent??``,u.append(f,p),r.append(i,u);let g=e.initialColor??Ee[0],_=null;e.showColor!==!1&&(_=Ae(g,e=>g=e).el,r.append(_));let v=N({label:e.confirmLabel,variant:`primary`,block:!0}),y=document.createElement(`div`);y.className=`gsheet-btns`,y.append(v),e.onBack&&y.append(N({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(y),n.body.append(r);let b=()=>{let e=B(o.value);return p.value?e?`${p.value}.${e}`:`${p.value}.`:e},x=()=>{let t=b(),n=o.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?De(e.doc,e.ledCount,t,e.moving):null;l.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),v.disabled=!n||r!==null};return o.addEventListener(`input`,x),p.addEventListener(`change`,x),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!v.disabled&&v.click()}),v.addEventListener(`click`,()=>{let r=b();De(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,g))}),x(),d()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function Ae(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ee){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=I({value:l(a),title:`Group colour`,display:C,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function J(e,t,n){K();let r=h(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ae(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(N({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function je(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=je(e,t,n)){K();let a=h(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(N({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),N({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Me(e,t,n){K();let r=h(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(N({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ne(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(k(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(d()){let n=h(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Pe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Fe(e){K();let t=h(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=b(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Pe(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let d=document.createElement(`pre`);d.className=`gsheet-report`,d.style.display=`none`;let f=N({label:`Send`,icon:`map-to-device`,block:!0}),p=N({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});f.addEventListener(`click`,()=>{f.disabled=!0,f.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{d.style.display=``,d.textContent=e.join(`
`)||`Sent.`,f.style.display=`none`,p.querySelector(`span`).textContent=`Done`}).catch(e=>{d.style.display=``,d.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,f.disabled=!1,f.querySelector(`span`).textContent=`Try again`})});let m=document.createElement(`div`);m.className=`gsheet-btns`,m.append(f,p),n.append(r,a,u,d,m),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ie(e){K();let n=e.map.leds.map(e=>e.id),i=new Set(e.initial??[]),a=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(k(`close`));let m=document.createElement(`span`);m.textContent=`Cancel`,f.append(m);let h=document.createElement(`div`);h.className=`gsel-title`;let g=document.createElement(`b`);g.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),h.append(g,_),d.append(f,h);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(k(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of X){let t=y(e.label,e.icon,()=>te(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,R()}),n},D=E(`Add`,!1),ee=E(`Remove`,!0);w.append(D,ee);let A=y(`Invert`,`invert`,()=>{i=S(i,n),R()});A.title=`Invert (I)`;let j=y(`Clear`,`eraser`,()=>{i=new Set,R()}),M=document.createElement(`button`);M.type=`button`,M.className=`k-btn gsel-next`,M.textContent=e.nextLabel,M.title=`${e.nextLabel} (Enter)`,M.addEventListener(`click`,()=>{if(M.disabled)return;let t=[...i].sort((e,t)=>e-t);ne(),e.onNext(t)}),C.append(w,A,j,M);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(k(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{c=!c,R()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),v.append(b,C,N),u.append(d,v);function te(n){if(n===`segment`&&l.length===0){p(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(n===`range`){Me(e.map.ledCount,s,(n,r)=>{i=t(i,T(n,r,e.map.ledCount),s?`remove`:`add`),R()});return}o=n,R()}let L=(e,n)=>{if(o===`segment`){let n=e[0];if(n===void 0)return;i=t(i,O(l,n),s?`remove`:`add`)}else i=n===`toggle`?t(i,e,`toggle`):t(i,e,s||n===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of x){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),ee.setAttribute(`aria-checked`,String(s)),P.setAttribute(`aria-pressed`,String(c)),P.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,L),e.view.selectionNearestSide=c,e.view.setSelectedLeds(i),e.view.setLockedLeds(a.size?a:null);let n=i.size,l=r(i);_.textContent=`${n} LED${n===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),M.disabled=(e.requireSome??!0)&&n===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),re();else if(n===`enter`)e.preventDefault(),M.click();else if(n===`i`)A.click();else{let e=X.find(e=>e.key===n);e&&te(e.id)}},B=!0;function ne(){B&&(B=!1,document.removeEventListener(`keydown`,z),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function re(){ne(),e.onCancel()}return f.addEventListener(`click`,re),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,z),R(),{close:ne,ids:()=>[...i].sort((e,t)=>e-t),el:u}}function Le(e,t,n=P(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return H(i<0?0:i)}function Re(e,t,n,r){let i=P(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Le(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=V(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Le(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(z(e).groups);function ze(e){K();let t=()=>e.map().ledCount,n=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},a=n,s=Z(n),u=oe(n,t()),d=null,m=!1,h=null,_=null,b=document.createElement(`div`);b.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let S=document.createElement(`div`),C=document.createElement(`div`);C.className=`grp-head-title`,C.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,S.append(C,w);let T=o(`more`,{title:`More`,onClick:()=>Ne(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=re();if(n.groups.length===0)return;let t=P(n.groups).length;Y(``,0,e,()=>I({...n,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],T)});x.append(S,T);let E=document.createElement(`div`);E.className=`grp-banner`,E.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let ee=document.createElement(`div`);ee.className=`grp-footer`;let k=N({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>le()}),A=N({label:`Save`,icon:`save`,onClick:()=>void me()});ee.append(k,A);let j=N({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});j.classList.add(`grp-send`),j.style.display=`none`;let F=document.createElement(`p`);F.className=`gsheet-note`,F.style.display=`none`,b.append(x,E,D,O,ee,j,F);function I(e,r=!0){n=e,u=oe(n,t()),(!r||d!==null&&!u.byPath.has(d))&&(d=null),B()}function te(){let t=e.view();if(t){if(!m){t.setGroupColors(null);return}t.setGroupColors(Re(n,u,e.map(),d))}}function B(){let r=P(n.groups);w.textContent=n.groups.length===0?`No groups yet`:`${r.length} group${r.length===1?``:`s`} · ${re()} of ${t()} LEDs grouped`,D.innerHTML=``;for(let e of r)D.append(V(e,r));if(D.style.display=r.length?``:`none`,O.style.display=r.length?`none`:``,!r.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}A.disabled=Z(n)===s,te(),e.onLayout()}function re(){let e=new Set;for(let t of u.byPath.values())for(let n of t.members)e.add(n);return e.size}function V(e,t){let i=document.createElement(`li`);i.className=`grp-row`+(d===e?` grp-row--focus`:``),i.style.setProperty(`--grp-depth`,String(v(e))),i.dataset.path=e;let a=n.groups.find(t=>t.path===e),s=u.byPath.get(e),c=s?s.members.length:0,f=a?ae(a.ranges):[],p=s?s.children.length:0,m=document.createElement(`button`);m.type=`button`,m.className=`grp-swatch`,m.title=`Colour of ${e}`,m.setAttribute(`aria-label`,`Colour of ${e}`);let h=document.createElement(`span`);h.className=`grp-swatch-dot`,h.style.background=q(Le(n,e,t)),m.append(h),m.addEventListener(`click`,()=>pe(e));let g=document.createElement(`button`);g.type=`button`,g.className=`grp-main`,g.setAttribute(`aria-pressed`,String(d===e));let _=document.createElement(`span`);_.className=`grp-name`+(a?``:` grp-name--implicit`),_.textContent=l(e);let y=document.createElement(`span`);y.className=`grp-count`;let b=r(f);y.textContent=`${c} LED${c===1?``:`s`}`+(p?` · ${p} subgroup${p===1?``:`s`}`:``)+(b>1?` · ${b} runs`:``),g.append(_,y),g.addEventListener(`click`,()=>{d=d===e?null:e,B()});let x=o(`more`,{title:`Options for ${e}`,className:`grp-more`});return x.addEventListener(`click`,()=>Ne(e,se(e),x)),i.append(m,g,x),i}function se(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>de(e)},{label:`Rename`,icon:`tag`,onClick:()=>fe(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>le(e)},{label:`Move under…`,icon:`folder`,onClick:()=>fe(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>pe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>U(e)}]}function ce(e,t){let r=n.groups.findIndex(t=>t.path===e);if(r>=0)return n.groups.map((e,n)=>n===r?{...e,...t}:e);let i=-1;n.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=n.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function le(e=``){W({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ue(t,e)})}function ue(e,r){let i=P(n.groups);ke({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:n,ledCount:t(),initialParent:r,initialColor:H(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>W({title:`New group`,subtitle:r?`in ${r}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ue(e,r)}),onConfirm:(t,r)=>{let i=ne({...n,groups:[...n.groups,{path:t,ranges:ie(e),color:r}]});d=t,I(i),p(`Group '${t}' created: ${e.length} LEDs`)}})}function de(e){let t=n.groups.find(t=>t.path===e),r=t?ae(t.ranges):[],i=new Set(r),a=u.byPath.get(e)?.members??new Uint32Array;W({title:`Edit LEDs`,subtitle:e,initial:r,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{I({...n,groups:ce(e,{ranges:ie(t)})}),d=e,B()}})}function fe(e,r){ke({title:r,doc:n,ledCount:t(),initialName:l(e),initialParent:g(e),moving:e,showColor:!1,confirmLabel:r===`Rename`?`Rename`:`Move`,onConfirm:t=>{let r=L(n.groups,e,t);r!==null&&(d!==null&&(d===e||d.startsWith(e+`.`))&&(d=t+d.slice(e.length)),I({...n,groups:r}))}})}function pe(e){J(`Colour of ${e}`,Le(n,e),t=>I({...n,groups:ce(e,{color:t})}))}function U(e){let t=P(n.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,u.byPath.get(e)?.members.length??0,()=>{I({...n,groups:M(n.groups,e)},!1),p(`Deleted '${e}'`)})}function W(t){let n=e.view();if(!n)return;h?.close();let r=d;d=null,te(),h=Ie({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{h=null,t.onNext(e)},onCancel:()=>{h=null,d=r,B()}})}async function me(){let t=z({...n,mapId:e.map().mapId});await i.setGroups(e.mapId,t.groups.length?t:null),a=t,s=Z(n),B(),p(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let he=_e();function ge(){let r=y.client;if(!r?.isConnected){p(`No device connected`,{error:!0});return}if(f(e.map())){p(c,{error:!0});return}let i=z({...n,mapId:e.map().mapId});if(_&&_.mapId!==i.mapId){p(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Fe({deviceName:r.welcome?.deviceName||`the device`,before:_?.groups?.groups??(_&&_.groupsHash===0?[]:null),deviceHasGroups:(_?.groupsHash??0)!==0,next:i,send:async()=>{Z(n)!==s&&await me();let e=await he.send(r,i,t());return _=await he.read(r).catch(()=>_),ye(),e}})}function ve(){let t=y.client;if(j.style.display=`none`,F.style.display=`none`,!t?.isConnected){_=null,ye();return}if(!he.supported(t)){F.style.display=``,F.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}j.style.display=``,he.read(t).then(e=>{_=e,ye()}).catch(()=>{_=null,ye()}),e.onLayout()}function ye(){E.innerHTML=``;let t=z({...a,mapId:e.map().mapId}),n=t.groups.length?R(t):0,r=_!==null&&_.mapId===t.mapId&&_.groupsHash!==n;if(E.style.display=r?``:`none`,r&&_){let n=_,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(N({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=y.client;t?.isConnected&&he.pull(t).then(async t=>{_=t,I({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),ye()}).catch(e=>p(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),N({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),E.append(i,o)}e.onLayout()}return B(),{el:b,activate:()=>{m=!0,te(),ve()},deactivate:()=>{m=!1,d=null,h?.close(),h=null,B()},newGroup:()=>le(),dirty:()=>Z(n)!==s,dispose:()=>{h?.close(),h=null}}}var Be=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ve(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function He(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ue(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function We(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ge(e,t={}){let n=Ve(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=He(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ue(s[p-1],s[p])),f.push({index:p,xyz:We(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=oe(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Be.join(`,`)];for(let r of Ge(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Ge(e,{...t,up:`y`}),r=He(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=y.client;if(!t?.isConnected)return null;try{return He(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(e){Qe();let{name:t,map:n,topology:r}=e,i=h(`Export map`,{desktop:`details`}),a=Ve(n),o=null,s=`y`,c=()=>{let e=Ge(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=j({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),f=j({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let g=(e,n,r)=>{try{U(r(),Xe(t,e),n)}catch(e){p(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(N({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>qe(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),N({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>Ye(n,{name:t,topology:r,channels:o}))})),i.body.append(l,_),$e(a).then(e=>{e&&(o=e,c())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(t,r,o={}){let s=document.createElement(`span`);s.className=`detail-title`,s.textContent=o.preview?`Device map`:o.topologyOpen?`Topology`:o.groupsOpen?`Groups`:`Map`;let c=document.createElement(`div`);c.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let d=document.createElement(`div`);d.className=`detail-meta metric`;let h=document.createElement(`div`);h.className=`detail-viewtoggles`;let g=document.createElement(`div`);g.className=`detail-stage`,g.append(l,h,d);let v=document.createElement(`div`);v.className=`detail-dock`;let b=document.createElement(`div`);b.className=`detail-toolrow`,b.addEventListener(`scroll`,Je,{passive:!0});let S=document.createElement(`div`);S.className=`detail-tools`,S.setAttribute(`role`,`group`),S.setAttribute(`aria-label`,o.preview?`Map actions`:`Map editor tools`);let C=D();o.preview||S.append(C.el),b.append(S);let T=document.createElement(`div`);T.className=`detail-toolrow detail-actionrow`,T.addEventListener(`scroll`,Je,{passive:!0});let O=o.preview?S:document.createElement(`div`);o.preview||(O.className=`detail-tools detail-actions`,O.setAttribute(`role`,`group`),O.setAttribute(`aria-label`,`Map actions`),T.append(O));let A={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},j=null,M=null,P=document.createElement(`div`);P.className=`detail-panelregion`,P.append(A.xform.el,A.topo.el,A.groups.el,A.mesh.el),o.preview||v.append(P),v.append(b),o.preview||v.append(T);let I=document.createElement(`div`);I.className=`detail-controls`,I.append(v);let L=document.createElement(`div`);L.className=`detail-unsent`,L.setAttribute(`role`,`status`),L.hidden=!0;let R=document.createElement(`p`),z=N({label:`Send again`,onClick:()=>void bt()});L.append(R,z),c.append(g,L,I);let B=!1,ne=[],re=null,ie=!1,ae=!1,V=null,oe,H=null,U=null,Se=null,G=!1,K=.5,Te={...tt},q=null,Ee=null,De=``,Oe=null,ke=null,Ae=null,J=!1,je={coincident:!1,edges:!1,chords:!1},Y=null,Me=0,Ne=()=>{let e=Y?.stages??[];V?.setStage(Me>0?e[Me-1]??null:null)},Pe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Fe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(k(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(k(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ie=(e,t,n)=>{let r=A[e],i=X(t,n,t=>{let n=j===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Le=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),p(t)},{capture:!0}),e),Re=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(k(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Z=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Be=()=>{if(!Ee)return;let e=Z(U);Ee.disabled=e===`none`||e===De},Ve=()=>{Oe&&(Oe.disabled=!ie)};async function He(){if(o.preview)return Ue();let n=await i.get(r);if(ae)return;if(!n){I.hidden=!0,c.replaceChildren(e(`Map not found.`));return}H=n,yt(),s.textContent=H.name||`Map`,s.title=s.textContent,y.setSelectedMap(r);let u=H.map;V=new x(l,u),V.hintRightInset=()=>h.offsetWidth?h.offsetWidth+8:0,V.setTrajectory(u.trajectory??null),V.setMesh(H.mesh??null),V.start(),d.textContent=`${u.ledCount} LEDs · rms ${(H.rmsReprojPx||0).toFixed(1)} px · ${new Date(H.updatedAt).toLocaleDateString()}`+(f(u)?` · ${ee}`:``),h.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e)),Fe(`camera-path`,`Camera path`,!1,e=>{V&&(V.showTrajectory=e)})),A.mesh.content.append(we(r,H.mesh??null,e=>V?.setMesh(e))),q=ze({mapId:r,map:()=>H.map,topology:()=>U??H?.topology??null,view:()=>V,screenEl:c,stage:g,initial:H.groups??null,onLayout:()=>Q()}),A.groups.content.append(q.el),S.append(Ie(`xform`,`move`,`Transform`),Ie(`topo`,`tree`,`Topology`),Ie(`groups`,`groups`,`Groups`),Ie(`mesh`,`cube`,`Digital twin`)),O.append(X(`download`,`Export`,()=>{H&&Ke(H,U??H.topology??null)}),X(`map-to-device`,`Push`,()=>void bt()));let p=H.map.leds.length===0;O.append(Le(X(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(r)}`)),p?`This map has no solved LEDs to register a new scan to.`:null)),pe()&&O.append(Le(X(`alert`,`Bundle`,()=>void vt()),H.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),We(O,H.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(a(r))),H.topology&&H.topology.segments.length>0&&(U=_(H.topology),V.setTopology(U)),De=Z(H.topology??null),ht(),o.topologyOpen?Ye(`topo`):o.groupsOpen&&Ye(`groups`)}function Ue(){if(H=le(),H===null){I.hidden=!0,c.replaceChildren(e(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=H.map;V=new x(l,n),V.hintRightInset=()=>h.offsetWidth?h.offsetWidth+8:0,V.setTrajectory(n.trajectory??null),V.start();let r=se.lastPulled()?.info;d.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),h.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e))),H.topology&&H.topology.segments.length>0&&(U=_(H.topology),V.setTopology(U));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=f(n);i.textContent=a?ee:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=N({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let e=y.client;if(!e?.isConnected){p(`No device connected`,{error:!0}),o.disabled=!1;return}se.save(e).then(e=>{p(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{o.disabled=!1,p(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(S.append(X(`download`,`Export`,()=>{H&&Ke(H,U??null)})),a){I.prepend(e(i));return}We(S,`Calibrate`,()=>void ce(e=>t.navigate(e))),I.prepend(e(i,o))}function We(e,t,n){if(ae)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=y.client,n=t?.isConnected&&w(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=te(n);u===void 0&&r.remove(),l(u),m(n).then(e=>{c===o&&l(e)})}let c=y.subscribe(s);oe=()=>{o++,c()},s()}function Ge(e,t){V&&(V[e]=t)}let Ke=async(e,t)=>{let n=(await i.get(r).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:t,groups:n})};function Q(){let e=j?A[j].content.offsetHeight:0;P.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){C.position(j?A[j].tool:null)}function Je(){for(let[e,t]of[[b,S],[T,O]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=j?A[j]:null,n=e?A[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),j=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(A)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&M?.unobserve(t.content),n&&M?.observe(n.content),c.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Q(),qe(),e===`topo`&&U===null&&gt()}let Xe=!1;function Ze(){ie=!0,Be(),Ve()}function Qe(e){if(H===null)return;let t=ye(H.map,U??void 0,e);H.map=t.map,t.topology&&(U=t.topology),V?.update(H.map),U&&V?.setTopology(U),Ze()}function $e(e){if(H===null)return;let t=it(),n=H.map,r=U??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ye(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(H.map=n,r&&(U=r),V?.update(H.map),U&&V?.setTopology(U),Ze())}function it(){let e=H?he(H.map):null;return e?e.centroid:[0,0,0]}function at(){if(H===null)return;let e=ve(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),p(`Centered on origin`)}function ot(){if(H===null)return;let e=ge(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),p(`Scaled to unit box`)}async function st(){let e=await i.get(r);e&&(H=e,U=e.topology&&e.topology.segments.length>0?e.topology:null,V?.update(H.map),V?.setTopology(U),ie=!1,Be(),Ve(),p(`Reverted edits`))}async function ct(){H===null||!ie||(await i.setMap(r,H.map,U??void 0),ie=!1,Ve(),De=Z(U),Be(),p(`Transform saved`))}function lt(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=N({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Qe({translate:e})),n=e(`Rotate`,0,e=>$e(e)),r=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));Oe=X(`save`,`Save`,()=>void ct());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,at),X(`autoscale`,`Autoscale`,ot),X(`reset`,`Reset`,()=>void st()),Oe),A.xform.content.append(t,n,r,i),Ve()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=Y;$.textContent=Ce(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${xe(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=A.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,ut);let r=n({label:`Cleanup`,min:0,max:1,step:.02,value:K,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{K=e,gt()}});e.append(r.el),ke=r.el,Ae=r.input;let i=Re(`Fine-tune`,G),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=G?``:`none`;let o=()=>{ke?.classList.toggle(`k-slider--disabled`,G),Ae&&(Ae.disabled=G)};o(),i.addEventListener(`click`,()=>{G=!G,a.style.display=G?``:`none`,i.classList.toggle(`topo-disclosure--open`,G),i.setAttribute(`aria-expanded`,String(G)),o()});let s=(e,t,r,i,o)=>{a.append(n({label:t,min:r,max:i,step:o,value:Te[e],format:e=>o>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Te[e]=t,gt(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(i,a,dt);let c=Re(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Pe(e,!1,e=>{je[t]=e,V?.setDebugOverlay(Y,je)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=n({label:`Stage`,min:0,max:p.length,step:1,value:Me,format:m,onInput:e=>{Me=e,Ne()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Pe(`Diagnostics`,J,e=>{J=e,g(),e?gt():(Y=null,Me=0,h.input.value=`0`,h.setValueText(m(0)),V?.setStage(null),V?.setDebugOverlay(null,je),mt())});u.append(_,d,h.el,$,ft,pt),e.append(c,u),mt(),Ee=N({label:`Save`,icon:`save`,onClick:()=>void _t()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(Ee),e.append(v),Be()}async function gt(e=!1){if(H===null||V===null)return;let t=H.map,n=e||G?{...Te}:nt(K,Te);J&&(n.debug=!0),Se?.abort();let r=new AbortController;Se=r;let i=window.setTimeout(()=>{Se===r&&(dt.style.display=``)},300);try{let e=await u(t,n,{signal:r.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,U=_(e),V.setTopology(U),Y=J?e.debug??null:null,V.setDebugOverlay(Y,je),Ne(),mt(),Be();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||p(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{Se===r&&(Se=null,clearTimeout(i),dt.style.display=`none`)}}async function _t(){if(U===null||U.segments.length===0){p(`No topology to save`,{error:!0});return}await i.setTopology(r,U),H&&(H.topology=U),De=Z(U),Be(),p(`Topology saved`)}async function vt(){if(!H)return;let e=await i.getObservations(r);if(!e){p(`This map kept no capture data`,{error:!0});return}let t=fe({name:H.name,map:H.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:F.version??null,gitCommit:F.gitCommit,gitDirty:F.gitDirty},solver:{version:null,wasmSha256:null},device:de()}),n=await ue.save(t);p(n?`Capture bundle saved (${n.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,n?{}:{error:!0})}function yt(){if(ae)return;let e=o.preview||H===null?null:W.get(r);if(L.hidden=e===null,z.disabled=B,e===null)return;let t=B?`Sending the map to the lamp…`:`${me} ${e.reason}`;R.textContent!==t&&(R.textContent=t);let n=y.client;!e.maybeThere||B||!n?.isConnected||re===n.welcome||(re=n.welcome,se.probe(n).then(e=>{!ae&&`info`in e&&e.info.mapId===H?.map.mapId&&W.clear(r)}))}async function bt(){if(B)return;let e=y.client;if(e===null||!e.isConnected){p(`No device connected`,{error:!0}),be();return}if(H!==null){if(f(H.map)){p(E,{error:!0,ms:9e3});return}B=!0,yt();try{let t=await W.trySend(e,H.map,W.get(r)?.maybeThere);if(W.record(r,t),t!==null)return;U&&U.segments.length>0&&await e.submitTopology(U);let n=(await i.get(r))?.groups??null,a=_e();n&&n.groups.length>0&&a.supported(e)?(await a.send(e,{...n,mapId:H.map.mapId},H.map.ledCount),p(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):p(`Sent to device`)}catch(e){p(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{B=!1,yt()}}}return{el:c,title:s,details:I,onMount:()=>{M=new ResizeObserver(()=>{Je(),j&&(Q(),qe())}),M.observe(b),M.observe(S),o.preview||(M.observe(T),M.observe(O)),o.preview||(ne=[W.subscribe(yt),y.subscribe(yt)]),He()},onUnmount:()=>{ae=!0;for(let e of ne)e();M?.disconnect(),oe?.(),Se?.abort(),q?.dispose(),V?.stop(),V=null}}}export{it as MapDetailScreen};