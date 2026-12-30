import{Al as e,An as t,Bi as n,Cl as r,Cn as i,Dn as a,El as o,En as s,Fi as c,Fn as l,Ii as u,In as d,Jd as f,Ln as p,Mi as m,Mn as h,Nn as g,On as _,Pi as v,Pn as y,Rn as b,Rt as x,Tn as S,Ui as ee,Vi as te,X as C,Y as w,Yn as T,_l as E,bl as ne,dl as D,fr as O,hl as k,jn as A,kn as j,ko as M,kr as N,ll as P,ul as F,zi as re,zt as I}from"./app-startup-DZGUCt18.js";import{a as L,c as R,i as z,l as B,n as V,o as H,r as ie,s as U,t as W}from"./ledGroups-DAPETH7V.js";import{o as ae,r as oe,s as se}from"./deviceMapCard-WJbGIUA_.js";import{a as ce,m as le,p as ue,t as de}from"./debugMode-DoX8KL4f.js";import{t as fe}from"./saveFile-CHdo0iew.js";import{a as pe,i as me,n as he,o as ge,s as _e}from"./groupDevice-n1KgMW8W.js";import{r as ve}from"./deviceSheet-9UmWyO37.js";function ye(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function be(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function xe(e){let t=e.coincident.length,n=be(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ye(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function Se(e,t,n){let r=t?structuredClone(t):null,a=document.createElement(`div`);a.className=`mesh-panel`;let s=document.createElement(`div`);s.className=`topo-head`,s.textContent=`Digital twin · mesh overlay`;let c=document.createElement(`p`);c.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let l=document.createElement(`input`);l.type=`file`,l.accept=`.obj,.stl`,l.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),a.append(s,c,l,u,d);let f=()=>{n(r),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!r){d.textContent=`No mesh attached`;return}d.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,f())}),t.append(i),u.append(t)}}let t=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=r.visible,t.append(a,` Show mesh`),a.addEventListener(`change`,()=>{r&&(r.visible=a.checked,f())}),t.className=`mesh-visible`;let s=document.createElement(`div`);s.className=`topo-btns mesh-btns`,u.append(t,s),s.append(P({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,p(),f())}}),P({label:`Save mesh`,onClick:()=>{i.setMesh(e,r).then(()=>{d.textContent=`Mesh saved`}).catch(e=>o(String(e),{error:!0}))}}),P({label:`Remove mesh`,variant:`danger`,onClick:()=>{i.setMesh(e,null).then(()=>{r=null,n(null),p()}).catch(e=>o(String(e),{error:!0}))}}))}return l.addEventListener(`change`,()=>{let e=l.files?.[0];if(e){if(e.size>20*1024*1024){o(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),l.value=``;return}e.arrayBuffer().then(t=>{r=O(new Uint8Array(t),e.name),p(),f()}).catch(e=>o(String(e),{error:!0})).finally(()=>{l.value=``})}}),p(),a}var Ce=!1;function G(){if(Ce||typeof document>`u`)return;Ce=!0;let e=document.createElement(`style`);e.textContent=we,document.head.appendChild(e)}var we=`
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
`;function K(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Te=Array.from({length:12},(e,t)=>W(t));function q(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(h(n,r))return`A group can't go inside itself.`;if(d(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=d(e.groups,r,n);return J({...e,groups:i},t,n)}return s(e.groups).includes(n)?`There's already a group called '${n}'.`:J({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function J(e,t,n){let r=B(e,Math.max(1,t)).filter(e=>(e.path===void 0||h(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Ee(e){G();let t=!1,n=E(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),i.append(a,o,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let d=document.createElement(`span`);d.textContent=`Inside`;let f=document.createElement(`select`),p=document.createElement(`option`);p.value=``,p.textContent=`Top level`,f.append(p);for(let t of s(e.doc.groups)){if(e.moving!==void 0&&h(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,f.append(n)}f.value=e.initialParent??``,u.append(d,f),r.append(i,u);let m=e.initialColor??Te[0],g=null;e.showColor!==!1&&(g=De(m,e=>m=e).el,r.append(g));let _=P({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(P({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(v),n.body.append(r);let y=()=>{let e=R(o.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},b=()=>{let t=y(),n=o.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?q(e.doc,e.ledCount,t,e.moving):null;l.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return o.addEventListener(`input`,b),f.addEventListener(`change`,b),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=y();q(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,m))}),b(),C()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function De(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Te){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,K(e)),n.dataset.c=String(e),n.style.background=K(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=w({value:l(a),title:`Group colour`,display:T,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function Oe(e,t,n){G();let r=E(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(De(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(P({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Y(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function ke(e,t,n,r,i=Y(e,t,n)){G();let a=E(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(P({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Ae(e,t,n){G();let r=E(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(P({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function je(t,n,r){G();let i=(t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gmenu-item`+(t.danger?` gmenu-item--danger`:``),r.append(e(t.icon));let i=document.createElement(`span`);return i.textContent=t.label,r.append(i),r.addEventListener(`click`,()=>{n(),t.onClick()}),r};if(C()){let e=E(t),r=document.createElement(`div`);r.className=`gsheet gmenu-list`,r.style.gap=`var(--sp-2)`;for(let t of n){let n=i(t,e.close);n.style.minHeight=`48px`,r.append(n)}e.body.append(r);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,t);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of n)a.append(i(e,s));document.body.append(a);let c=r.getBoundingClientRect(),l=a.offsetWidth,u=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,a.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function Me(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function X(e){G();let n=E(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=t(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Me(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=P({label:`Send`,icon:`map-to-device`,block:!0}),m=P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),r.append(i,o,d,f,h),n.body.append(r)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(t){G();let n=t.map.leds.map(e=>e.id),r=new Set(t.initial??[]),i=new Set(t.locked??[]),s=`lasso`,c=!1,u=!0,d=t.topology?.associations??[],f=document.createElement(`div`);f.className=`gsel`;let m=document.createElement(`div`);m.className=`gsel-top`;let h=document.createElement(`button`);h.type=`button`,h.className=`k-btn k-btn--quiet gsel-cancel`,h.append(e(`close`));let g=document.createElement(`span`);g.textContent=`Cancel`,h.append(g);let _=document.createElement(`div`);_.className=`gsel-title`;let v=document.createElement(`b`);v.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let y=document.createElement(`span`);y.className=`gsel-count`,y.setAttribute(`aria-live`,`polite`),_.append(v,y),m.append(h,_);let x=document.createElement(`div`);x.className=`gsel-bar`,x.setAttribute(`role`,`toolbar`),x.setAttribute(`aria-label`,`Select LEDs`);let S=(t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`gsel-tool`,i.append(e(n));let a=document.createElement(`span`);return a.textContent=t,i.append(a),i.addEventListener(`click`,r),i},ee=document.createElement(`div`);ee.className=`gsel-row gsel-tools`;let te=new Map;for(let e of Ne){let t=S(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&d.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),te.set(e.id,t),ee.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{c=t,I()}),n},E=T(`Add`,!1),ne=T(`Remove`,!0);w.append(E,ne);let D=S(`Invert`,`invert`,()=>{r=A(r,n),I()});D.title=`Invert (I)`;let O=S(`Clear`,`eraser`,()=>{r=new Set,I()}),k=document.createElement(`button`);k.type=`button`,k.className=`k-btn gsel-next`,k.textContent=t.nextLabel,k.title=`${t.nextLabel} (Enter)`,k.addEventListener(`click`,()=>{if(k.disabled)return;let e=[...r].sort((e,t)=>e-t);z(),t.onNext(e)}),C.append(w,D,O,k);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(e(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{u=!u,I()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),x.append(ee,C,j),f.append(m,x);function F(e){if(e===`segment`&&d.length===0){o(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(e===`range`){Ae(t.map.ledCount,c,(e,n)=>{r=a(r,l(e,n,t.map.ledCount),c?`remove`:`add`),I()});return}s=e,I()}let re=(e,t)=>{if(s===`segment`){let t=e[0];if(t===void 0)return;r=a(r,b(d,t),c?`remove`:`add`)}else r=t===`toggle`?a(r,e,`toggle`):a(r,e,c||t===`remove`?`remove`:`add`);I()};function I(){for(let[e,t]of te){let n=e===s;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!c)),ne.setAttribute(`aria-checked`,String(c)),M.setAttribute(`aria-pressed`,String(u)),M.setAttribute(`aria-checked`,String(u));let e=s===`lasso`||s===`box`?s:`tap`;t.view.setSelectionTool(e,re),t.view.selectionNearestSide=u,t.view.setSelectedLeds(r),t.view.setLockedLeds(i.size?i:null);let n=r.size,a=p(r);y.textContent=`${n} LED${n===1?``:`s`}`+(a>1?` · ${a} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),k.disabled=(t.requireSome??!0)&&n===0}let L=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),B();else if(n===`enter`)e.preventDefault(),k.click();else if(n===`i`)D.click();else{let e=Ne.find(e=>e.key===n);e&&F(e.id)}},R=!0;function z(){R&&(R=!1,document.removeEventListener(`keydown`,L),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),f.remove())}function B(){z(),t.onCancel()}return h.addEventListener(`click`,B),t.screenEl.classList.add(`detail--selecting`),t.stage.append(f),document.addEventListener(`keydown`,L),I(),{close:z,ids:()=>[...r].sort((e,t)=>e-t),el:f}}function Fe(e,t,n=s(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return W(i<0?0:i)}function Ie(e,t,n,r){let i=s(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=K(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=ie(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=K(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(L(e).groups);function Le(e){G();let t=()=>e.map().ledCount,n=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},r=n,a=Z(n),c=U(n,t()),l=null,u=!1,f=null,m=null,h=document.createElement(`div`);h.className=`grp-panel`;let v=document.createElement(`div`);v.className=`grp-head`;let b=document.createElement(`div`),x=document.createElement(`div`);x.className=`grp-head-title`,x.textContent=`Groups`;let S=document.createElement(`div`);S.className=`grp-head-meta`,b.append(x,S);let te=k(`more`,{title:`More`,onClick:()=>je(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=B();if(n.groups.length===0)return;let t=s(n.groups).length;ke(``,0,e,()=>F({...n,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],te)});v.append(b,te);let C=document.createElement(`div`);C.className=`grp-banner`,C.style.display=`none`;let w=document.createElement(`ul`);w.className=`grp-tree`,w.setAttribute(`aria-label`,`LED groups`);let T=document.createElement(`div`);T.className=`grp-empty`;let E=document.createElement(`div`);E.className=`grp-footer`;let ne=P({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>se()}),D=P({label:`Save`,icon:`save`,onClick:()=>void me()});E.append(ne,D);let O=P({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>_e()});O.classList.add(`grp-send`),O.style.display=`none`;let A=document.createElement(`p`);A.className=`gsheet-note`,A.style.display=`none`,h.append(v,C,w,T,E,O,A);function F(e,r=!0){n=e,c=U(n,t()),(!r||l!==null&&!c.byPath.has(l))&&(l=null),R()}function I(){let t=e.view();if(t){if(!u){t.setGroupColors(null);return}t.setGroupColors(Ie(n,c,e.map(),l))}}function R(){let r=s(n.groups);S.textContent=n.groups.length===0?`No groups yet`:`${r.length} group${r.length===1?``:`s`} · ${B()} of ${t()} LEDs grouped`,w.innerHTML=``;for(let e of r)w.append(ie(e,r));if(w.style.display=r.length?``:`none`,T.style.display=r.length?`none`:``,!r.length){T.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,T.append(e)}D.disabled=Z(n)===a,I(),e.onLayout()}function B(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function ie(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(l===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(j(e))),r.dataset.path=e;let i=n.groups.find(t=>t.path===e),a=c.byPath.get(e),o=a?a.members.length:0,s=i?H(i.ranges):[],u=a?a.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let f=document.createElement(`span`);f.className=`grp-swatch-dot`,f.style.background=K(Fe(n,e,t)),d.append(f),d.addEventListener(`click`,()=>de(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(l===e));let h=document.createElement(`span`);h.className=`grp-name`+(i?``:` grp-name--implicit`),h.textContent=g(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=p(s);_.textContent=`${o} LED${o===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),m.append(h,_),m.addEventListener(`click`,()=>{l=l===e?null:e,R()});let y=k(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>je(e,ae(e),y)),r.append(d,m,y),r}function ae(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>le(e)},{label:`Rename`,icon:`tag`,onClick:()=>ue(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>se(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ue(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>de(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>fe(e)}]}function oe(e,t){let r=n.groups.findIndex(t=>t.path===e);if(r>=0)return n.groups.map((e,n)=>n===r?{...e,...t}:e);let i=-1;n.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=n.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function se(e=``){pe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ce(t,e)})}function ce(e,r){let i=s(n.groups);Ee({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:n,ledCount:t(),initialParent:r,initialColor:W(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>pe({title:`New group`,subtitle:r?`in ${r}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ce(e,r)}),onConfirm:(t,r)=>{let i=z({...n,groups:[...n.groups,{path:t,ranges:V(e),color:r}]});l=t,F(i),o(`Group '${t}' created: ${e.length} LEDs`)}})}function le(e){let t=n.groups.find(t=>t.path===e),r=t?H(t.ranges):[],i=new Set(r),a=c.byPath.get(e)?.members??new Uint32Array;pe({title:`Edit LEDs`,subtitle:e,initial:r,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{F({...n,groups:oe(e,{ranges:V(t)})}),l=e,R()}})}function ue(e,r){Ee({title:r,doc:n,ledCount:t(),initialName:g(e),initialParent:y(e),moving:e,showColor:!1,confirmLabel:r===`Rename`?`Rename`:`Move`,onConfirm:t=>{let r=d(n.groups,e,t);r!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),F({...n,groups:r}))}})}function de(e){Oe(`Colour of ${e}`,Fe(n,e),t=>F({...n,groups:oe(e,{color:t})}))}function fe(e){let t=s(n.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;ke(e,t,c.byPath.get(e)?.members.length??0,()=>{F({...n,groups:_(n.groups,e)},!1),o(`Deleted '${e}'`)})}function pe(t){let n=e.view();if(!n)return;f?.close();let r=l;l=null,I(),f=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{f=null,t.onNext(e)},onCancel:()=>{f=null,l=r,R()}})}async function me(){let t=L({...n,mapId:e.map().mapId});await i.setGroups(e.mapId,t.groups.length?t:null),r=t,a=Z(n),R(),o(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let ge=he();function _e(){let r=N.client;if(!r?.isConnected){o(`No device connected`,{error:!0});return}if(ee(e.map())){o(re,{error:!0});return}let i=L({...n,mapId:e.map().mapId});if(m&&m.mapId!==i.mapId){o(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}X({deviceName:r.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:i,send:async()=>{Z(n)!==a&&await me();let e=await ge.send(r,i,t());return m=await ge.read(r).catch(()=>m),ye(),e}})}function ve(){let t=N.client;if(O.style.display=`none`,A.style.display=`none`,!t?.isConnected){m=null,ye();return}if(!ge.supported(t)){A.style.display=``,A.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}O.style.display=``,ge.read(t).then(e=>{m=e,ye()}).catch(()=>{m=null,ye()}),e.onLayout()}function ye(){C.innerHTML=``;let t=L({...r,mapId:e.map().mapId}),n=t.groups.length?M(t):0,i=m!==null&&m.mapId===t.mapId&&m.groupsHash!==n;if(C.style.display=i?``:`none`,i&&m){let n=m,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(P({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=N.client;t?.isConnected&&ge.pull(t).then(async t=>{m=t,F({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),ye()}).catch(e=>o(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),P({label:`Send mine`,icon:`map-to-device`,onClick:()=>_e()})),C.append(i,s)}e.onLayout()}return R(),{el:h,activate:()=>{u=!0,I(),ve()},deactivate:()=>{u=!1,l=null,f?.close(),f=null,R()},newGroup:()=>se(),dirty:()=>Z(n)!==a,dispose:()=>{f?.close(),f=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=U(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=N.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:r}=e,i=E(`Export map`,{desktop:`details`}),a=ze(n),s=null,c=`y`,l=()=>{let e=Ue(n,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=D({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=D({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,n,r)=>{try{fe(r(),Je(t,e),n)}catch(e){o(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(P({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>Ge(n,{topology:r,channels:s,up:c,groups:e.groups??null}))}),P({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>qe(n,{name:t,topology:r,channels:s}))})),i.body.append(u,g),Ze(a).then(e=>{e&&(s=e,l())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(t,a,s={}){let l=document.createElement(`span`);l.className=`detail-title`,l.textContent=s.preview?`Device map`:s.topologyOpen?`Topology`:s.groupsOpen?`Groups`:`Map`;let d=document.createElement(`div`);d.className=`screen screen--detail`;let p=document.createElement(`canvas`);p.className=`detail-canvas`,p.width=640,p.height=420;let h=document.createElement(`div`);h.className=`detail-meta metric`;let g=document.createElement(`div`);g.className=`detail-viewtoggles`;let _=document.createElement(`div`);_.className=`detail-stage`,_.append(p,g,h);let y=document.createElement(`div`);y.className=`detail-dock`;let b=document.createElement(`div`);b.className=`detail-toolrow`,b.addEventListener(`scroll`,Ve,{passive:!0});let C=document.createElement(`div`);C.className=`detail-tools`,C.setAttribute(`role`,`group`),C.setAttribute(`aria-label`,s.preview?`Map actions`:`Map editor tools`);let w=r();s.preview||C.append(w.el),b.append(C);let T=document.createElement(`div`);T.className=`detail-toolrow detail-actionrow`,T.addEventListener(`scroll`,Ve,{passive:!0});let E=s.preview?C:document.createElement(`div`);s.preview||(E.className=`detail-tools detail-actions`,E.setAttribute(`role`,`group`),E.setAttribute(`aria-label`,`Map actions`),T.append(E));let D={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},O=null,k=null,A=document.createElement(`div`);A.className=`detail-panelregion`,A.append(D.xform.el,D.topo.el,D.groups.el,D.mesh.el),s.preview||y.append(A),y.append(b),s.preview||y.append(T);let j=document.createElement(`div`);j.className=`detail-controls`,j.append(y),d.append(_,j);let M=!1,re=!1,L=null,R,z=null,B=null,V=null,H=!1,ie=.5,U={...$e},W=null,fe=null,be=``,Ce=null,G=null,we=null,K=!1,Te={coincident:!1,edges:!1,chords:!1},q=null,J=0,Ee=()=>{let e=q?.stages??[];L?.setStage(J>0?e[J-1]??null:null)},De=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Oe=(t,n,r,i)=>{let a=document.createElement(`button`);return a.type=`button`,a.className=`viewtoggle`+(r?` viewtoggle--on`:``),a.title=n,a.setAttribute(`aria-label`,n),a.setAttribute(`aria-pressed`,String(r)),a.appendChild(e(t)),a.addEventListener(`click`,()=>{r=!r,a.classList.toggle(`viewtoggle--on`,r),a.setAttribute(`aria-pressed`,String(r)),i(r)}),a},Y=(t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`k-actiontile`,i.append(e(t));let a=document.createElement(`span`);return a.textContent=n,i.appendChild(a),i.addEventListener(`click`,r),i},ke=(e,t,n)=>{let r=D[e],i=Y(t,n,t=>{let n=O===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ae=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),o(t)},{capture:!0}),e),je=(t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`topo-disclosure`+(n?` topo-disclosure--open`:``),r.setAttribute(`aria-expanded`,String(n)),r.append(e(`chevron-down`));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r},Me=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},X=()=>{if(!fe)return;let e=Me(B);fe.disabled=e===`none`||e===be},Ne=()=>{Ce&&(Ce.disabled=!M)};async function Pe(){if(s.preview)return Fe();let e=await i.get(a);if(re)return;if(!e){j.hidden=!0,d.replaceChildren(F(`Map not found.`));return}z=e,l.textContent=z.name||`Map`,l.title=l.textContent,N.setSelectedMap(a);let n=z.map;L=new S(p,n),L.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,L.setTrajectory(n.trajectory??null),L.setMesh(z.mesh??null),L.start(),h.textContent=`${n.ledCount} LEDs · rms ${(z.rmsReprojPx||0).toFixed(1)} px · ${new Date(z.updatedAt).toLocaleDateString()}`+(ee(n)?` · ${te}`:``),g.append(Oe(`grid`,`Grid`,L.showGrid,e=>Z(`showGrid`,e)),Oe(`triad`,`World triad`,L.showTriad,e=>Z(`showTriad`,e)),Oe(`camera-path`,`Camera path`,!1,e=>{L&&(L.showTrajectory=e)})),D.mesh.content.append(Se(a,z.mesh??null,e=>L?.setMesh(e))),W=Le({mapId:a,map:()=>z.map,topology:()=>B??z?.topology??null,view:()=>L,screenEl:d,stage:_,initial:z.groups??null,onLayout:()=>ze()}),D.groups.content.append(W.el),C.append(ke(`xform`,`move`,`Transform`),ke(`topo`,`tree`,`Topology`),ke(`groups`,`groups`,`Groups`),ke(`mesh`,`cube`,`Digital twin`)),E.append(Y(`download`,`Export`,()=>{z&&Re(z,B??z.topology??null)}),Y(`map-to-device`,`Push`,()=>void dt()));let r=z.map.leds.length===0;E.append(Ae(Y(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(a)}`)),r?`This map has no solved LEDs to register a new scan to.`:null)),de()&&E.append(Ae(Y(`alert`,`Bundle`,()=>void ut()),z.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(E,z.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(m(a))),z.topology&&z.topology.segments.length>0&&(B=I(z.topology),L.setTopology(B)),be=Me(z.topology??null),st(),s.topologyOpen?He(`topo`):s.groupsOpen&&He(`groups`)}function Fe(){if(z=se(),z===null){j.hidden=!0,d.replaceChildren(F(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=z.map;L=new S(p,e),L.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,L.setTrajectory(e.trajectory??null),L.start();let n=ae.lastPulled()?.info;h.textContent=`${e.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),g.append(Oe(`grid`,`Grid`,L.showGrid,e=>Z(`showGrid`,e)),Oe(`triad`,`World triad`,L.showTriad,e=>Z(`showTriad`,e))),z.topology&&z.topology.segments.length>0&&(B=I(z.topology),L.setTopology(B));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=ee(e);r.textContent=i?te:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=P({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let e=N.client;if(!e?.isConnected){o(`No device connected`,{error:!0}),a.disabled=!1;return}ae.save(e).then(e=>{o(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{a.disabled=!1,o(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(C.append(Y(`download`,`Export`,()=>{z&&Re(z,B??null)})),i){j.prepend(F(r));return}Ie(C,`Calibrate`,()=>void oe(e=>t.navigate(e))),j.prepend(F(r,a))}function Ie(e,t,n){if(re)return;let r=Y(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=N.client,n=t?.isConnected&&c(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let l=++o,d=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let f=u(n);f===void 0&&r.remove(),d(f),v(n).then(e=>{l===o&&d(e)})}let l=N.subscribe(s);R=()=>{o++,l()},s()}function Z(e,t){L&&(L[e]=t)}let Re=async(e,t)=>{let n=(await i.get(a).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:n})};function ze(){let e=O?D[O].content.offsetHeight:0;A.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){w.position(O?D[O].tool:null)}function Ve(){for(let[e,t]of[[b,C],[T,E]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=O?D[O]:null,n=e?D[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(D)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),d.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?W?.activate():W?.deactivate(),ze(),Be(),e===`topo`&&B===null&&ct()}let Ue=!1;function We(){M=!0,X(),Ne()}function Q(e){if(z===null)return;let t=_e(z.map,B??void 0,e);z.map=t.map,t.topology&&(B=t.topology),L?.update(z.map),B&&L?.setTopology(B),We()}function Ge(e){if(z===null)return;let t=Ke(),n=z.map,r=B??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=_e(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(z.map=n,r&&(B=r),L?.update(z.map),B&&L?.setTopology(B),We())}function Ke(){let e=z?pe(z.map):null;return e?e.centroid:[0,0,0]}function qe(){if(z===null)return;let e=ge(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),L?.update(z.map),B&&L?.setTopology(B),We(),o(`Centered on origin`)}function Je(){if(z===null)return;let e=me(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),L?.update(z.map),B&&L?.setTopology(B),We(),o(`Scaled to unit box`)}async function Ye(){let e=await i.get(a);e&&(z=e,B=e.topology&&e.topology.segments.length>0?e.topology:null,L?.update(z.map),L?.setTopology(B),M=!1,X(),Ne(),o(`Reverted edits`))}async function Xe(){z===null||!M||(await i.setMap(a,z.map,B??void 0),M=!1,Ne(),be=Me(B),X(),o(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=P({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));Ce=Y(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Y(`center`,`Center`,qe),Y(`autoscale`,`Autoscale`,Je),Y(`reset`,`Reset`,()=>void Ye()),Ce),D.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!K){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(q===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=q;$.textContent=xe(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ye(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=D.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=ne({label:`Cleanup`,min:0,max:1,step:.02,value:ie,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ie=e,ct()}});e.append(n.el),G=n.el,we=n.input;let r=je(`Fine-tune`,H),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=H?``:`none`;let a=()=>{G?.classList.toggle(`k-slider--disabled`,H),we&&(we.disabled=H)};a(),r.addEventListener(`click`,()=>{H=!H,i.style.display=H?``:`none`,r.classList.toggle(`topo-disclosure--open`,H),r.setAttribute(`aria-expanded`,String(H)),a()});let o=(e,t,n,r,a)=>{i.append(ne({label:t,min:n,max:r,step:a,value:U[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{U[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=je(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>De(e,!1,e=>{Te[t]=e,L?.setDebugOverlay(q,Te)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:q?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=ne({label:`Stage`,min:0,max:f.length,step:1,value:J,format:p,onInput:e=>{J=e,Ee()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!K),m.el.classList.toggle(`topo-debug-layers--off`,!K)};h();let g=De(`Diagnostics`,K,e=>{K=e,h(),e?ct():(q=null,J=0,m.input.value=`0`,m.setValueText(p(0)),L?.setStage(null),L?.setDebugOverlay(null,Te),ot())});l.append(g,u,m.el,$,it,at),e.append(s,l),ot(),fe=P({label:`Save`,icon:`save`,onClick:()=>void lt()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(fe),e.append(_),X()}async function ct(e=!1){if(z===null||L===null)return;let t=z.map,n=e||H?{...U}:et(ie,U);K&&(n.debug=!0),V?.abort();let r=new AbortController;V=r;let i=window.setTimeout(()=>{V===r&&(rt.style.display=``)},300);try{let e=await x(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,B=I(e),L.setTopology(B),q=K?e.debug??null:null,L.setDebugOverlay(q,Te),Ee(),ot(),X();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||o(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V===r&&(V=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(B===null||B.segments.length===0){o(`No topology to save`,{error:!0});return}await i.setTopology(a,B),z&&(z.topology=B),be=Me(B),X(),o(`Topology saved`)}async function ut(){if(!z)return;let e=await i.getObservations(a);if(!e){o(`This map kept no capture data`,{error:!0});return}let t=ue({name:z.name,map:z.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:f.version??null,gitCommit:f.gitCommit,gitDirty:f.gitDirty},solver:{version:null,wasmSha256:null},device:le()}),n=await ce.save(t);o(n?`Capture bundle saved (${n.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,n?{}:{error:!0})}async function dt(){let e=N.client;if(e===null||!e.isConnected){o(`No device connected`,{error:!0}),ve();return}if(z!==null){if(ee(z.map)){o(n,{error:!0,ms:9e3});return}try{await e.submitMap(z.map),B&&B.segments.length>0&&await e.submitTopology(B);let t=(await i.get(a))?.groups??null,n=he();t&&t.groups.length>0&&n.supported(e)?(await n.send(e,{...t,mapId:z.map.mapId},z.map.ledCount),o(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):o(`Sent to device`)}catch(e){o(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:d,title:l,details:j,onMount:()=>{k=new ResizeObserver(()=>{Ve(),O&&(ze(),Be())}),k.observe(b),k.observe(C),s.preview||(k.observe(T),k.observe(E)),Pe()},onUnmount:()=>{re=!0,k?.disconnect(),R?.(),V?.abort(),W?.dispose(),L?.stop(),L=null}}}export{nt as MapDetailScreen};