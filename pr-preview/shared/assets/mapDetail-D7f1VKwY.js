import{$l as e,An as t,Bi as n,Bl as r,Bn as i,Bo as a,En as o,Fn as s,Gi as c,Ii as l,In as u,It as d,J as f,Kl as p,Ln as m,Lt as h,Ml as g,Mn as _,Mr as v,Nl as y,Nn as b,On as x,Pl as S,Pn as C,Qn as w,Ri as T,Rl as E,Rn as D,Ui as O,Ul as k,Vn as A,Wi as ee,Yl as j,_f as M,hr as N,jn as P,kn as F,q as I,qi as te,zi as ne,zn as L}from"./app-startup-Bo2CPLXx.js";import{a as R,c as z,i as re,l as ie,n as ae,o as oe,r as B,s as se,t as V}from"./ledGroups-DAPETH7V.js";import{o as ce,r as le,s as ue}from"./deviceMapCard-jiT3dh_a.js";import{a as de,m as fe,p as pe,t as me}from"./debugMode-CrI7ZChd.js";import{t as H}from"./saveFile-CHdo0iew.js";import{n as U,t as he}from"./mapNotOnLamp-BSLBgDW9.js";import{a as ge,i as _e,n as ve,o as ye,s as W}from"./groupDevice-D9v6AYqC.js";import{r as be}from"./deviceSheet-Cgr0TITJ.js";function xe(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function Se(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Ce(e){let t=e.coincident.length,n=Se(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${xe(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function we(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),i.append(a,s,c,l,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,l.append(t,a),a.append(g({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),g({label:`Save mesh`,onClick:()=>{o.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>j(String(e),{error:!0}))}}),g({label:`Remove mesh`,variant:`danger`,onClick:()=>{o.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>j(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){j(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{r=N(new Uint8Array(t),e.name),f(),d()}).catch(e=>j(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),i}var G=!1;function K(){if(G||typeof document>`u`)return;G=!0;let e=document.createElement(`style`);e.textContent=Te,document.head.appendChild(e)}var Te=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ee=Array.from({length:12},(e,t)=>V(t));function De(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(s(n,r))return`A group can't go inside itself.`;if(L(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=L(e.groups,r,n);return Oe({...e,groups:i},t,n)}return F(e.groups).includes(n)?`There's already a group called '${n}'.`:Oe({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Oe(e,t,n){let r=ie(e,Math.max(1,t)).filter(e=>(e.path===void 0||s(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function ke(e){K();let t=!1,n=r(e.title,{onClose:()=>{t||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let c=document.createElement(`input`);c.type=`text`,c.autocomplete=`off`,c.spellcheck=!1,c.placeholder=`e.g. Tip 3`,c.value=e.initialName??``;let l=document.createElement(`div`);l.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),a.append(o,c,l,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let p=document.createElement(`span`);p.textContent=`Inside`;let m=document.createElement(`select`),h=document.createElement(`option`);h.value=``,h.textContent=`Top level`,m.append(h);for(let t of F(e.doc.groups)){if(e.moving!==void 0&&s(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,m.append(n)}m.value=e.initialParent??``,d.append(p,m),i.append(a,d);let _=e.initialColor??Ee[0],v=null;e.showColor!==!1&&(v=Ae(_,e=>_=e).el,i.append(v));let y=g({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(g({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),i.append(b),n.body.append(i);let x=()=>{let e=z(c.value);return m.value?e?`${m.value}.${e}`:`${m.value}.`:e},S=()=>{let t=x(),n=c.value.trim()!==``;l.textContent=n?`Saved as ${t}`:``;let r=n?De(e.doc,e.ledCount,t,e.moving):null;u.textContent=r??``,c.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return c.addEventListener(`input`,S),m.addEventListener(`change`,S),c.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let r=x();De(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,_))}),S(),f()||requestAnimationFrame(()=>c.focus()),{close:n.close}}function Ae(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ee){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=I({value:l(a),title:`Group colour`,display:w,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function J(e,t,n){K();let i=r(e),a=document.createElement(`div`);a.className=`gsheet`;let o=t;a.append(Ae(t,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(g({label:`Use this colour`,block:!0,onClick:()=>{i.close(),n(o)}})),a.append(s),i.body.append(a)}function je(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,i,a=je(e,t,n)){K();let o=r(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let c=document.createElement(`p`);c.className=`gsheet-msg`,c.style.margin=`0`,c.textContent=a;let l=document.createElement(`p`);l.className=`gsheet-note`,l.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(g({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),g({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(c,l,u),o.body.append(s)}function Me(e,t,n){K();let i=r(t?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let c=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),s.append(r),a},l=c(`From LED`,0),u=c(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(g({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),n(Number(l.value),Number(u.value))}})),a.append(o,s,d),i.body.append(a)}function Ne(t,n,i){K();let a=(t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gmenu-item`+(t.danger?` gmenu-item--danger`:``),r.append(e(t.icon));let i=document.createElement(`span`);return i.textContent=t.label,r.append(i),r.addEventListener(`click`,()=>{n(),t.onClick()}),r};if(f()){let e=r(t),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let t of n){let n=a(t,e.close);n.style.minHeight=`48px`,i.append(n)}e.body.append(i);return}let o=document.createElement(`div`);o.className=`gmenu-pop`,o.setAttribute(`role`,`menu`),o.setAttribute(`aria-label`,t);let s=new AbortController,c=()=>{s.abort(),o.remove()};for(let e of n)o.append(a(e,c));document.body.append(o);let l=i.getBoundingClientRect(),u=o.offsetWidth,d=o.offsetHeight;o.style.left=`${Math.max(8,Math.min(l.right-u,innerWidth-u-8))}px`,o.style.top=`${l.bottom+d+8>innerHeight?Math.max(8,l.top-d-4):l.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{o.contains(e.target)||c()},{signal:s.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&c(),{signal:s.signal})},0)}function Pe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Fe(e){K();let t=r(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=b(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Pe(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=g({label:`Send`,icon:`map-to-device`,block:!0}),m=g({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(i,o,d,f,h),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ie(n){K();let r=n.map.leds.map(e=>e.id),a=new Set(n.initial??[]),o=new Set(n.locked??[]),s=`lasso`,c=!1,l=!0,u=n.topology?.associations??[],d=document.createElement(`div`);d.className=`gsel`;let f=document.createElement(`div`);f.className=`gsel-top`;let p=document.createElement(`button`);p.type=`button`,p.className=`k-btn k-btn--quiet gsel-cancel`,p.append(e(`close`));let m=document.createElement(`span`);m.textContent=`Cancel`,p.append(m);let h=document.createElement(`div`);h.className=`gsel-title`;let g=document.createElement(`b`);g.textContent=n.subtitle?`${n.title}: ${n.subtitle}`:n.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),h.append(g,_),f.append(p,h);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let y=(t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`gsel-tool`,i.append(e(n));let a=document.createElement(`span`);return a.textContent=t,i.append(a),i.addEventListener(`click`,r),i},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of X){let t=y(e.label,e.icon,()=>te(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&u.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{c=t,L()}),n},E=T(`Add`,!1),O=T(`Remove`,!0);w.append(E,O);let k=y(`Invert`,`invert`,()=>{a=C(a,r),L()});k.title=`Invert (I)`;let ee=y(`Clear`,`eraser`,()=>{a=new Set,L()}),M=document.createElement(`button`);M.type=`button`,M.className=`k-btn gsel-next`,M.textContent=n.nextLabel,M.title=`${n.nextLabel} (Enter)`,M.addEventListener(`click`,()=>{if(M.disabled)return;let e=[...a].sort((e,t)=>e-t);re(),n.onNext(e)}),S.append(w,k,ee,M);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(e(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{l=!l,L()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),v.append(b,S,N),d.append(f,v);function te(e){if(e===`segment`&&u.length===0){j(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(e===`range`){Me(n.map.ledCount,c,(e,r)=>{a=t(a,D(e,r,n.map.ledCount),c?`remove`:`add`),L()});return}s=e,L()}let ne=(e,n)=>{if(s===`segment`){let n=e[0];if(n===void 0)return;a=t(a,A(u,n),c?`remove`:`add`)}else a=n===`toggle`?t(a,e,`toggle`):t(a,e,c||n===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of x){let n=e===s;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!c)),O.setAttribute(`aria-checked`,String(c)),P.setAttribute(`aria-pressed`,String(l)),P.setAttribute(`aria-checked`,String(l));let e=s===`lasso`||s===`box`?s:`tap`;n.view.setSelectionTool(e,ne),n.view.selectionNearestSide=l,n.view.setSelectedLeds(a),n.view.setLockedLeds(o.size?o:null);let t=a.size,r=i(a);_.textContent=`${t} LED${t===1?``:`s`}`+(r>1?` · ${r} runs`:``)+(o.size?` · ${o.size} from subgroups`:``),M.disabled=(n.requireSome??!0)&&t===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ie();else if(n===`enter`)e.preventDefault(),M.click();else if(n===`i`)k.click();else{let e=X.find(e=>e.key===n);e&&te(e.id)}},z=!0;function re(){z&&(z=!1,document.removeEventListener(`keydown`,R),n.view.setSelectionTool(`off`,()=>{}),n.view.setSelectedLeds(null),n.view.setLockedLeds(null),n.screenEl.classList.remove(`detail--selecting`),d.remove())}function ie(){re(),n.onCancel()}return p.addEventListener(`click`,ie),n.screenEl.classList.add(`detail--selecting`),n.stage.append(d),document.addEventListener(`keydown`,R),L(),{close:re,ids:()=>[...a].sort((e,t)=>e-t),el:d}}function Le(e,t,n=F(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return V(i<0?0:i)}function Re(e,t,n,r){let i=F(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Le(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=B(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Le(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(R(e).groups);function ze(e){K();let t=()=>e.map().ledCount,n=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},r=n,s=Z(n),c=se(n,t()),l=null,d=!1,f=null,p=null,h=document.createElement(`div`);h.className=`grp-panel`;let y=document.createElement(`div`);y.className=`grp-head`;let b=document.createElement(`div`),x=document.createElement(`div`);x.className=`grp-head-title`,x.textContent=`Groups`;let S=document.createElement(`div`);S.className=`grp-head-meta`,b.append(x,S);let C=E(`more`,{title:`More`,onClick:()=>Ne(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ie();if(n.groups.length===0)return;let t=F(n.groups).length;Y(``,0,e,()=>I({...n,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],C)});y.append(b,C);let w=document.createElement(`div`);w.className=`grp-banner`,w.style.display=`none`;let T=document.createElement(`ul`);T.className=`grp-tree`,T.setAttribute(`aria-label`,`LED groups`);let D=document.createElement(`div`);D.className=`grp-empty`;let k=document.createElement(`div`);k.className=`grp-footer`;let A=g({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ue()}),ee=g({label:`Save`,icon:`save`,onClick:()=>void he()});k.append(A,ee);let M=g({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>_e()});M.classList.add(`grp-send`),M.style.display=`none`;let N=document.createElement(`p`);N.className=`gsheet-note`,N.style.display=`none`,h.append(y,w,T,D,k,M,N);function I(e,r=!0){n=e,c=se(n,t()),(!r||l!==null&&!c.byPath.has(l))&&(l=null),z()}function ne(){let t=e.view();if(t){if(!d){t.setGroupColors(null);return}t.setGroupColors(Re(n,c,e.map(),l))}}function z(){let r=F(n.groups);S.textContent=n.groups.length===0?`No groups yet`:`${r.length} group${r.length===1?``:`s`} · ${ie()} of ${t()} LEDs grouped`,T.innerHTML=``;for(let e of r)T.append(B(e,r));if(T.style.display=r.length?``:`none`,D.style.display=r.length?`none`:``,!r.length){D.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,D.append(e)}ee.disabled=Z(n)===s,ne(),e.onLayout()}function ie(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function B(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(l===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(_(e))),r.dataset.path=e;let a=n.groups.find(t=>t.path===e),o=c.byPath.get(e),s=o?o.members.length:0,d=a?oe(a.ranges):[],f=o?o.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=q(Le(n,e,t)),p.append(m),p.addEventListener(`click`,()=>me(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(l===e));let g=document.createElement(`span`);g.className=`grp-name`+(a?``:` grp-name--implicit`),g.textContent=u(e);let v=document.createElement(`span`);v.className=`grp-count`;let y=i(d);v.textContent=`${s} LED${s===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(y>1?` · ${y} runs`:``),h.append(g,v),h.addEventListener(`click`,()=>{l=l===e?null:e,z()});let b=E(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>Ne(e,ce(e),b)),r.append(p,h,b),r}function ce(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>fe(e)},{label:`Rename`,icon:`tag`,onClick:()=>pe(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ue(e)},{label:`Move under…`,icon:`folder`,onClick:()=>pe(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>me(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>H(e)}]}function le(e,t){let r=n.groups.findIndex(t=>t.path===e);if(r>=0)return n.groups.map((e,n)=>n===r?{...e,...t}:e);let i=-1;n.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=n.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function ue(e=``){U({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>de(t,e)})}function de(e,r){let i=F(n.groups);ke({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:n,ledCount:t(),initialParent:r,initialColor:V(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>U({title:`New group`,subtitle:r?`in ${r}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>de(e,r)}),onConfirm:(t,r)=>{let i=re({...n,groups:[...n.groups,{path:t,ranges:ae(e),color:r}]});l=t,I(i),j(`Group '${t}' created: ${e.length} LEDs`)}})}function fe(e){let t=n.groups.find(t=>t.path===e),r=t?oe(t.ranges):[],i=new Set(r),a=c.byPath.get(e)?.members??new Uint32Array;U({title:`Edit LEDs`,subtitle:e,initial:r,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{I({...n,groups:le(e,{ranges:ae(t)})}),l=e,z()}})}function pe(e,r){ke({title:r,doc:n,ledCount:t(),initialName:u(e),initialParent:m(e),moving:e,showColor:!1,confirmLabel:r===`Rename`?`Rename`:`Move`,onConfirm:t=>{let r=L(n.groups,e,t);r!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),I({...n,groups:r}))}})}function me(e){J(`Colour of ${e}`,Le(n,e),t=>I({...n,groups:le(e,{color:t})}))}function H(e){let t=F(n.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,c.byPath.get(e)?.members.length??0,()=>{I({...n,groups:P(n.groups,e)},!1),j(`Deleted '${e}'`)})}function U(t){let n=e.view();if(!n)return;f?.close();let r=l;l=null,ne(),f=Ie({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{f=null,t.onNext(e)},onCancel:()=>{f=null,l=r,z()}})}async function he(){let t=R({...n,mapId:e.map().mapId});await o.setGroups(e.mapId,t.groups.length?t:null),r=t,s=Z(n),z(),j(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let ge=ve();function _e(){let r=v.client;if(!r?.isConnected){j(`No device connected`,{error:!0});return}if(te(e.map())){j(O,{error:!0});return}let i=R({...n,mapId:e.map().mapId});if(p&&p.mapId!==i.mapId){j(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Fe({deviceName:r.welcome?.deviceName||`the device`,before:p?.groups?.groups??(p&&p.groupsHash===0?[]:null),deviceHasGroups:(p?.groupsHash??0)!==0,next:i,send:async()=>{Z(n)!==s&&await he();let e=await ge.send(r,i,t());return p=await ge.read(r).catch(()=>p),W(),e}})}function ye(){let t=v.client;if(M.style.display=`none`,N.style.display=`none`,!t?.isConnected){p=null,W();return}if(!ge.supported(t)){N.style.display=``,N.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}M.style.display=``,ge.read(t).then(e=>{p=e,W()}).catch(()=>{p=null,W()}),e.onLayout()}function W(){w.innerHTML=``;let t=R({...r,mapId:e.map().mapId}),n=t.groups.length?a(t):0,i=p!==null&&p.mapId===t.mapId&&p.groupsHash!==n;if(w.style.display=i?``:`none`,i&&p){let n=p,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(g({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=v.client;t?.isConnected&&ge.pull(t).then(async t=>{p=t,I({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await he(),W()}).catch(e=>j(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),g({label:`Send mine`,icon:`map-to-device`,onClick:()=>_e()})),w.append(i,o)}e.onLayout()}return z(),{el:h,activate:()=>{d=!0,ne(),ye()},deactivate:()=>{d=!1,l=null,f?.close(),f=null,z()},newGroup:()=>ue(),dirty:()=>Z(n)!==s,dispose:()=>{f?.close(),f=null}}}var Be=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ve(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function He(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ue(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function We(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ge(e,t={}){let n=Ve(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=He(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ue(s[p-1],s[p])),f.push({index:p,xyz:We(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=se(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Be.join(`,`)];for(let r of Ge(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Ge(e,{...t,up:`y`}),r=He(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=v.client;if(!t?.isConnected)return null;try{return He(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(e){Qe();let{name:t,map:n,topology:i}=e,a=r(`Export map`,{desktop:`details`}),o=Ve(n),s=null,c=`y`,l=()=>{let e=Ge(n,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=S({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=S({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,n,r)=>{try{H(r(),Xe(t,e),n)}catch(e){j(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(g({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>qe(n,{topology:i,channels:s,up:c,groups:e.groups??null}))}),g({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Ye(n,{name:t,topology:i,channels:s}))})),a.body.append(u,_),$e(o).then(e=>{e&&(s=e,l())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(t,r,i={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let s=document.createElement(`div`);s.className=`screen screen--detail`;let u=document.createElement(`canvas`);u.className=`detail-canvas`,u.width=640,u.height=420;let f=document.createElement(`div`);f.className=`detail-meta metric`;let m=document.createElement(`div`);m.className=`detail-viewtoggles`;let _=document.createElement(`div`);_.className=`detail-stage`,_.append(u,m,f);let b=document.createElement(`div`);b.className=`detail-dock`;let S=document.createElement(`div`);S.className=`detail-toolrow`,S.addEventListener(`scroll`,Je,{passive:!0});let C=document.createElement(`div`);C.className=`detail-tools`,C.setAttribute(`role`,`group`),C.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let w=p();i.preview||C.append(w.el),S.append(C);let E=document.createElement(`div`);E.className=`detail-toolrow detail-actionrow`,E.addEventListener(`scroll`,Je,{passive:!0});let D=i.preview?C:document.createElement(`div`);i.preview||(D.className=`detail-tools detail-actions`,D.setAttribute(`role`,`group`),D.setAttribute(`aria-label`,`Map actions`),E.append(D));let O={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},A=null,N=null,P=document.createElement(`div`);P.className=`detail-panelregion`,P.append(O.xform.el,O.topo.el,O.groups.el,O.mesh.el),i.preview||b.append(P),b.append(S),i.preview||b.append(E);let F=document.createElement(`div`);F.className=`detail-controls`,F.append(b);let I=document.createElement(`div`);I.className=`detail-unsent`,I.setAttribute(`role`,`status`),I.hidden=!0;let L=document.createElement(`p`),R=g({label:`Send again`,onClick:()=>void bt()});I.append(L,R),s.append(_,I,F);let z=!1,re=[],ie=null,ae=!1,oe=!1,B=null,se,V=null,H=null,Se=null,G=!1,K=.5,Te={...tt},q=null,Ee=null,De=``,Oe=null,ke=null,Ae=null,J=!1,je={coincident:!1,edges:!1,chords:!1},Y=null,Me=0,Ne=()=>{let e=Y?.stages??[];B?.setStage(Me>0?e[Me-1]??null:null)},Pe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Fe=(t,n,r,i)=>{let a=document.createElement(`button`);return a.type=`button`,a.className=`viewtoggle`+(r?` viewtoggle--on`:``),a.title=n,a.setAttribute(`aria-label`,n),a.setAttribute(`aria-pressed`,String(r)),a.appendChild(e(t)),a.addEventListener(`click`,()=>{r=!r,a.classList.toggle(`viewtoggle--on`,r),a.setAttribute(`aria-pressed`,String(r)),i(r)}),a},X=(t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`k-actiontile`,i.append(e(t));let a=document.createElement(`span`);return a.textContent=n,i.appendChild(a),i.addEventListener(`click`,r),i},Ie=(e,t,n)=>{let r=O[e],i=X(t,n,t=>{let n=A===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Le=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),j(t)},{capture:!0}),e),Re=(t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`topo-disclosure`+(n?` topo-disclosure--open`:``),r.setAttribute(`aria-expanded`,String(n)),r.append(e(`chevron-down`));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r},Z=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Be=()=>{if(!Ee)return;let e=Z(H);Ee.disabled=e===`none`||e===De},Ve=()=>{Oe&&(Oe.disabled=!ae)};async function He(){if(i.preview)return Ue();let e=await o.get(r);if(oe)return;if(!e){F.hidden=!0,s.replaceChildren(y(`Map not found.`));return}V=e,yt(),a.textContent=V.name||`Map`,a.title=a.textContent,v.setSelectedMap(r);let n=V.map;B=new x(u,n),B.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,B.setTrajectory(n.trajectory??null),B.setMesh(V.mesh??null),B.start(),f.textContent=`${n.ledCount} LEDs · rms ${(V.rmsReprojPx||0).toFixed(1)} px · ${new Date(V.updatedAt).toLocaleDateString()}`+(te(n)?` · ${c}`:``),m.append(Fe(`grid`,`Grid`,B.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,B.showTriad,e=>Ge(`showTriad`,e)),Fe(`camera-path`,`Camera path`,!1,e=>{B&&(B.showTrajectory=e)})),O.mesh.content.append(we(r,V.mesh??null,e=>B?.setMesh(e))),q=ze({mapId:r,map:()=>V.map,topology:()=>H??V?.topology??null,view:()=>B,screenEl:s,stage:_,initial:V.groups??null,onLayout:()=>Q()}),O.groups.content.append(q.el),C.append(Ie(`xform`,`move`,`Transform`),Ie(`topo`,`tree`,`Topology`),Ie(`groups`,`groups`,`Groups`),Ie(`mesh`,`cube`,`Digital twin`)),D.append(X(`download`,`Export`,()=>{V&&Ke(V,H??V.topology??null)}),X(`map-to-device`,`Push`,()=>void bt()));let d=V.map.leds.length===0;D.append(Le(X(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(r)}`)),d?`This map has no solved LEDs to register a new scan to.`:null)),me()&&D.append(Le(X(`alert`,`Bundle`,()=>void vt()),V.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),We(D,V.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(l(r))),V.topology&&V.topology.segments.length>0&&(H=h(V.topology),B.setTopology(H)),De=Z(V.topology??null),ht(),i.topologyOpen?Ye(`topo`):i.groupsOpen&&Ye(`groups`)}function Ue(){if(V=ue(),V===null){F.hidden=!0,s.replaceChildren(y(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=V.map;B=new x(u,e),B.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,B.setTrajectory(e.trajectory??null),B.start();let n=ce.lastPulled()?.info;f.textContent=`${e.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),m.append(Fe(`grid`,`Grid`,B.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,B.showTriad,e=>Ge(`showTriad`,e))),V.topology&&V.topology.segments.length>0&&(H=h(V.topology),B.setTopology(H));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=te(e);r.textContent=i?c:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=g({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let e=v.client;if(!e?.isConnected){j(`No device connected`,{error:!0}),a.disabled=!1;return}ce.save(e).then(e=>{j(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{a.disabled=!1,j(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(C.append(X(`download`,`Export`,()=>{V&&Ke(V,H??null)})),i){F.prepend(y(r));return}We(C,`Calibrate`,()=>void le(e=>t.navigate(e))),F.prepend(y(r,a))}function We(e,t,r){if(oe)return;let i=X(`camera`,t,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,o,s=0;function c(){let t=v.client,r=t?.isConnected&&ne(t.welcome)?t:null,c=r?.welcome?.sessionId;if(r===a&&c===o)return;a=r,o=c;let l=++s,u=t=>{t!==void 0&&(i.disabled=t!==`ready`,t===`none`?i.remove():i.parentNode||e.append(i))};if(i.disabled=!0,!r){i.remove();return}let d=n(r);d===void 0&&i.remove(),u(d),T(r).then(e=>{l===s&&u(e)})}let l=v.subscribe(c);se=()=>{s++,l()},c()}function Ge(e,t){B&&(B[e]=t)}let Ke=async(e,t)=>{let n=(await o.get(r).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:t,groups:n})};function Q(){let e=A?O[A].content.offsetHeight:0;P.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){w.position(A?O[A].tool:null)}function Je(){for(let[e,t]of[[S,C],[E,D]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=A?O[A]:null,n=e?O[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),A=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(O)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&N?.unobserve(t.content),n&&N?.observe(n.content),s.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Q(),qe(),e===`topo`&&H===null&&gt()}let Xe=!1;function Ze(){ae=!0,Be(),Ve()}function Qe(e){if(V===null)return;let t=W(V.map,H??void 0,e);V.map=t.map,t.topology&&(H=t.topology),B?.update(V.map),H&&B?.setTopology(H),Ze()}function $e(e){if(V===null)return;let t=it(),n=V.map,r=H??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=W(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(V.map=n,r&&(H=r),B?.update(V.map),H&&B?.setTopology(H),Ze())}function it(){let e=V?ge(V.map):null;return e?e.centroid:[0,0,0]}function at(){if(V===null)return;let e=ye(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),B?.update(V.map),H&&B?.setTopology(H),Ze(),j(`Centered on origin`)}function ot(){if(V===null)return;let e=_e(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),B?.update(V.map),H&&B?.setTopology(H),Ze(),j(`Scaled to unit box`)}async function st(){let e=await o.get(r);e&&(V=e,H=e.topology&&e.topology.segments.length>0?e.topology:null,B?.update(V.map),B?.setTopology(H),ae=!1,Be(),Ve(),j(`Reverted edits`))}async function ct(){V===null||!ae||(await o.setMap(r,V.map,H??void 0),ae=!1,Ve(),De=Z(H),Be(),j(`Transform saved`))}function lt(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=g({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Qe({translate:e})),n=e(`Rotate`,0,e=>$e(e)),r=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));Oe=X(`save`,`Save`,()=>void ct());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,at),X(`autoscale`,`Autoscale`,ot),X(`reset`,`Reset`,()=>void st()),Oe),O.xform.content.append(t,n,r,i),Ve()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=Y;$.textContent=Ce(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${xe(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=O.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,ut);let n=k({label:`Cleanup`,min:0,max:1,step:.02,value:K,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{K=e,gt()}});e.append(n.el),ke=n.el,Ae=n.input;let r=Re(`Fine-tune`,G),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=G?``:`none`;let a=()=>{ke?.classList.toggle(`k-slider--disabled`,G),Ae&&(Ae.disabled=G)};a(),r.addEventListener(`click`,()=>{G=!G,i.style.display=G?``:`none`,r.classList.toggle(`topo-disclosure--open`,G),r.setAttribute(`aria-expanded`,String(G)),a()});let o=(e,t,n,r,a)=>{i.append(k({label:t,min:n,max:r,step:a,value:Te[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Te[e]=t,gt(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,dt);let s=Re(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Pe(e,!1,e=>{je[t]=e,B?.setDebugOverlay(Y,je)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:Y?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=k({label:`Stage`,min:0,max:f.length,step:1,value:Me,format:p,onInput:e=>{Me=e,Ne()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),m.el.classList.toggle(`topo-debug-layers--off`,!J)};h();let _=Pe(`Diagnostics`,J,e=>{J=e,h(),e?gt():(Y=null,Me=0,m.input.value=`0`,m.setValueText(p(0)),B?.setStage(null),B?.setDebugOverlay(null,je),mt())});l.append(_,u,m.el,$,ft,pt),e.append(s,l),mt(),Ee=g({label:`Save`,icon:`save`,onClick:()=>void _t()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(Ee),e.append(v),Be()}async function gt(e=!1){if(V===null||B===null)return;let t=V.map,n=e||G?{...Te}:nt(K,Te);J&&(n.debug=!0),Se?.abort();let r=new AbortController;Se=r;let i=window.setTimeout(()=>{Se===r&&(dt.style.display=``)},300);try{let e=await d(t,n,{signal:r.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,H=h(e),B.setTopology(H),Y=J?e.debug??null:null,B.setDebugOverlay(Y,je),Ne(),mt(),Be();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||j(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{Se===r&&(Se=null,clearTimeout(i),dt.style.display=`none`)}}async function _t(){if(H===null||H.segments.length===0){j(`No topology to save`,{error:!0});return}await o.setTopology(r,H),V&&(V.topology=H),De=Z(H),Be(),j(`Topology saved`)}async function vt(){if(!V)return;let e=await o.getObservations(r);if(!e){j(`This map kept no capture data`,{error:!0});return}let t=pe({name:V.name,map:V.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:M.version??null,gitCommit:M.gitCommit,gitDirty:M.gitDirty},solver:{version:null,wasmSha256:null},device:fe()}),n=await de.save(t);j(n?`Capture bundle saved (${n.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,n?{}:{error:!0})}function yt(){if(oe)return;let e=i.preview||V===null?null:U.get(r);if(I.hidden=e===null,R.disabled=z,e===null)return;let t=z?`Sending the map to the lamp…`:`${he} ${e.reason}`;L.textContent!==t&&(L.textContent=t);let n=v.client;!e.maybeThere||z||!n?.isConnected||ie===n.welcome||(ie=n.welcome,ce.probe(n).then(e=>{!oe&&`info`in e&&e.info.mapId===V?.map.mapId&&U.clear(r)}))}async function bt(){if(z)return;let e=v.client;if(e===null||!e.isConnected){j(`No device connected`,{error:!0}),be();return}if(V!==null){if(te(V.map)){j(ee,{error:!0,ms:9e3});return}z=!0,yt();try{let t=await U.trySend(e,V.map,U.get(r)?.maybeThere);if(U.record(r,t),t!==null)return;H&&H.segments.length>0&&await e.submitTopology(H);let n=(await o.get(r))?.groups??null,i=ve();n&&n.groups.length>0&&i.supported(e)?(await i.send(e,{...n,mapId:V.map.mapId},V.map.ledCount),j(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):j(`Sent to device`)}catch(e){j(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{z=!1,yt()}}}return{el:s,title:a,details:F,onMount:()=>{N=new ResizeObserver(()=>{Je(),A&&(Q(),qe())}),N.observe(S),N.observe(C),i.preview||(N.observe(E),N.observe(D)),i.preview||(re=[U.subscribe(yt),v.subscribe(yt)]),He()},onUnmount:()=>{oe=!0;for(let e of re)e();N?.disconnect(),se?.(),Se?.abort(),q?.dispose(),B?.stop(),B=null}}}export{it as MapDetailScreen};