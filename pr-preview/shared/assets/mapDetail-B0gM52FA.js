import{An as e,Bi as t,Dn as n,El as r,En as i,Fi as a,Fn as o,Hi as s,In as c,J as l,Jn as u,Ln as d,Lt as f,Mn as p,Ni as m,Nn as h,On as g,Or as _,Pi as v,Pn as y,Ri as b,Rt as x,Sl as S,Sn as C,Tn as w,To as T,Wd as E,Y as D,al as O,dl as k,dr as A,gl as j,ji as M,jn as N,kn as P,ol as F,pl as I,sl as L,wn as R,yl as z,zi as B}from"./app-startup-CQ-r7nOT.js";import{a as V,c as H,i as U,l as W,n as G,o as K,r as ee,s as te,t as q}from"./ledGroups-DAPETH7V.js";import{o as ne,r as re,s as ie}from"./deviceMapCard-J4xwfKUz.js";import{a as ae,m as oe,p as se,t as ce}from"./debugMode-7LlWWeZA.js";import{t as le}from"./saveFile-CHdo0iew.js";import{a as ue,i as de,n as fe,o as pe,s as me}from"./groupDevice-2IoUEC6l.js";import{r as he}from"./deviceSheet-D_S64dT9.js";function ge(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function _e(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ve(e){let t=e.coincident.length,n=_e(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ge(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function ye(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(O({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),O({label:`Save mesh`,onClick:()=>{C.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>S(String(e),{error:!0}))}}),O({label:`Remove mesh`,variant:`danger`,onClick:()=>{C.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>S(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){S(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=A(new Uint8Array(t),e.name),d(),u()}).catch(e=>S(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var be=!1;function J(){if(be||typeof document>`u`)return;be=!0;let e=document.createElement(`style`);e.textContent=xe,document.head.appendChild(e)}var xe=`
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
`;function Y(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Se=Array.from({length:12},(e,t)=>q(t));function X(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(N(n,r))return`A group can't go inside itself.`;if(o(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=o(e.groups,r,n);return Ce({...e,groups:i},t,n)}return w(e.groups).includes(n)?`There's already a group called '${n}'.`:Ce({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Ce(e,t,n){let r=W(e,Math.max(1,t)).filter(e=>(e.path===void 0||N(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function we(e){J();let t=!1,n=I(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let l=document.createElement(`label`);l.className=`gsheet-field`;let u=document.createElement(`span`);u.textContent=`Inside`;let d=document.createElement(`select`),f=document.createElement(`option`);f.value=``,f.textContent=`Top level`,d.append(f);for(let t of w(e.doc.groups)){if(e.moving!==void 0&&N(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,d.append(n)}d.value=e.initialParent??``,l.append(u,d),r.append(i,l);let p=e.initialColor??Se[0],m=null;e.showColor!==!1&&(m=Te(p,e=>p=e).el,r.append(m));let h=O({label:e.confirmLabel,variant:`primary`,block:!0}),g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(h),e.onBack&&g.append(O({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(g),n.body.append(r);let _=()=>{let e=H(o.value);return d.value?e?`${d.value}.${e}`:`${d.value}.`:e},v=()=>{let t=_(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?X(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),h.disabled=!n||r!==null};return o.addEventListener(`input`,v),d.addEventListener(`change`,v),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!h.disabled&&h.click()}),h.addEventListener(`click`,()=>{let r=_();X(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,p))}),v(),D()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function Te(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Se){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,Y(e)),n.dataset.c=String(e),n.style.background=Y(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let d=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],f=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),p=l({value:d(a),title:`Group colour`,display:u,onInput:e=>{a=f(e),s(),t(a)}}),m=document.createElement(`span`);return m.textContent=`Custom…`,c.append(p.el,m),s(),n.append(r,i,c),{el:n}}function Ee(e,t,n){J();let r=I(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Te(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(O({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Z(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function De(e,t,n,r,i=Z(e,t,n)){J();let a=I(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(O({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),O({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Oe(e,t,n){J();let r=I(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(O({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function ke(e,t,n){J();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(r(e.icon));let i=document.createElement(`span`);return i.textContent=e.label,n.append(i),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(D()){let n=I(e),r=document.createElement(`div`);r.className=`gsheet gmenu-list`,r.style.gap=`var(--sp-2)`;for(let e of t){let t=i(e,n.close);t.style.minHeight=`48px`,r.append(t)}n.body.append(r);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,e);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of t)a.append(i(e,s));document.body.append(a);let c=n.getBoundingClientRect(),l=a.offsetWidth,u=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,a.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function Ae(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function je(e){J();let t=I(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=P(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Ae(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let d=document.createElement(`pre`);d.className=`gsheet-report`,d.style.display=`none`;let f=O({label:`Send`,icon:`map-to-device`,block:!0}),p=O({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});f.addEventListener(`click`,()=>{f.disabled=!0,f.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{d.style.display=``,d.textContent=e.join(`
`)||`Sent.`,f.style.display=`none`,p.querySelector(`span`).textContent=`Done`}).catch(e=>{d.style.display=``,d.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,f.disabled=!1,f.querySelector(`span`).textContent=`Try again`})});let m=document.createElement(`div`);m.className=`gsheet-btns`,m.append(f,p),n.append(r,a,u,d,m),t.body.append(n)}var Me=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ne(t){J();let n=t.map.leds.map(e=>e.id),a=new Set(t.initial??[]),o=new Set(t.locked??[]),s=`lasso`,l=!1,u=!0,f=t.topology?.associations??[],p=document.createElement(`div`);p.className=`gsel`;let m=document.createElement(`div`);m.className=`gsel-top`;let h=document.createElement(`button`);h.type=`button`,h.className=`k-btn k-btn--quiet gsel-cancel`,h.append(r(`close`));let g=document.createElement(`span`);g.textContent=`Cancel`,h.append(g);let _=document.createElement(`div`);_.className=`gsel-title`;let v=document.createElement(`b`);v.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let b=document.createElement(`span`);b.className=`gsel-count`,b.setAttribute(`aria-live`,`polite`),_.append(v,b),m.append(h,_);let x=document.createElement(`div`);x.className=`gsel-bar`,x.setAttribute(`role`,`toolbar`),x.setAttribute(`aria-label`,`Select LEDs`);let C=(e,t,n)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`gsel-tool`,i.append(r(t));let a=document.createElement(`span`);return a.textContent=e,i.append(a),i.addEventListener(`click`,n),i},w=document.createElement(`div`);w.className=`gsel-row gsel-tools`;let T=new Map;for(let e of Me){let t=C(e.label,e.icon,()=>R(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&f.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),T.set(e.id,t),w.append(t)}let E=document.createElement(`div`);E.className=`gsel-row gsel-actions`;let D=document.createElement(`div`);D.className=`gsel-seg`,D.setAttribute(`role`,`radiogroup`),D.setAttribute(`aria-label`,`Add or remove`),D.setAttribute(`data-layout-joined`,``);let O=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{l=t,B()}),n},k=O(`Add`,!1),A=O(`Remove`,!0);D.append(k,A);let j=C(`Invert`,`invert`,()=>{a=e(a,n),B()});j.title=`Invert (I)`;let M=C(`Clear`,`eraser`,()=>{a=new Set,B()}),N=document.createElement(`button`);N.type=`button`,N.className=`k-btn gsel-next`,N.textContent=t.nextLabel,N.title=`${t.nextLabel} (Enter)`,N.addEventListener(`click`,()=>{if(N.disabled)return;let e=[...a].sort((e,t)=>e-t);U(),t.onNext(e)}),E.append(D,j,M,N);let P=document.createElement(`div`);P.className=`gsel-opts`;let F=document.createElement(`button`);F.type=`button`,F.className=`gsel-near`,F.setAttribute(`role`,`switch`);let I=document.createElement(`span`);I.textContent=`Nearest side only`,F.append(r(`eye`),I),F.title=`Lasso and box take only the LEDs facing you`,F.addEventListener(`click`,()=>{u=!u,B()});let L=document.createElement(`span`);L.className=`gsel-hint`,L.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,P.append(F,L),x.append(w,E,P),p.append(m,x);function R(e){if(e===`segment`&&f.length===0){S(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(e===`range`){Oe(t.map.ledCount,l,(e,n)=>{a=i(a,y(e,n,t.map.ledCount),l?`remove`:`add`),B()});return}s=e,B()}let z=(e,t)=>{if(s===`segment`){let t=e[0];if(t===void 0)return;a=i(a,d(f,t),l?`remove`:`add`)}else a=t===`toggle`?i(a,e,`toggle`):i(a,e,l||t===`remove`?`remove`:`add`);B()};function B(){for(let[e,t]of T){let n=e===s;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}k.setAttribute(`aria-checked`,String(!l)),A.setAttribute(`aria-checked`,String(l)),F.setAttribute(`aria-pressed`,String(u)),F.setAttribute(`aria-checked`,String(u));let e=s===`lasso`||s===`box`?s:`tap`;t.view.setSelectionTool(e,z),t.view.selectionNearestSide=u,t.view.setSelectedLeds(a),t.view.setLockedLeds(o.size?o:null);let n=a.size,r=c(a);b.textContent=`${n} LED${n===1?``:`s`}`+(r>1?` · ${r} runs`:``)+(o.size?` · ${o.size} from subgroups`:``),N.disabled=(t.requireSome??!0)&&n===0}let V=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),W();else if(n===`enter`)e.preventDefault(),N.click();else if(n===`i`)j.click();else{let e=Me.find(e=>e.key===n);e&&R(e.id)}},H=!0;function U(){H&&(H=!1,document.removeEventListener(`keydown`,V),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),p.remove())}function W(){U(),t.onCancel()}return h.addEventListener(`click`,W),t.screenEl.classList.add(`detail--selecting`),t.stage.append(p),document.addEventListener(`keydown`,V),B(),{close:U,ids:()=>[...a].sort((e,t)=>e-t),el:p}}function Pe(e,t,n=w(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return q(i<0?0:i)}function Fe(e,t,n,r){let i=w(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=Y(Pe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=ee(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=Y(Pe(e,r,i)),a.set(r,o)),o})}var Q=e=>JSON.stringify(V(e).groups);function Ie(e){J();let t=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=r,a=Q(r),l=te(r,t()),u=null,d=!1,f=null,m=null,v=document.createElement(`div`);v.className=`grp-panel`;let y=document.createElement(`div`);y.className=`grp-head`;let x=document.createElement(`div`),E=document.createElement(`div`);E.className=`grp-head-title`,E.textContent=`Groups`;let D=document.createElement(`div`);D.className=`grp-head-meta`,x.append(E,D);let A=k(`more`,{title:`More`,onClick:()=>ke(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=W();if(r.groups.length===0)return;let t=w(r.groups).length;De(``,0,e,()=>z({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],A)});y.append(x,A);let j=document.createElement(`div`);j.className=`grp-banner`,j.style.display=`none`;let M=document.createElement(`ul`);M.className=`grp-tree`,M.setAttribute(`aria-label`,`LED groups`);let N=document.createElement(`div`);N.className=`grp-empty`;let P=document.createElement(`div`);P.className=`grp-footer`;let F=O({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ie()}),I=O({label:`Save`,icon:`save`,onClick:()=>void de()});P.append(F,I);let L=O({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>me()});L.classList.add(`grp-send`),L.style.display=`none`;let R=document.createElement(`p`);R.className=`gsheet-note`,R.style.display=`none`,v.append(y,j,M,N,P,L,R);function z(e,n=!0){r=e,l=te(r,t()),(!n||u!==null&&!l.byPath.has(u))&&(u=null),H()}function B(){let t=e.view();if(t){if(!d){t.setGroupColors(null);return}t.setGroupColors(Fe(r,l,e.map(),u))}}function H(){let n=w(r.groups);D.textContent=r.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${W()} of ${t()} LEDs grouped`,M.innerHTML=``;for(let e of n)M.append(ee(e,n));if(M.style.display=n.length?``:`none`,N.style.display=n.length?`none`:``,!n.length){N.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,N.append(e)}I.disabled=Q(r)===a,B(),e.onLayout()}function W(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function ee(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(u===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(g(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=l.byPath.get(e),o=a?a.members.length:0,s=i?K(i.ranges):[],d=a?a.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${e}`,f.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=Y(Pe(r,e,t)),f.append(m),f.addEventListener(`click`,()=>ce(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(u===e));let _=document.createElement(`span`);_.className=`grp-name`+(i?``:` grp-name--implicit`),_.textContent=p(e);let v=document.createElement(`span`);v.className=`grp-count`;let y=c(s);v.textContent=`${o} LED${o===1?``:`s`}`+(d?` · ${d} subgroup${d===1?``:`s`}`:``)+(y>1?` · ${y} runs`:``),h.append(_,v),h.addEventListener(`click`,()=>{u=u===e?null:e,H()});let b=k(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>ke(e,ne(e),b)),n.append(f,h,b),n}function ne(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>oe(e)},{label:`Rename`,icon:`tag`,onClick:()=>se(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ie(e)},{label:`Move under…`,icon:`folder`,onClick:()=>se(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ce(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>le(e)}]}function re(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function ie(e=``){ue({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ae(t,e)})}function ae(e,n){let i=w(r.groups);we({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:t(),initialParent:n,initialColor:q(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>ue({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ae(e,n)}),onConfirm:(t,n)=>{let i=U({...r,groups:[...r.groups,{path:t,ranges:G(e),color:n}]});u=t,z(i),S(`Group '${t}' created: ${e.length} LEDs`)}})}function oe(e){let t=r.groups.find(t=>t.path===e),n=t?K(t.ranges):[],i=new Set(n),a=l.byPath.get(e)?.members??new Uint32Array;ue({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{z({...r,groups:re(e,{ranges:G(t)})}),u=e,H()}})}function se(e,n){we({title:n,doc:r,ledCount:t(),initialName:p(e),initialParent:h(e),moving:e,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=o(r.groups,e,t);n!==null&&(u!==null&&(u===e||u.startsWith(e+`.`))&&(u=t+u.slice(e.length)),z({...r,groups:n}))}})}function ce(e){Ee(`Colour of ${e}`,Pe(r,e),t=>z({...r,groups:re(e,{color:t})}))}function le(e){let t=w(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;De(e,t,l.byPath.get(e)?.members.length??0,()=>{z({...r,groups:n(r.groups,e)},!1),S(`Deleted '${e}'`)})}function ue(t){let n=e.view();if(!n)return;f?.close();let r=u;u=null,B(),f=Ne({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{f=null,t.onNext(e)},onCancel:()=>{f=null,u=r,H()}})}async function de(){let t=V({...r,mapId:e.map().mapId});await C.setGroups(e.mapId,t.groups.length?t:null),i=t,a=Q(r),H(),S(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let pe=fe();function me(){let n=_.client;if(!n?.isConnected){S(`No device connected`,{error:!0});return}if(s(e.map())){S(b,{error:!0});return}let i=V({...r,mapId:e.map().mapId});if(m&&m.mapId!==i.mapId){S(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}je({deviceName:n.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:i,send:async()=>{Q(r)!==a&&await de();let e=await pe.send(n,i,t());return m=await pe.read(n).catch(()=>m),ge(),e}})}function he(){let t=_.client;if(L.style.display=`none`,R.style.display=`none`,!t?.isConnected){m=null,ge();return}if(!pe.supported(t)){R.style.display=``,R.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}L.style.display=``,pe.read(t).then(e=>{m=e,ge()}).catch(()=>{m=null,ge()}),e.onLayout()}function ge(){j.innerHTML=``;let t=V({...i,mapId:e.map().mapId}),n=t.groups.length?T(t):0,r=m!==null&&m.mapId===t.mapId&&m.groupsHash!==n;if(j.style.display=r?``:`none`,r&&m){let n=m,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(O({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=_.client;t?.isConnected&&pe.pull(t).then(async t=>{m=t,z({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await de(),ge()}).catch(e=>S(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),O({label:`Send mine`,icon:`map-to-device`,onClick:()=>me()})),j.append(i,o)}e.onLayout()}return H(),{el:v,activate:()=>{d=!0,B(),he()},deactivate:()=>{d=!1,u=null,f?.close(),f=null,H()},newGroup:()=>ie(),dirty:()=>Q(r)!==a,dispose:()=>{f?.close(),f=null}}}var Le=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Re(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function ze(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Be(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Ve(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function He(e,t={}){let n=Re(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ue(t.groups??null,n),d=ze(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Be(s[p-1],s[p])),f.push({index:p,xyz:Ve(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ue(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=te(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function $(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function We(e,t={}){let n=[Le.join(`,`)];for(let r of He(e,t))n.push([r.index,$(r.xyz[0],5),$(r.xyz[1],5),$(r.xyz[2],5),+!!r.mapped,$(r.confidence,3),r.channel,r.channelIndex,r.segment,$(r.arclength,5),$(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ge(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ke(e,t={}){let n=He(e,{...t,up:`y`}),r=ze(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number($(e.xyz[0],5)),y:Number($(e.xyz[1],5)),z:Number($(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ge(o)}};return JSON.stringify(c,null,2)}function qe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Je=!1;function Ye(){if(Je||typeof document>`u`)return;Je=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Xe(e){let t=_.client;if(!t?.isConnected)return null;try{return ze(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Ze(e){Ye();let{name:t,map:n,topology:r}=e,i=I(`Export map`,{desktop:`details`}),a=Re(n),o=null,s=`y`,c=()=>{let e=He(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=L({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=L({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let m=(e,n,r)=>{try{le(r(),qe(t,e),n)}catch(e){S(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},h=document.createElement(`div`);h.className=`mapexport-actions`,h.append(O({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>m(`csv`,`text/csv`,()=>We(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),O({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>m(`lxf`,`application/json`,()=>Ke(n,{name:t,topology:r,channels:o}))})),i.body.append(l,h),Xe(a).then(e=>{e&&(o=e,c())})}var Qe={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function $e(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function et(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function tt(e,n,i={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let c=document.createElement(`div`);c.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let u=document.createElement(`div`);u.className=`detail-meta metric`;let d=document.createElement(`div`);d.className=`detail-viewtoggles`;let p=document.createElement(`div`);p.className=`detail-stage`,p.append(l,d,u);let h=document.createElement(`div`);h.className=`detail-dock`;let g=document.createElement(`div`);g.className=`detail-toolrow`,g.addEventListener(`scroll`,Be,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let b=z();i.preview||y.append(b.el),g.append(y);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,Be,{passive:!0});let T=i.preview?y:document.createElement(`div`);i.preview||(T.className=`detail-tools detail-actions`,T.setAttribute(`role`,`group`),T.setAttribute(`aria-label`,`Map actions`),w.append(T));let D={xform:et(`xform`,`detail-xform`),topo:et(`topo`),groups:et(`groups`,`detail-groups`),mesh:et(`mesh`)},k=null,A=null,N=document.createElement(`div`);N.className=`detail-panelregion`,N.append(D.xform.el,D.topo.el,D.groups.el,D.mesh.el),i.preview||h.append(N),h.append(g),i.preview||h.append(w);let P=document.createElement(`div`);P.className=`detail-controls`,P.append(h),c.append(p,P);let I=!1,L=!1,V=null,H,U=null,W=null,G=null,K=!1,ee=.5,te={...Qe},q=null,le=null,_e=``,be=null,J=null,xe=null,Y=!1,Se={coincident:!1,edges:!1,chords:!1},X=null,Ce=0,we=()=>{let e=X?.stages??[];V?.setStage(Ce>0?e[Ce-1]??null:null)},Te=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Ee=(e,t,n,i)=>{let a=document.createElement(`button`);return a.type=`button`,a.className=`viewtoggle`+(n?` viewtoggle--on`:``),a.title=t,a.setAttribute(`aria-label`,t),a.setAttribute(`aria-pressed`,String(n)),a.appendChild(r(e)),a.addEventListener(`click`,()=>{n=!n,a.classList.toggle(`viewtoggle--on`,n),a.setAttribute(`aria-pressed`,String(n)),i(n)}),a},Z=(e,t,n)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`k-actiontile`,i.append(r(e));let a=document.createElement(`span`);return a.textContent=t,i.appendChild(a),i.addEventListener(`click`,n),i},De=(e,t,n)=>{let r=D[e],i=Z(t,n,t=>{let n=k===e?null:e;Ve(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Oe=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),S(t)},{capture:!0}),e),ke=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(r(`chevron-down`));let i=document.createElement(`span`);return i.textContent=e,n.appendChild(i),n},Ae=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},je=()=>{if(!le)return;let e=Ae(W);le.disabled=e===`none`||e===_e},Me=()=>{be&&(be.disabled=!I)};async function Ne(){if(i.preview)return Pe();let r=await C.get(n);if(L)return;if(!r){P.hidden=!0,c.replaceChildren(F(`Map not found.`));return}U=r,o.textContent=U.name||`Map`,o.title=o.textContent,_.setSelectedMap(n);let a=U.map;V=new R(l,a),V.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,V.setTrajectory(a.trajectory??null),V.setMesh(U.mesh??null),V.start(),u.textContent=`${a.ledCount} LEDs · rms ${(U.rmsReprojPx||0).toFixed(1)} px · ${new Date(U.updatedAt).toLocaleDateString()}`+(s(a)?` · ${t}`:``),d.append(Ee(`grid`,`Grid`,V.showGrid,e=>Q(`showGrid`,e)),Ee(`triad`,`World triad`,V.showTriad,e=>Q(`showTriad`,e)),Ee(`camera-path`,`Camera path`,!1,e=>{V&&(V.showTrajectory=e)})),D.mesh.content.append(ye(n,U.mesh??null,e=>V?.setMesh(e))),q=Ie({mapId:n,map:()=>U.map,topology:()=>W??U?.topology??null,view:()=>V,screenEl:c,stage:p,initial:U.groups??null,onLayout:()=>Re()}),D.groups.content.append(q.el),y.append(De(`xform`,`move`,`Transform`),De(`topo`,`tree`,`Topology`),De(`groups`,`groups`,`Groups`),De(`mesh`,`cube`,`Digital twin`)),T.append(Z(`download`,`Export`,()=>{U&&Le(U,W??U.topology??null)}),Z(`map-to-device`,`Push`,()=>void dt()));let f=U.map.leds.length===0;T.append(Oe(Z(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),f?`This map has no solved LEDs to register a new scan to.`:null)),ce()&&T.append(Oe(Z(`alert`,`Bundle`,()=>void ut()),U.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Fe(T,U.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(M(n))),U.topology&&U.topology.segments.length>0&&(W=x(U.topology),V.setTopology(W)),_e=Ae(U.topology??null),st(),i.topologyOpen?Ve(`topo`):i.groupsOpen&&Ve(`groups`)}function Pe(){if(U=ie(),U===null){P.hidden=!0,c.replaceChildren(F(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=U.map;V=new R(l,n),V.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,V.setTrajectory(n.trajectory??null),V.start();let r=ne.lastPulled()?.info;u.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),d.append(Ee(`grid`,`Grid`,V.showGrid,e=>Q(`showGrid`,e)),Ee(`triad`,`World triad`,V.showTriad,e=>Q(`showTriad`,e))),U.topology&&U.topology.segments.length>0&&(W=x(U.topology),V.setTopology(W));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=s(n);i.textContent=a?t:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=O({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let t=_.client;if(!t?.isConnected){S(`No device connected`,{error:!0}),o.disabled=!1;return}ne.save(t).then(t=>{S(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{o.disabled=!1,S(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(y.append(Z(`download`,`Export`,()=>{U&&Le(U,W??null)})),a){P.prepend(F(i));return}Fe(y,`Calibrate`,()=>void re(t=>e.navigate(t))),P.prepend(F(i,o))}function Fe(e,t,n){if(L)return;let r=Z(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,o,s=0;function c(){let t=_.client,n=t?.isConnected&&v(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===o)return;i=n,o=c;let l=++s,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=a(n);d===void 0&&r.remove(),u(d),m(n).then(e=>{l===s&&u(e)})}let l=_.subscribe(c);H=()=>{s++,l()},c()}function Q(e,t){V&&(V[e]=t)}let Le=async(e,t)=>{let r=(await C.get(n).catch(()=>void 0))?.groups??e.groups??null;Ze({name:e.name,map:e.map,topology:t,groups:r})};function Re(){let e=k?D[k].content.offsetHeight:0;N.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function ze(){b.position(k?D[k].tool:null)}function Be(){for(let[e,t]of[[g,y],[w,T]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ve(e){let t=k?D[k]:null,n=e?D[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!He&&(Xe(),He=!0);for(let e of Object.values(D)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),c.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Re(),ze(),e===`topo`&&W===null&&ct()}let He=!1;function Ue(){I=!0,je(),Me()}function $(e){if(U===null)return;let t=me(U.map,W??void 0,e);U.map=t.map,t.topology&&(W=t.topology),V?.update(U.map),W&&V?.setTopology(W),Ue()}function We(e){if(U===null)return;let t=Ge(),n=U.map,r=W??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=me(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(U.map=n,r&&(W=r),V?.update(U.map),W&&V?.setTopology(W),Ue())}function Ge(){let e=U?ue(U.map):null;return e?e.centroid:[0,0,0]}function Ke(){if(U===null)return;let e=pe(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),V?.update(U.map),W&&V?.setTopology(W),Ue(),S(`Centered on origin`)}function qe(){if(U===null)return;let e=de(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),V?.update(U.map),W&&V?.setTopology(W),Ue(),S(`Scaled to unit box`)}async function Je(){let e=await C.get(n);e&&(U=e,W=e.topology&&e.topology.segments.length>0?e.topology:null,V?.update(U.map),V?.setTopology(W),I=!1,je(),Me(),S(`Reverted edits`))}async function Ye(){U===null||!I||(await C.setMap(n,U.map,W??void 0),I=!1,Me(),_e=Ae(W),je(),S(`Transform saved`))}function Xe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=O({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>$({translate:e})),n=e(`Rotate`,0,e=>We(e)),r=e(`Scale`,1,e=>$({scale:e,pivot:Ge()}));be=Z(`save`,`Save`,()=>void Ye());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Z(`center`,`Center`,Ke),Z(`autoscale`,`Autoscale`,qe),Z(`reset`,`Reset`,()=>void Je()),be),D.xform.content.append(t,n,r,i),Me()}let tt=document.createElement(`div`);tt.className=`topo-summary metric`;let nt=document.createElement(`div`);nt.className=`topo-progress`,nt.style.display=`none`;let rt=document.createElement(`div`);rt.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!Y){rt.textContent=``,rt.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(X===null){rt.textContent=`Diagnostics on — extracting…`,rt.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=X;rt.textContent=ve(e),rt.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ge(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=D.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,tt);let n=j({label:`Cleanup`,min:0,max:1,step:.02,value:ee,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ee=e,ct()}});e.append(n.el),J=n.el,xe=n.input;let r=ke(`Fine-tune`,K),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=K?``:`none`;let a=()=>{J?.classList.toggle(`k-slider--disabled`,K),xe&&(xe.disabled=K)};a(),r.addEventListener(`click`,()=>{K=!K,i.style.display=K?``:`none`,r.classList.toggle(`topo-disclosure--open`,K),r.setAttribute(`aria-expanded`,String(K)),a()});let o=(e,t,n,r,a)=>{i.append(j({label:t,min:n,max:r,step:a,value:te[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{te[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,nt);let s=ke(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Te(e,!1,e=>{Se[t]=e,V?.setDebugOverlay(X,Se)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:X?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=j({label:`Stage`,min:0,max:f.length,step:1,value:Ce,format:p,onInput:e=>{Ce=e,we()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!Y),m.el.classList.toggle(`topo-debug-layers--off`,!Y)};h();let g=Te(`Diagnostics`,Y,e=>{Y=e,h(),e?ct():(X=null,Ce=0,m.input.value=`0`,m.setValueText(p(0)),V?.setStage(null),V?.setDebugOverlay(null,Se),ot())});l.append(g,u,m.el,rt,it,at),e.append(s,l),ot(),le=O({label:`Save`,icon:`save`,onClick:()=>void lt()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(le),e.append(_),je()}async function ct(e=!1){if(U===null||V===null)return;let t=U.map,n=e||K?{...te}:$e(ee,te);Y&&(n.debug=!0),G?.abort();let r=new AbortController;G=r;let i=window.setTimeout(()=>{G===r&&(nt.style.display=``)},300);try{let e=await f(t,n,{signal:r.signal,onProgress:e=>nt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,W=x(e),V.setTopology(W),X=Y?e.debug??null:null,V.setDebugOverlay(X,Se),we(),ot(),je();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);tt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||S(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{G===r&&(G=null,clearTimeout(i),nt.style.display=`none`)}}async function lt(){if(W===null||W.segments.length===0){S(`No topology to save`,{error:!0});return}await C.setTopology(n,W),U&&(U.topology=W),_e=Ae(W),je(),S(`Topology saved`)}async function ut(){if(!U)return;let e=await C.getObservations(n);if(!e){S(`This map kept no capture data`,{error:!0});return}let t=se({name:U.name,map:U.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:E.version??null,gitCommit:E.gitCommit,gitDirty:E.gitDirty},solver:{version:null,wasmSha256:null},device:oe()}),r=await ae.save(t);S(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=_.client;if(e===null||!e.isConnected){S(`No device connected`,{error:!0}),he();return}if(U!==null){if(s(U.map)){S(B,{error:!0,ms:9e3});return}try{await e.submitMap(U.map),W&&W.segments.length>0&&await e.submitTopology(W);let t=(await C.get(n))?.groups??null,r=fe();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:U.map.mapId},U.map.ledCount),S(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):S(`Sent to device`)}catch(e){S(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:c,title:o,details:P,onMount:()=>{A=new ResizeObserver(()=>{Be(),k&&(Re(),ze())}),A.observe(g),A.observe(y),i.preview||(A.observe(w),A.observe(T)),Ne()},onUnmount:()=>{L=!0,A?.disconnect(),H?.(),G?.abort(),q?.dispose(),V?.stop(),V=null}}}export{tt as MapDetailScreen};