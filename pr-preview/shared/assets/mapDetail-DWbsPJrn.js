import{An as e,Bl as t,Bn as n,Cf as r,En as i,Fn as a,Gi as o,In as s,It as c,J as l,Ji as u,Jo as d,Kl as f,Ln as p,Lt as m,Mn as h,Mr as g,Nn as _,On as v,Pn as y,Qi as b,Ql as x,Qn as S,Rl as C,Rn as w,Ui as ee,Vi as T,Vn as E,Wi as D,Wl as O,Xi as te,Yi as k,Yl as A,au as j,hr as M,jn as ne,kn as N,q as P,tu as F,zl as I,zn as L}from"./app-startup-DVhBRQ-_.js";import{a as R,c as z,i as re,l as B,n as ie,o as ae,r as V,s as oe,t as H}from"./ledGroups-DAPETH7V.js";import{o as se,r as ce,s as le}from"./deviceMapCard-YuQvQua3.js";import{a as ue,m as de,p as fe,t as pe}from"./debugMode-VX7mkCEM.js";import{t as U}from"./saveFile-CHdo0iew.js";import{n as W,t as me}from"./mapNotOnLamp-BT9t97_x.js";import{a as he,i as ge,n as _e,o as ve,s as ye}from"./groupDevice-FCTFjcMI.js";import{r as be}from"./deviceSheet-DWot7nww.js";function xe(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function Se(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Ce(e){let t=e.coincident.length,n=Se(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${xe(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function we(e,t,n){let r=t?structuredClone(t):null,a=document.createElement(`div`);a.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),a.append(o,s,c,l,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=r.visible,t.append(a,` Show mesh`),a.addEventListener(`change`,()=>{r&&(r.visible=a.checked,d())}),t.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,l.append(t,o),o.append(C({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),C({label:`Save mesh`,onClick:()=>{i.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>F(String(e),{error:!0}))}}),C({label:`Remove mesh`,variant:`danger`,onClick:()=>{i.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>F(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){F(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{r=M(new Uint8Array(t),e.name),f(),d()}).catch(e=>F(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),a}var G=!1;function K(){if(G||typeof document>`u`)return;G=!0;let e=document.createElement(`style`);e.textContent=Te,document.head.appendChild(e)}var Te=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ee=Array.from({length:12},(e,t)=>H(t));function De(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(a(n,r))return`A group can't go inside itself.`;if(L(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=L(e.groups,r,n);return Oe({...e,groups:i},t,n)}return N(e.groups).includes(n)?`There's already a group called '${n}'.`:Oe({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Oe(e,t,n){let r=B(e,Math.max(1,t)).filter(e=>(e.path===void 0||a(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function ke(e){K();let t=!1,n=f(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),i.append(o,s,c,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let p=document.createElement(`span`);p.textContent=`Inside`;let m=document.createElement(`select`),h=document.createElement(`option`);h.value=``,h.textContent=`Top level`,m.append(h);for(let t of N(e.doc.groups)){if(e.moving!==void 0&&a(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,m.append(n)}m.value=e.initialParent??``,d.append(p,m),r.append(i,d);let g=e.initialColor??Ee[0],_=null;e.showColor!==!1&&(_=Ae(g,e=>g=e).el,r.append(_));let v=C({label:e.confirmLabel,variant:`primary`,block:!0}),y=document.createElement(`div`);y.className=`gsheet-btns`,y.append(v),e.onBack&&y.append(C({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(y),n.body.append(r);let b=()=>{let e=z(s.value);return m.value?e?`${m.value}.${e}`:`${m.value}.`:e},x=()=>{let t=b(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?De(e.doc,e.ledCount,t,e.moving):null;u.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),v.disabled=!n||r!==null};return s.addEventListener(`input`,x),m.addEventListener(`change`,x),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!v.disabled&&v.click()}),v.addEventListener(`click`,()=>{let r=b();De(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,g))}),x(),l()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Ae(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ee){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=P({value:l(a),title:`Group colour`,display:S,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function J(e,t,n){K();let r=f(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ae(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(C({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function je(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=je(e,t,n)){K();let a=f(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(C({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),C({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Me(e,t,n){K();let r=f(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(C({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ne(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(j(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(l()){let n=f(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+u+8>innerHeight?Math.max(8,s.top-u-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Pe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Fe(e){K();let t=f(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=_(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Pe(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let d=document.createElement(`pre`);d.className=`gsheet-report`,d.style.display=`none`;let p=C({label:`Send`,icon:`map-to-device`,block:!0}),m=C({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{d.style.display=``,d.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{d.style.display=``,d.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(r,a,u,d,h),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ie(t){K();let r=t.map.leds.map(e=>e.id),i=new Set(t.initial??[]),a=new Set(t.locked??[]),o=`lasso`,s=!1,c=!0,l=t.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(j(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(j(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of X){let t=v(e.label,e.icon,()=>P(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let ee=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,L()}),n},T=ee(`Add`,!1),D=ee(`Remove`,!0);C.append(T,D);let O=v(`Invert`,`invert`,()=>{i=y(i,r),L()});O.title=`Invert (I)`;let te=v(`Clear`,`eraser`,()=>{i=new Set,L()}),k=document.createElement(`button`);k.type=`button`,k.className=`k-btn gsel-next`,k.textContent=t.nextLabel,k.title=`${t.nextLabel} (Enter)`,k.addEventListener(`click`,()=>{if(k.disabled)return;let e=[...i].sort((e,t)=>e-t);re(),t.onNext(e)}),S.append(C,O,te,k);let A=document.createElement(`div`);A.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let ne=document.createElement(`span`);ne.textContent=`Nearest side only`,M.append(j(`eye`),ne),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,L()});let N=document.createElement(`span`);N.className=`gsel-hint`,N.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,A.append(M,N),_.append(b,S,A),u.append(d,_);function P(n){if(n===`segment`&&l.length===0){F(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(n===`range`){Me(t.map.ledCount,s,(n,r)=>{i=e(i,w(n,r,t.map.ledCount),s?`remove`:`add`),L()});return}o=n,L()}let I=(t,n)=>{if(o===`segment`){let n=t[0];if(n===void 0)return;i=e(i,E(l,n),s?`remove`:`add`)}else i=n===`toggle`?e(i,t,`toggle`):e(i,t,s||n===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of x){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}T.setAttribute(`aria-checked`,String(!s)),D.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let e=o===`lasso`||o===`box`?o:`tap`;t.view.setSelectionTool(e,I),t.view.selectionNearestSide=c,t.view.setSelectedLeds(i),t.view.setLockedLeds(a.size?a:null);let r=i.size,l=n(i);g.textContent=`${r} LED${r===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),k.disabled=(t.requireSome??!0)&&r===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),B();else if(n===`enter`)e.preventDefault(),k.click();else if(n===`i`)O.click();else{let e=X.find(e=>e.key===n);e&&P(e.id)}},z=!0;function re(){z&&(z=!1,document.removeEventListener(`keydown`,R),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),u.remove())}function B(){re(),t.onCancel()}return f.addEventListener(`click`,B),t.screenEl.classList.add(`detail--selecting`),t.stage.append(u),document.addEventListener(`keydown`,R),L(),{close:re,ids:()=>[...i].sort((e,t)=>e-t),el:u}}function Le(e,t,n=N(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return H(i<0?0:i)}function Re(e,t,n,r){let i=N(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Le(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=V(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Le(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(R(e).groups);function ze(e){K();let t=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},a=r,o=Z(r),c=oe(r,t()),l=null,f=!1,m=null,_=null,v=document.createElement(`div`);v.className=`grp-panel`;let y=document.createElement(`div`);y.className=`grp-head`;let x=document.createElement(`div`),S=document.createElement(`div`);S.className=`grp-head-title`,S.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,x.append(S,w);let ee=O(`more`,{title:`More`,onClick:()=>Ne(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=B();if(r.groups.length===0)return;let t=N(r.groups).length;Y(``,0,e,()=>P({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],ee)});y.append(x,ee);let T=document.createElement(`div`);T.className=`grp-banner`,T.style.display=`none`;let E=document.createElement(`ul`);E.className=`grp-tree`,E.setAttribute(`aria-label`,`LED groups`);let D=document.createElement(`div`);D.className=`grp-empty`;let te=document.createElement(`div`);te.className=`grp-footer`;let k=C({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>le()}),A=C({label:`Save`,icon:`save`,onClick:()=>void me()});te.append(k,A);let j=C({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});j.classList.add(`grp-send`),j.style.display=`none`;let M=document.createElement(`p`);M.className=`gsheet-note`,M.style.display=`none`,v.append(y,T,E,D,te,j,M);function P(e,n=!0){r=e,c=oe(r,t()),(!n||l!==null&&!c.byPath.has(l))&&(l=null),z()}function I(){let t=e.view();if(t){if(!f){t.setGroupColors(null);return}t.setGroupColors(Re(r,c,e.map(),l))}}function z(){let n=N(r.groups);w.textContent=r.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${B()} of ${t()} LEDs grouped`,E.innerHTML=``;for(let e of n)E.append(V(e,n));if(E.style.display=n.length?``:`none`,D.style.display=n.length?`none`:``,!n.length){D.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,D.append(e)}A.disabled=Z(r)===o,I(),e.onLayout()}function B(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function V(e,t){let i=document.createElement(`li`);i.className=`grp-row`+(l===e?` grp-row--focus`:``),i.style.setProperty(`--grp-depth`,String(h(e))),i.dataset.path=e;let a=r.groups.find(t=>t.path===e),o=c.byPath.get(e),u=o?o.members.length:0,d=a?ae(a.ranges):[],f=o?o.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=q(Le(r,e,t)),p.append(m),p.addEventListener(`click`,()=>pe(e));let g=document.createElement(`button`);g.type=`button`,g.className=`grp-main`,g.setAttribute(`aria-pressed`,String(l===e));let _=document.createElement(`span`);_.className=`grp-name`+(a?``:` grp-name--implicit`),_.textContent=s(e);let v=document.createElement(`span`);v.className=`grp-count`;let y=n(d);v.textContent=`${u} LED${u===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(y>1?` · ${y} runs`:``),g.append(_,v),g.addEventListener(`click`,()=>{l=l===e?null:e,z()});let b=O(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>Ne(e,se(e),b)),i.append(p,g,b),i}function se(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>de(e)},{label:`Rename`,icon:`tag`,onClick:()=>fe(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>le(e)},{label:`Move under…`,icon:`folder`,onClick:()=>fe(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>pe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>U(e)}]}function ce(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function le(e=``){W({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ue(t,e)})}function ue(e,n){let i=N(r.groups);ke({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:t(),initialParent:n,initialColor:H(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>W({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ue(e,n)}),onConfirm:(t,n)=>{let i=re({...r,groups:[...r.groups,{path:t,ranges:ie(e),color:n}]});l=t,P(i),F(`Group '${t}' created: ${e.length} LEDs`)}})}function de(e){let t=r.groups.find(t=>t.path===e),n=t?ae(t.ranges):[],i=new Set(n),a=c.byPath.get(e)?.members??new Uint32Array;W({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{P({...r,groups:ce(e,{ranges:ie(t)})}),l=e,z()}})}function fe(e,n){ke({title:n,doc:r,ledCount:t(),initialName:s(e),initialParent:p(e),moving:e,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=L(r.groups,e,t);n!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),P({...r,groups:n}))}})}function pe(e){J(`Colour of ${e}`,Le(r,e),t=>P({...r,groups:ce(e,{color:t})}))}function U(e){let t=N(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,c.byPath.get(e)?.members.length??0,()=>{P({...r,groups:ne(r.groups,e)},!1),F(`Deleted '${e}'`)})}function W(t){let n=e.view();if(!n)return;m?.close();let r=l;l=null,I(),m=Ie({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{m=null,t.onNext(e)},onCancel:()=>{m=null,l=r,z()}})}async function me(){let t=R({...r,mapId:e.map().mapId});await i.setGroups(e.mapId,t.groups.length?t:null),a=t,o=Z(r),z(),F(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let he=_e();function ge(){let n=g.client;if(!n?.isConnected){F(`No device connected`,{error:!0});return}if(b(e.map())){F(u,{error:!0});return}let i=R({...r,mapId:e.map().mapId});if(_&&_.mapId!==i.mapId){F(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Fe({deviceName:n.welcome?.deviceName||`the device`,before:_?.groups?.groups??(_&&_.groupsHash===0?[]:null),deviceHasGroups:(_?.groupsHash??0)!==0,next:i,send:async()=>{Z(r)!==o&&await me();let e=await he.send(n,i,t());return _=await he.read(n).catch(()=>_),ye(),e}})}function ve(){let t=g.client;if(j.style.display=`none`,M.style.display=`none`,!t?.isConnected){_=null,ye();return}if(!he.supported(t)){M.style.display=``,M.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}j.style.display=``,he.read(t).then(e=>{_=e,ye()}).catch(()=>{_=null,ye()}),e.onLayout()}function ye(){T.innerHTML=``;let t=R({...a,mapId:e.map().mapId}),n=t.groups.length?d(t):0,r=_!==null&&_.mapId===t.mapId&&_.groupsHash!==n;if(T.style.display=r?``:`none`,r&&_){let n=_,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(C({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=g.client;t?.isConnected&&he.pull(t).then(async t=>{_=t,P({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),ye()}).catch(e=>F(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),C({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),T.append(i,o)}e.onLayout()}return z(),{el:v,activate:()=>{f=!0,I(),ve()},deactivate:()=>{f=!1,l=null,m?.close(),m=null,z()},newGroup:()=>le(),dirty:()=>Z(r)!==o,dispose:()=>{m?.close(),m=null}}}var Be=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ve(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function He(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ue(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function We(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ge(e,t={}){let n=Ve(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=He(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ue(s[p-1],s[p])),f.push({index:p,xyz:We(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=oe(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Be.join(`,`)];for(let r of Ge(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Ge(e,{...t,up:`y`}),r=He(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=g.client;if(!t?.isConnected)return null;try{return He(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(e){Qe();let{name:n,map:r,topology:i}=e,a=f(`Export map`,{desktop:`details`}),o=Ve(r),s=null,c=`y`,l=()=>{let e=Ge(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let p=t({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=t({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{c=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,p,m);let g=(e,t,r)=>{try{U(r(),Xe(n,e),t)}catch(e){F(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(C({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>qe(r,{topology:i,channels:s,up:c,groups:e.groups??null}))}),C({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>Ye(r,{name:n,topology:i,channels:s}))})),a.body.append(u,_),$e(o).then(e=>{e&&(s=e,l())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(e,t,n={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=n.preview?`Device map`:n.topologyOpen?`Topology`:n.groupsOpen?`Groups`:`Map`;let s=document.createElement(`div`);s.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let u=document.createElement(`div`);u.className=`detail-meta metric`;let d=document.createElement(`div`);d.className=`detail-viewtoggles`;let f=document.createElement(`div`);f.className=`detail-stage`,f.append(l,d,u);let p=document.createElement(`div`);p.className=`detail-dock`;let h=document.createElement(`div`);h.className=`detail-toolrow`,h.addEventListener(`scroll`,Je,{passive:!0});let _=document.createElement(`div`);_.className=`detail-tools`,_.setAttribute(`role`,`group`),_.setAttribute(`aria-label`,n.preview?`Map actions`:`Map editor tools`);let y=x();n.preview||_.append(y.el),h.append(_);let S=document.createElement(`div`);S.className=`detail-toolrow detail-actionrow`,S.addEventListener(`scroll`,Je,{passive:!0});let w=n.preview?_:document.createElement(`div`);n.preview||(w.className=`detail-tools detail-actions`,w.setAttribute(`role`,`group`),w.setAttribute(`aria-label`,`Map actions`),S.append(w));let E={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},O=null,M=null,ne=document.createElement(`div`);ne.className=`detail-panelregion`,ne.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),n.preview||p.append(ne),p.append(h),n.preview||p.append(S);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(p);let P=document.createElement(`div`);P.className=`detail-unsent`,P.setAttribute(`role`,`status`),P.hidden=!0;let L=document.createElement(`p`),R=C({label:`Send again`,onClick:()=>void bt()});P.append(L,R),s.append(f,P,N);let z=!1,re=[],B=null,ie=!1,ae=!1,V=null,oe,H=null,U=null,Se=null,G=!1,K=.5,Te={...tt},q=null,Ee=null,De=``,Oe=null,ke=null,Ae=null,J=!1,je={coincident:!1,edges:!1,chords:!1},Y=null,Me=0,Ne=()=>{let e=Y?.stages??[];V?.setStage(Me>0?e[Me-1]??null:null)},Pe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Fe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(j(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(j(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ie=(e,t,n)=>{let r=E[e],i=X(t,n,t=>{let n=O===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Le=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),F(t)},{capture:!0}),e),Re=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(j(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Z=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Be=()=>{if(!Ee)return;let e=Z(U);Ee.disabled=e===`none`||e===De},Ve=()=>{Oe&&(Oe.disabled=!ie)};async function He(){if(n.preview)return Ue();let r=await i.get(t);if(ae)return;if(!r){N.hidden=!0,s.replaceChildren(I(`Map not found.`));return}H=r,yt(),a.textContent=H.name||`Map`,a.title=a.textContent,g.setSelectedMap(t);let o=H.map;V=new v(l,o),V.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,V.setTrajectory(o.trajectory??null),V.setMesh(H.mesh??null),V.start(),u.textContent=`${o.ledCount} LEDs · rms ${(H.rmsReprojPx||0).toFixed(1)} px · ${new Date(H.updatedAt).toLocaleDateString()}`+(b(o)?` · ${te}`:``),d.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e)),Fe(`camera-path`,`Camera path`,!1,e=>{V&&(V.showTrajectory=e)})),E.mesh.content.append(we(t,H.mesh??null,e=>V?.setMesh(e))),q=ze({mapId:t,map:()=>H.map,topology:()=>U??H?.topology??null,view:()=>V,screenEl:s,stage:f,initial:H.groups??null,onLayout:()=>Q()}),E.groups.content.append(q.el),_.append(Ie(`xform`,`move`,`Transform`),Ie(`topo`,`tree`,`Topology`),Ie(`groups`,`groups`,`Groups`),Ie(`mesh`,`cube`,`Digital twin`)),w.append(X(`download`,`Export`,()=>{H&&Ke(H,U??H.topology??null)}),X(`map-to-device`,`Push`,()=>void bt()));let c=H.map.leds.length===0;w.append(Le(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),c?`This map has no solved LEDs to register a new scan to.`:null)),pe()&&w.append(Le(X(`alert`,`Bundle`,()=>void vt()),H.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),We(w,H.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(T(t))),H.topology&&H.topology.segments.length>0&&(U=m(H.topology),V.setTopology(U)),De=Z(H.topology??null),ht(),n.topologyOpen?Ye(`topo`):n.groupsOpen&&Ye(`groups`)}function Ue(){if(H=le(),H===null){N.hidden=!0,s.replaceChildren(I(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=H.map;V=new v(l,t),V.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,V.setTrajectory(t.trajectory??null),V.start();let n=se.lastPulled()?.info;u.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),d.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e))),H.topology&&H.topology.segments.length>0&&(U=m(H.topology),V.setTopology(U));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=b(t);r.textContent=i?te:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=C({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let t=g.client;if(!t?.isConnected){F(`No device connected`,{error:!0}),a.disabled=!1;return}se.save(t).then(t=>{F(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{a.disabled=!1,F(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(_.append(X(`download`,`Export`,()=>{H&&Ke(H,U??null)})),i){N.prepend(I(r));return}We(_,`Calibrate`,()=>void ce(t=>e.navigate(t))),N.prepend(I(r,a))}function We(e,t,n){if(ae)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,s=0;function c(){let t=g.client,n=t?.isConnected&&D(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===a)return;i=n,a=c;let l=++s,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=o(n);d===void 0&&r.remove(),u(d),ee(n).then(e=>{l===s&&u(e)})}let l=g.subscribe(c);oe=()=>{s++,l()},c()}function Ge(e,t){V&&(V[e]=t)}let Ke=async(e,n)=>{let r=(await i.get(t).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:n,groups:r})};function Q(){let e=O?E[O].content.offsetHeight:0;ne.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){y.position(O?E[O].tool:null)}function Je(){for(let[e,t]of[[h,_],[S,w]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=O?E[O]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&M?.unobserve(t.content),n&&M?.observe(n.content),s.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Q(),qe(),e===`topo`&&U===null&&gt()}let Xe=!1;function Ze(){ie=!0,Be(),Ve()}function Qe(e){if(H===null)return;let t=ye(H.map,U??void 0,e);H.map=t.map,t.topology&&(U=t.topology),V?.update(H.map),U&&V?.setTopology(U),Ze()}function $e(e){if(H===null)return;let t=it(),n=H.map,r=U??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ye(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(H.map=n,r&&(U=r),V?.update(H.map),U&&V?.setTopology(U),Ze())}function it(){let e=H?he(H.map):null;return e?e.centroid:[0,0,0]}function at(){if(H===null)return;let e=ve(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),F(`Centered on origin`)}function ot(){if(H===null)return;let e=ge(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),F(`Scaled to unit box`)}async function st(){let e=await i.get(t);e&&(H=e,U=e.topology&&e.topology.segments.length>0?e.topology:null,V?.update(H.map),V?.setTopology(U),ie=!1,Be(),Ve(),F(`Reverted edits`))}async function ct(){H===null||!ie||(await i.setMap(t,H.map,U??void 0),ie=!1,Ve(),De=Z(U),Be(),F(`Transform saved`))}function lt(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=C({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Qe({translate:e})),n=e(`Rotate`,0,e=>$e(e)),r=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));Oe=X(`save`,`Save`,()=>void ct());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,at),X(`autoscale`,`Autoscale`,ot),X(`reset`,`Reset`,()=>void st()),Oe),E.xform.content.append(t,n,r,i),Ve()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=Y;$.textContent=Ce(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${xe(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=E.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,ut);let n=A({label:`Cleanup`,min:0,max:1,step:.02,value:K,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{K=e,gt()}});e.append(n.el),ke=n.el,Ae=n.input;let r=Re(`Fine-tune`,G),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=G?``:`none`;let a=()=>{ke?.classList.toggle(`k-slider--disabled`,G),Ae&&(Ae.disabled=G)};a(),r.addEventListener(`click`,()=>{G=!G,i.style.display=G?``:`none`,r.classList.toggle(`topo-disclosure--open`,G),r.setAttribute(`aria-expanded`,String(G)),a()});let o=(e,t,n,r,a)=>{i.append(A({label:t,min:n,max:r,step:a,value:Te[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Te[e]=t,gt(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,dt);let s=Re(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Pe(e,!1,e=>{je[t]=e,V?.setDebugOverlay(Y,je)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:Y?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=A({label:`Stage`,min:0,max:f.length,step:1,value:Me,format:p,onInput:e=>{Me=e,Ne()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),m.el.classList.toggle(`topo-debug-layers--off`,!J)};h();let g=Pe(`Diagnostics`,J,e=>{J=e,h(),e?gt():(Y=null,Me=0,m.input.value=`0`,m.setValueText(p(0)),V?.setStage(null),V?.setDebugOverlay(null,je),mt())});l.append(g,u,m.el,$,ft,pt),e.append(s,l),mt(),Ee=C({label:`Save`,icon:`save`,onClick:()=>void _t()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(Ee),e.append(_),Be()}async function gt(e=!1){if(H===null||V===null)return;let t=H.map,n=e||G?{...Te}:nt(K,Te);J&&(n.debug=!0),Se?.abort();let r=new AbortController;Se=r;let i=window.setTimeout(()=>{Se===r&&(dt.style.display=``)},300);try{let e=await c(t,n,{signal:r.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,U=m(e),V.setTopology(U),Y=J?e.debug??null:null,V.setDebugOverlay(Y,je),Ne(),mt(),Be();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||F(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{Se===r&&(Se=null,clearTimeout(i),dt.style.display=`none`)}}async function _t(){if(U===null||U.segments.length===0){F(`No topology to save`,{error:!0});return}await i.setTopology(t,U),H&&(H.topology=U),De=Z(U),Be(),F(`Topology saved`)}async function vt(){if(!H)return;let e=await i.getObservations(t);if(!e){F(`This map kept no capture data`,{error:!0});return}let n=fe({name:H.name,map:H.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:r.version??null,gitCommit:r.gitCommit,gitDirty:r.gitDirty},solver:{version:null,wasmSha256:null},device:de()}),a=await ue.save(n);F(a?`Capture bundle saved (${a.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,a?{}:{error:!0})}function yt(){if(ae)return;let e=n.preview||H===null?null:W.get(t);if(P.hidden=e===null,R.disabled=z,e===null)return;let r=z?`Sending the map to the lamp…`:`${me} ${e.reason}`;L.textContent!==r&&(L.textContent=r);let i=g.client;!e.maybeThere||z||!i?.isConnected||B===i.welcome||(B=i.welcome,se.probe(i).then(e=>{!ae&&`info`in e&&e.info.mapId===H?.map.mapId&&W.clear(t)}))}async function bt(){if(z)return;let e=g.client;if(e===null||!e.isConnected){F(`No device connected`,{error:!0}),be();return}if(H!==null){if(b(H.map)){F(k,{error:!0,ms:9e3});return}z=!0,yt();try{let n=await W.trySend(e,H.map,W.get(t)?.maybeThere);if(W.record(t,n),n!==null)return;U&&U.segments.length>0&&await e.submitTopology(U);let r=(await i.get(t))?.groups??null,a=_e();r&&r.groups.length>0&&a.supported(e)?(await a.send(e,{...r,mapId:H.map.mapId},H.map.ledCount),F(`Sent to device with ${r.groups.length} LED group${r.groups.length===1?``:`s`}`)):F(`Sent to device`)}catch(e){F(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{z=!1,yt()}}}return{el:s,title:a,details:N,onMount:()=>{M=new ResizeObserver(()=>{Je(),O&&(Q(),qe())}),M.observe(h),M.observe(_),n.preview||(M.observe(S),M.observe(w)),n.preview||(re=[W.subscribe(yt),g.subscribe(yt)]),He()},onUnmount:()=>{ae=!0;for(let e of re)e();M?.disconnect(),oe?.(),Se?.abort(),q?.dispose(),V?.stop(),V=null}}}export{it as MapDetailScreen};