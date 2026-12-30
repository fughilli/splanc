import{An as e,Ao as t,Bi as n,Cn as r,Dl as i,Dn as a,En as o,Fi as s,Fn as c,Ii as l,In as u,Ln as d,Mi as f,Mn as p,Nn as m,On as h,Pi as g,Pn as _,Rn as v,Rt as y,Tn as b,Ui as x,Vi as S,X as C,Y as w,Yd as T,Yn as E,dl as D,fl as O,fr as k,gl as A,jl as j,jn as ee,kn as M,kr as N,ul as P,vl as F,wl as I,xl as L,zi as te,zt as R}from"./app-startup-C6VSfjQT.js";import{a as z,c as B,i as V,l as H,n as U,o as W,r as ne,s as re,t as G}from"./ledGroups-DAPETH7V.js";import{o as ie,r as ae,s as oe}from"./deviceMapCard-C9lWqa3K.js";import{a as se,m as ce,p as le,t as ue}from"./debugMode-DnfTgtNT.js";import{t as de}from"./saveFile-CHdo0iew.js";import{a as fe,i as pe,n as me,o as he,s as ge}from"./groupDevice-BWQK5Vpf.js";import{r as _e}from"./deviceSheet-yDrc3Ols.js";function K(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${K(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,n){let a=t?structuredClone(t):null,o=document.createElement(`div`);o.className=`mesh-panel`;let s=document.createElement(`div`);s.className=`topo-head`,s.textContent=`Digital twin · mesh overlay`;let c=document.createElement(`p`);c.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let l=document.createElement(`input`);l.type=`file`,l.accept=`.obj,.stl`,l.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),o.append(s,c,l,u,d);let f=()=>{n(a),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!a){d.textContent=`No mesh attached`;return}d.textContent=`${a.name} · ${a.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?a.scale:a[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!a||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?a.scale=t:a[e][n]=t,f())}),t.append(r),u.append(t)}}let t=document.createElement(`label`),o=document.createElement(`input`);o.type=`checkbox`,o.checked=a.visible,t.append(o,` Show mesh`),o.addEventListener(`change`,()=>{a&&(a.visible=o.checked,f())}),t.className=`mesh-visible`;let s=document.createElement(`div`);s.className=`topo-btns mesh-btns`,u.append(t,s),s.append(P({label:`Reset alignment`,onClick:()=>{a&&(a.translation=[0,0,0],a.rotation=[0,0,0],a.scale=1,p(),f())}}),P({label:`Save mesh`,onClick:()=>{r.setMesh(e,a).then(()=>{d.textContent=`Mesh saved`}).catch(e=>i(String(e),{error:!0}))}}),P({label:`Remove mesh`,variant:`danger`,onClick:()=>{r.setMesh(e,null).then(()=>{a=null,n(null),p()}).catch(e=>i(String(e),{error:!0}))}}))}return l.addEventListener(`change`,()=>{let e=l.files?.[0];if(e){if(e.size>20*1024*1024){i(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),l.value=``;return}e.arrayBuffer().then(t=>{a=k(new Uint8Array(t),e.name),p(),f()}).catch(e=>i(String(e),{error:!0})).finally(()=>{l.value=``})}}),p(),o}var xe=!1;function q(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ce=Array.from({length:12},(e,t)=>G(t));function Y(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(p(n,r))return`A group can't go inside itself.`;if(u(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=u(e.groups,r,n);return we({...e,groups:i},t,n)}return o(e.groups).includes(n)?`There's already a group called '${n}'.`:we({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function we(e,t,n){let r=H(e,Math.max(1,t)).filter(e=>(e.path===void 0||p(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(e){q();let t=!1,n=F(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),i.append(a,s,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let d=document.createElement(`span`);d.textContent=`Inside`;let f=document.createElement(`select`),m=document.createElement(`option`);m.value=``,m.textContent=`Top level`,f.append(m);for(let t of o(e.doc.groups)){if(e.moving!==void 0&&p(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,f.append(n)}f.value=e.initialParent??``,u.append(d,f),r.append(i,u);let h=e.initialColor??Ce[0],g=null;e.showColor!==!1&&(g=Ee(h,e=>h=e).el,r.append(g));let _=P({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(P({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(v),n.body.append(r);let y=()=>{let e=B(s.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},b=()=>{let t=y(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?Y(e.doc,e.ledCount,t,e.moving):null;l.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return s.addEventListener(`input`,b),f.addEventListener(`change`,b),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=y();Y(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,h))}),b(),C()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ce){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=w({value:l(a),title:`Group colour`,display:E,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function De(e,t,n){q();let r=F(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ee(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(P({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(e,t,n,r,i=X(e,t,n)){q();let a=F(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(P({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function ke(e,t,n){q();let r=F(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(P({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ae(e,t,n){q();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(j(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(C()){let n=F(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(t){q();let n=F(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${t.next.groups.length} group${t.next.groups.length===1?``:`s`} to ${t.deviceName}.`;let a=e(t.before??[],t.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=je(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),t.before===null&&t.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=P({label:`Send`,icon:`map-to-device`,block:!0}),m=P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,t.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),r.append(i,o,d,f,h),n.body.append(r)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){q();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),o=`lasso`,s=!1,l=!0,u=e.topology?.associations??[],f=document.createElement(`div`);f.className=`gsel`;let p=document.createElement(`div`);p.className=`gsel-top`;let m=document.createElement(`button`);m.type=`button`,m.className=`k-btn k-btn--quiet gsel-cancel`,m.append(j(`close`));let h=document.createElement(`span`);h.textContent=`Cancel`,m.append(h);let g=document.createElement(`div`);g.className=`gsel-title`;let _=document.createElement(`b`);_.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let y=document.createElement(`span`);y.className=`gsel-count`,y.setAttribute(`aria-live`,`polite`),g.append(_,y),p.append(m,g);let b=document.createElement(`div`);b.className=`gsel-bar`,b.setAttribute(`role`,`toolbar`),b.setAttribute(`aria-label`,`Select LEDs`);let x=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(j(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},S=document.createElement(`div`);S.className=`gsel-row gsel-tools`;let C=new Map;for(let e of Ne){let t=x(e.label,e.icon,()=>L(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&u.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),C.set(e.id,t),S.append(t)}let w=document.createElement(`div`);w.className=`gsel-row gsel-actions`;let T=document.createElement(`div`);T.className=`gsel-seg`,T.setAttribute(`role`,`radiogroup`),T.setAttribute(`aria-label`,`Add or remove`),T.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,R()}),n},D=E(`Add`,!1),O=E(`Remove`,!0);T.append(D,O);let k=x(`Invert`,`invert`,()=>{n=ee(n,t),R()});k.title=`Invert (I)`;let A=x(`Clear`,`eraser`,()=>{n=new Set,R()}),M=document.createElement(`button`);M.type=`button`,M.className=`k-btn gsel-next`,M.textContent=e.nextLabel,M.title=`${e.nextLabel} (Enter)`,M.addEventListener(`click`,()=>{if(M.disabled)return;let t=[...n].sort((e,t)=>e-t);V(),e.onNext(t)}),w.append(T,k,A,M);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(j(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{l=!l,R()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),b.append(S,w,N),f.append(p,b);function L(t){if(t===`segment`&&u.length===0){i(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,s,(t,r)=>{n=a(n,c(t,r,e.map.ledCount),s?`remove`:`add`),R()});return}o=t,R()}let te=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;n=a(n,v(u,t),s?`remove`:`add`)}else n=t===`toggle`?a(n,e,`toggle`):a(n,e,s||t===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of C){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),O.setAttribute(`aria-checked`,String(s)),P.setAttribute(`aria-pressed`,String(l)),P.setAttribute(`aria-checked`,String(l));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,te),e.view.selectionNearestSide=l,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let i=n.size,a=d(n);y.textContent=`${i} LED${i===1?``:`s`}`+(a>1?` · ${a} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),M.disabled=(e.requireSome??!0)&&i===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),H();else if(n===`enter`)e.preventDefault(),M.click();else if(n===`i`)k.click();else{let e=Ne.find(e=>e.key===n);e&&L(e.id)}},B=!0;function V(){B&&(B=!1,document.removeEventListener(`keydown`,z),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),f.remove())}function H(){V(),e.onCancel()}return m.addEventListener(`click`,H),e.screenEl.classList.add(`detail--selecting`),e.stage.append(f),document.addEventListener(`keydown`,z),R(),{close:V,ids:()=>[...n].sort((e,t)=>e-t),el:f}}function Fe(e,t,n=o(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return G(i<0?0:i)}function Ie(e,t,n,r){let i=o(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=ne(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(z(e).groups);function Le(e){q();let n=()=>e.map().ledCount,a=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},s=a,c=Z(a),l=re(a,n()),f=null,p=!1,g=null,v=null,y=document.createElement(`div`);y.className=`grp-panel`;let b=document.createElement(`div`);b.className=`grp-head`;let S=document.createElement(`div`),C=document.createElement(`div`);C.className=`grp-head-title`,C.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,S.append(C,w);let T=A(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=H();if(a.groups.length===0)return;let t=o(a.groups).length;Oe(``,0,e,()=>L({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],T)});b.append(S,T);let E=document.createElement(`div`);E.className=`grp-banner`,E.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let k=document.createElement(`div`);k.className=`grp-footer`;let j=P({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),ee=P({label:`Save`,icon:`save`,onClick:()=>void pe()});k.append(j,ee);let F=P({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});F.classList.add(`grp-send`),F.style.display=`none`;let I=document.createElement(`p`);I.className=`gsheet-note`,I.style.display=`none`,y.append(b,E,D,O,k,F,I);function L(e,t=!0){a=e,l=re(a,n()),(!t||f!==null&&!l.byPath.has(f))&&(f=null),B()}function R(){let t=e.view();if(t){if(!p){t.setGroupColors(null);return}t.setGroupColors(Ie(a,l,e.map(),f))}}function B(){let t=o(a.groups);w.textContent=a.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${H()} of ${n()} LEDs grouped`,D.innerHTML=``;for(let e of t)D.append(ne(e,t));if(D.style.display=t.length?``:`none`,O.style.display=t.length?`none`:``,!t.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}ee.disabled=Z(a)===c,R(),e.onLayout()}function H(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function ne(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(f===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(M(e))),n.dataset.path=e;let r=a.groups.find(t=>t.path===e),i=l.byPath.get(e),o=i?i.members.length:0,s=r?W(r.ranges):[],c=i?i.children.length:0,u=document.createElement(`button`);u.type=`button`,u.className=`grp-swatch`,u.title=`Colour of ${e}`,u.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=J(Fe(a,e,t)),u.append(p),u.addEventListener(`click`,()=>ue(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(f===e));let g=document.createElement(`span`);g.className=`grp-name`+(r?``:` grp-name--implicit`),g.textContent=m(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=d(s);_.textContent=`${o} LED${o===1?``:`s`}`+(c?` · ${c} subgroup${c===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{f=f===e?null:e,B()});let y=A(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Ae(e,ie(e),y)),n.append(u,h,y),n}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ae(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function oe(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,t){let r=o(a.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:n(),initialParent:t,initialColor:G(r.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,t)}),onConfirm:(t,n)=>{let r=V({...a,groups:[...a.groups,{path:t,ranges:U(e),color:n}]});f=t,L(r),i(`Group '${t}' created: ${e.length} LEDs`)}})}function ce(e){let t=a.groups.find(t=>t.path===e),n=t?W(t.ranges):[],r=new Set(n),i=l.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{L({...a,groups:ae(e,{ranges:U(t)})}),f=e,B()}})}function le(e,t){Te({title:t,doc:a,ledCount:n(),initialName:m(e),initialParent:_(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=u(a.groups,e,t);n!==null&&(f!==null&&(f===e||f.startsWith(e+`.`))&&(f=t+f.slice(e.length)),L({...a,groups:n}))}})}function ue(e){De(`Colour of ${e}`,Fe(a,e),t=>L({...a,groups:ae(e,{color:t})}))}function de(e){let t=o(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,l.byPath.get(e)?.members.length??0,()=>{L({...a,groups:h(a.groups,e)},!1),i(`Deleted '${e}'`)})}function fe(t){let n=e.view();if(!n)return;g?.close();let r=f;f=null,R(),g=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{g=null,t.onNext(e)},onCancel:()=>{g=null,f=r,B()}})}async function pe(){let t=z({...a,mapId:e.map().mapId});await r.setGroups(e.mapId,t.groups.length?t:null),s=t,c=Z(a),B(),i(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let he=me();function ge(){let t=N.client;if(!t?.isConnected){i(`No device connected`,{error:!0});return}if(x(e.map())){i(te,{error:!0});return}let r=z({...a,mapId:e.map().mapId});if(v&&v.mapId!==r.mapId){i(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:t.welcome?.deviceName||`the device`,before:v?.groups?.groups??(v&&v.groupsHash===0?[]:null),deviceHasGroups:(v?.groupsHash??0)!==0,next:r,send:async()=>{Z(a)!==c&&await pe();let e=await he.send(t,r,n());return v=await he.read(t).catch(()=>v),K(),e}})}function _e(){let t=N.client;if(F.style.display=`none`,I.style.display=`none`,!t?.isConnected){v=null,K();return}if(!he.supported(t)){I.style.display=``,I.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}F.style.display=``,he.read(t).then(e=>{v=e,K()}).catch(()=>{v=null,K()}),e.onLayout()}function K(){E.innerHTML=``;let n=z({...s,mapId:e.map().mapId}),r=n.groups.length?t(n):0,a=v!==null&&v.mapId===n.mapId&&v.groupsHash!==r;if(E.style.display=a?``:`none`,a&&v){let t=v,r=t.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,r===void 0?t.groupsHash===0?`The fixture has no groups; this map has ${n.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${n.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(P({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=N.client;t?.isConnected&&he.pull(t).then(async t=>{v=t,L({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await pe(),K()}).catch(e=>i(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),P({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),E.append(a,s)}e.onLayout()}return B(),{el:y,activate:()=>{p=!0,R(),_e()},deactivate:()=>{p=!1,f=null,g?.close(),g=null,B()},newGroup:()=>oe(),dirty:()=>Z(a)!==c,dispose:()=>{g?.close(),g=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=re(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=N.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:r}=e,a=F(`Export map`,{desktop:`details`}),o=ze(n),s=null,c=`y`,l=()=>{let e=Ue(n,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=O({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=O({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,n,r)=>{try{de(r(),Je(t,e),n)}catch(e){i(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(P({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>Ge(n,{topology:r,channels:s,up:c,groups:e.groups??null}))}),P({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>qe(n,{name:t,topology:r,channels:s}))})),a.body.append(u,g),Ze(o).then(e=>{e&&(s=e,l())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(e,t,a={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=a.preview?`Device map`:a.topologyOpen?`Topology`:a.groupsOpen?`Groups`:`Map`;let c=document.createElement(`div`);c.className=`screen screen--detail`;let u=document.createElement(`canvas`);u.className=`detail-canvas`,u.width=640,u.height=420;let d=document.createElement(`div`);d.className=`detail-meta metric`;let p=document.createElement(`div`);p.className=`detail-viewtoggles`;let m=document.createElement(`div`);m.className=`detail-stage`,m.append(u,p,d);let h=document.createElement(`div`);h.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Ve,{passive:!0});let v=document.createElement(`div`);v.className=`detail-tools`,v.setAttribute(`role`,`group`),v.setAttribute(`aria-label`,a.preview?`Map actions`:`Map editor tools`);let C=I();a.preview||v.append(C.el),_.append(v);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,Ve,{passive:!0});let E=a.preview?v:document.createElement(`div`);a.preview||(E.className=`detail-tools detail-actions`,E.setAttribute(`role`,`group`),E.setAttribute(`aria-label`,`Map actions`),w.append(E));let O={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},k=null,A=null,ee=document.createElement(`div`);ee.className=`detail-panelregion`,ee.append(O.xform.el,O.topo.el,O.groups.el,O.mesh.el),a.preview||h.append(ee),h.append(_),a.preview||h.append(w);let M=document.createElement(`div`);M.className=`detail-controls`,M.append(h),c.append(m,M);let F=!1,te=!1,z=null,B,V=null,H=null,U=null,W=!1,ne=.5,re={...$e},G=null,de=null,ve=``,xe=null,q=null,Se=null,J=!1,Ce={coincident:!1,edges:!1,chords:!1},Y=null,we=0,Te=()=>{let e=Y?.stages??[];z?.setStage(we>0?e[we-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(j(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(j(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=O[e],i=X(t,n,t=>{let n=k===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),i(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(j(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!de)return;let e=je(H);de.disabled=e===`none`||e===ve},Ne=()=>{xe&&(xe.disabled=!F)};async function Pe(){if(a.preview)return Fe();let n=await r.get(t);if(te)return;if(!n){M.hidden=!0,c.replaceChildren(D(`Map not found.`));return}V=n,o.textContent=V.name||`Map`,o.title=o.textContent,N.setSelectedMap(t);let i=V.map;z=new b(u,i),z.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,z.setTrajectory(i.trajectory??null),z.setMesh(V.mesh??null),z.start(),d.textContent=`${i.ledCount} LEDs · rms ${(V.rmsReprojPx||0).toFixed(1)} px · ${new Date(V.updatedAt).toLocaleDateString()}`+(x(i)?` · ${S}`:``),p.append(De(`grid`,`Grid`,z.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,z.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{z&&(z.showTrajectory=e)})),O.mesh.content.append(be(t,V.mesh??null,e=>z?.setMesh(e))),G=Le({mapId:t,map:()=>V.map,topology:()=>H??V?.topology??null,view:()=>z,screenEl:c,stage:m,initial:V.groups??null,onLayout:()=>ze()}),O.groups.content.append(G.el),v.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),E.append(X(`download`,`Export`,()=>{V&&Re(V,H??V.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let s=V.map.leds.length===0;E.append(ke(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),s?`This map has no solved LEDs to register a new scan to.`:null)),ue()&&E.append(ke(X(`alert`,`Bundle`,()=>void ut()),V.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(E,V.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(f(t))),V.topology&&V.topology.segments.length>0&&(H=R(V.topology),z.setTopology(H)),ve=je(V.topology??null),st(),a.topologyOpen?He(`topo`):a.groupsOpen&&He(`groups`)}function Fe(){if(V=oe(),V===null){M.hidden=!0,c.replaceChildren(D(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=V.map;z=new b(u,t),z.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,z.setTrajectory(t.trajectory??null),z.start();let n=ie.lastPulled()?.info;d.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),p.append(De(`grid`,`Grid`,z.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,z.showTriad,e=>Z(`showTriad`,e))),V.topology&&V.topology.segments.length>0&&(H=R(V.topology),z.setTopology(H));let r=document.createElement(`p`);r.className=`detail-preview-note`;let a=x(t);r.textContent=a?S:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=P({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let t=N.client;if(!t?.isConnected){i(`No device connected`,{error:!0}),o.disabled=!1;return}ie.save(t).then(t=>{i(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{o.disabled=!1,i(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(v.append(X(`download`,`Export`,()=>{V&&Re(V,H??null)})),a){M.prepend(D(r));return}Ie(v,`Calibrate`,()=>void ae(t=>e.navigate(t))),M.prepend(D(r,o))}function Ie(e,t,n){if(te)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function c(){let t=N.client,n=t?.isConnected&&s(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===a)return;i=n,a=c;let u=++o,d=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let f=l(n);f===void 0&&r.remove(),d(f),g(n).then(e=>{u===o&&d(e)})}let u=N.subscribe(c);B=()=>{o++,u()},c()}function Z(e,t){z&&(z[e]=t)}let Re=async(e,n)=>{let i=(await r.get(t).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:n,groups:i})};function ze(){let e=k?O[k].content.offsetHeight:0;ee.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){C.position(k?O[k].tool:null)}function Ve(){for(let[e,t]of[[_,v],[w,E]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=k?O[k]:null,n=e?O[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(O)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),c.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),ze(),Be(),e===`topo`&&H===null&&ct()}let Ue=!1;function We(){F=!0,Me(),Ne()}function Q(e){if(V===null)return;let t=ge(V.map,H??void 0,e);V.map=t.map,t.topology&&(H=t.topology),z?.update(V.map),H&&z?.setTopology(H),We()}function Ge(e){if(V===null)return;let t=Ke(),n=V.map,r=H??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ge(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(V.map=n,r&&(H=r),z?.update(V.map),H&&z?.setTopology(H),We())}function Ke(){let e=V?fe(V.map):null;return e?e.centroid:[0,0,0]}function qe(){if(V===null)return;let e=he(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),z?.update(V.map),H&&z?.setTopology(H),We(),i(`Centered on origin`)}function Je(){if(V===null)return;let e=pe(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),z?.update(V.map),H&&z?.setTopology(H),We(),i(`Scaled to unit box`)}async function Ye(){let e=await r.get(t);e&&(V=e,H=e.topology&&e.topology.segments.length>0?e.topology:null,z?.update(V.map),z?.setTopology(H),F=!1,Me(),Ne(),i(`Reverted edits`))}async function Xe(){V===null||!F||(await r.setMap(t,V.map,H??void 0),F=!1,Ne(),ve=je(H),Me(),i(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=P({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));xe=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),xe),O.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=Y;$.textContent=ye(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${K(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=O.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=L({label:`Cleanup`,min:0,max:1,step:.02,value:ne,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ne=e,ct()}});e.append(n.el),q=n.el,Se=n.input;let r=Ae(`Fine-tune`,W),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=W?``:`none`;let a=()=>{q?.classList.toggle(`k-slider--disabled`,W),Se&&(Se.disabled=W)};a(),r.addEventListener(`click`,()=>{W=!W,i.style.display=W?``:`none`,r.classList.toggle(`topo-disclosure--open`,W),r.setAttribute(`aria-expanded`,String(W)),a()});let o=(e,t,n,r,a)=>{i.append(L({label:t,min:n,max:r,step:a,value:re[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{re[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=Ae(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Ee(e,!1,e=>{Ce[t]=e,z?.setDebugOverlay(Y,Ce)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:Y?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=L({label:`Stage`,min:0,max:f.length,step:1,value:we,format:p,onInput:e=>{we=e,Te()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),m.el.classList.toggle(`topo-debug-layers--off`,!J)};h();let g=Ee(`Diagnostics`,J,e=>{J=e,h(),e?ct():(Y=null,we=0,m.input.value=`0`,m.setValueText(p(0)),z?.setStage(null),z?.setDebugOverlay(null,Ce),ot())});l.append(g,u,m.el,$,it,at),e.append(s,l),ot(),de=P({label:`Save`,icon:`save`,onClick:()=>void lt()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(de),e.append(_),Me()}async function ct(e=!1){if(V===null||z===null)return;let t=V.map,n=e||W?{...re}:et(ne,re);J&&(n.debug=!0),U?.abort();let r=new AbortController;U=r;let a=window.setTimeout(()=>{U===r&&(rt.style.display=``)},300);try{let e=await y(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,H=R(e),z.setTopology(H),Y=J?e.debug??null:null,z.setDebugOverlay(Y,Ce),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||i(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{U===r&&(U=null,clearTimeout(a),rt.style.display=`none`)}}async function lt(){if(H===null||H.segments.length===0){i(`No topology to save`,{error:!0});return}await r.setTopology(t,H),V&&(V.topology=H),ve=je(H),Me(),i(`Topology saved`)}async function ut(){if(!V)return;let e=await r.getObservations(t);if(!e){i(`This map kept no capture data`,{error:!0});return}let n=le({name:V.name,map:V.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:T.version??null,gitCommit:T.gitCommit,gitDirty:T.gitDirty},solver:{version:null,wasmSha256:null},device:ce()}),a=await se.save(n);i(a?`Capture bundle saved (${a.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,a?{}:{error:!0})}async function dt(){let e=N.client;if(e===null||!e.isConnected){i(`No device connected`,{error:!0}),_e();return}if(V!==null){if(x(V.map)){i(n,{error:!0,ms:9e3});return}try{await e.submitMap(V.map),H&&H.segments.length>0&&await e.submitTopology(H);let n=(await r.get(t))?.groups??null,a=me();n&&n.groups.length>0&&a.supported(e)?(await a.send(e,{...n,mapId:V.map.mapId},V.map.ledCount),i(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):i(`Sent to device`)}catch(e){i(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:c,title:o,details:M,onMount:()=>{A=new ResizeObserver(()=>{Ve(),k&&(ze(),Be())}),A.observe(_),A.observe(v),a.preview||(A.observe(w),A.observe(E)),Pe()},onUnmount:()=>{te=!0,A?.disconnect(),B?.(),U?.abort(),G?.dispose(),z?.stop(),z=null}}}export{nt as MapDetailScreen};