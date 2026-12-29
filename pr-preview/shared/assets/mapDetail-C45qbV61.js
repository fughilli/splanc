import{$c as e,Ai as t,An as n,Cn as r,Dn as i,En as a,Fn as o,Gc as s,It as c,J as l,Kc as u,Kn as d,Li as f,Lt as p,Mi as m,Mn as h,Ni as g,Nn as _,Od as v,On as y,Pi as b,Pn as ee,Ri as x,Sn as S,Tn as C,Tr as w,Vi as te,Zc as T,al as E,bn as D,cl as O,fl as k,jn as A,kn as j,lr as M,nl as N,q as P,qc as F,wn as I,yo as ne,zi as L}from"./app-startup-B0xuGUox.js";import{a as R,c as z,i as B,l as V,n as H,o as U,r as re,s as ie,t as W}from"./ledGroups-DAPETH7V.js";import{o as ae,r as oe,s as se}from"./deviceMapCard-CKSZfJnk.js";import{m as ce,o as le,p as ue,r as de}from"./captureBundleStore-DQERWcQD.js";import{a as fe,i as pe,n as me,o as he,s as G}from"./groupDevice-B4foOQ0w.js";import{t as ge}from"./saveFile-CHdo0iew.js";import{r as _e}from"./deviceSheet-BTpaDNcp.js";function ve(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ye(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function be(e){let t=e.coincident.length,n=ye(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ve(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function xe(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),i.append(a,o,c,l,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,l.append(t,a),a.append(s({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),s({label:`Save mesh`,onClick:()=>{D.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>O(String(e),{error:!0}))}}),s({label:`Remove mesh`,variant:`danger`,onClick:()=>{D.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>O(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){O(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{r=M(new Uint8Array(t),e.name),f(),d()}).catch(e=>O(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),i}var Se=!1;function K(){if(Se||typeof document>`u`)return;Se=!0;let e=document.createElement(`style`);e.textContent=Ce,document.head.appendChild(e)}var Ce=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var we=Array.from({length:12},(e,t)=>W(t));function J(e,t,n,i){if(n===``||n.endsWith(`.`))return`Type a name.`;if(i!==void 0){if(n===i)return null;if(j(n,i))return`A group can't go inside itself.`;if(_(e.groups,i,n)===null)return`There's already a group called '${n}'.`;let r=_(e.groups,i,n);return Y({...e,groups:r},t,n)}return r(e.groups).includes(n)?`There's already a group called '${n}'.`:Y({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Y(e,t,n){let r=V(e,Math.max(1,t)).filter(e=>(e.path===void 0||j(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(t){K();let n=!1,i=e(t.title,{onClose:()=>{n||t.onClose?.()}}),a=document.createElement(`div`);if(a.className=`gsheet gsheet--name`,t.step){let e=document.createElement(`p`);e.className=`gsheet-step`,e.textContent=t.step,a.append(e)}let o=document.createElement(`label`);o.className=`gsheet-field`;let c=document.createElement(`span`);c.textContent=`Name`;let u=document.createElement(`input`);u.type=`text`,u.autocomplete=`off`,u.spellcheck=!1,u.placeholder=`e.g. Tip 3`,u.value=t.initialName??``;let d=document.createElement(`div`);d.className=`gsheet-slug`;let f=document.createElement(`div`);f.className=`gsheet-err`,f.setAttribute(`role`,`alert`),o.append(c,u,d,f);let p=document.createElement(`label`);p.className=`gsheet-field`;let m=document.createElement(`span`);m.textContent=`Inside`;let h=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,h.append(g);for(let e of r(t.doc.groups)){if(t.moving!==void 0&&j(e,t.moving)||e.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=e,n.textContent=e,h.append(n)}h.value=t.initialParent??``,p.append(m,h),a.append(o,p);let _=t.initialColor??we[0],v=null;t.showColor!==!1&&(v=Ee(_,e=>_=e).el,a.append(v));let y=s({label:t.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),t.onBack&&b.append(s({label:t.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,i.close(),t.onBack?.()}})),a.append(b),i.body.append(a);let ee=()=>{let e=z(u.value);return h.value?e?`${h.value}.${e}`:`${h.value}.`:e},x=()=>{let e=ee(),n=u.value.trim()!==``;d.textContent=n?`Saved as ${e}`:``;let r=n?J(t.doc,t.ledCount,e,t.moving):null;f.textContent=r??``,u.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return u.addEventListener(`input`,x),h.addEventListener(`change`,x),u.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let e=ee();J(t.doc,t.ledCount,e,t.moving)===null&&(n=!0,i.close(),t.onConfirm(e,_))}),x(),l()||requestAnimationFrame(()=>u.focus()),{close:i.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of we){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=P({value:l(a),title:`Group colour`,display:d,onInput:e=>{a=u(e),s(),t(a)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,c.append(f.el,p),s(),n.append(r,i,c),{el:n}}function De(t,n,r){K();let i=e(t),a=document.createElement(`div`);a.className=`gsheet`;let o=n;a.append(Ee(n,e=>o=e).el);let c=document.createElement(`div`);c.className=`gsheet-btns`,c.append(s({label:`Use this colour`,block:!0,onClick:()=>{i.close(),r(o)}})),a.append(c),i.body.append(a)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(t,n,r,i,a=X(t,n,r)){K();let o=e(`Delete group`),c=document.createElement(`div`);c.className=`gsheet gsheet--delete`;let l=document.createElement(`p`);l.className=`gsheet-msg`,l.style.margin=`0`,l.textContent=a;let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(s({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),s({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),c.append(l,u,d),o.body.append(c)}function ke(t,n,r){K();let i=e(n?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,t-1)}.`;let c=document.createElement(`div`);c.className=`gsheet-range`;let l=(e,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=e;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,t-1)),a.value=String(n),r.append(i,a),c.append(r),a},u=l(`From LED`,0),d=l(`To LED`,Math.max(0,t-1)),f=document.createElement(`div`);f.className=`gsheet-btns`,f.append(s({label:n?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),r(Number(u.value),Number(d.value))}})),a.append(o,c,f),i.body.append(a)}function Ae(t,n,r){K();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(k(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(l()){let r=e(t),a=document.createElement(`div`);a.className=`gsheet gmenu-list`,a.style.gap=`var(--sp-2)`;for(let e of n){let t=i(e,r.close);t.style.minHeight=`48px`,a.append(t)}r.body.append(a);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,t);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of n)a.append(i(e,s));document.body.append(a);let c=r.getBoundingClientRect(),u=a.offsetWidth,d=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-u,innerWidth-u-8))}px`,a.style.top=`${c.bottom+d+8>innerHeight?Math.max(8,c.top-d-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(t){K();let n=e(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let a=document.createElement(`p`);a.className=`gsheet-msg`,a.style.margin=`0`,a.textContent=`${t.next.groups.length} group${t.next.groups.length===1?``:`s`} to ${t.deviceName}.`;let o=i(t.before??[],t.next.groups),c=document.createElement(`ul`);c.className=`gsheet-diff`;let l=je(o),u=[`add`,`rem`,`chg`],d=[o.added.length,o.removed.length,o.changed.length],f=0;if(d.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=u[t],n.textContent=l[f++],c.append(n)}),t.before===null&&t.deviceHasGroups){c.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,c.append(e)}else if(l.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,c.append(e)}let p=document.createElement(`p`);p.className=`gsheet-note`,p.textContent=`A running effect that uses groups switches to the new ones between frames.`;let m=document.createElement(`pre`);m.className=`gsheet-report`,m.style.display=`none`;let h=s({label:`Send`,icon:`map-to-device`,block:!0}),g=s({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});h.addEventListener(`click`,()=>{h.disabled=!0,h.querySelector(`span`).textContent=`Sending…`,t.send().then(e=>{m.style.display=``,m.textContent=e.join(`
`)||`Sent.`,h.style.display=`none`,g.querySelector(`span`).textContent=`Done`}).catch(e=>{m.style.display=``,m.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,h.disabled=!1,h.querySelector(`span`).textContent=`Try again`})});let _=document.createElement(`div`);_.className=`gsheet-btns`,_.append(h,g),r.append(a,c,p,m,_),n.body.append(r)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){K();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),i=`lasso`,a=!1,s=!0,c=e.topology?.associations??[],l=document.createElement(`div`);l.className=`gsel`;let u=document.createElement(`div`);u.className=`gsel-top`;let d=document.createElement(`button`);d.type=`button`,d.className=`k-btn k-btn--quiet gsel-cancel`,d.append(k(`close`));let f=document.createElement(`span`);f.textContent=`Cancel`,d.append(f);let p=document.createElement(`div`);p.className=`gsel-title`;let m=document.createElement(`b`);m.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),p.append(m,g),u.append(d,p);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(k(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of Ne){let t=v(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&c.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let w=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{a=t,L()}),n},te=w(`Add`,!1),T=w(`Remove`,!0);C.append(te,T);let E=v(`Invert`,`invert`,()=>{n=y(n,t),L()});E.title=`Invert (I)`;let D=v(`Clear`,`eraser`,()=>{n=new Set,L()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...n].sort((e,t)=>e-t);B(),e.onNext(t)}),S.append(C,E,D,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(k(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{s=!s,L()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),_.append(b,S,j),l.append(u,_);function F(t){if(t===`segment`&&c.length===0){O(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,a,(t,r)=>{n=I(n,h(t,r,e.map.ledCount),a?`remove`:`add`),L()});return}i=t,L()}let ne=(e,t)=>{if(i===`segment`){let t=e[0];if(t===void 0)return;n=I(n,o(c,t),a?`remove`:`add`)}else n=t===`toggle`?I(n,e,`toggle`):I(n,e,a||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of x){let n=e===i;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}te.setAttribute(`aria-checked`,String(!a)),T.setAttribute(`aria-checked`,String(a)),M.setAttribute(`aria-pressed`,String(s)),M.setAttribute(`aria-checked`,String(s));let t=i===`lasso`||i===`box`?i:`tap`;e.view.setSelectionTool(t,ne),e.view.selectionNearestSide=s,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let o=n.size,c=ee(n);g.textContent=`${o} LED${o===1?``:`s`}`+(c>1?` · ${c} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&o===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),V();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)E.click();else{let e=Ne.find(e=>e.key===n);e&&F(e.id)}},z=!0;function B(){z&&(z=!1,document.removeEventListener(`keydown`,R),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),l.remove())}function V(){B(),e.onCancel()}return d.addEventListener(`click`,V),e.screenEl.classList.add(`detail--selecting`),e.stage.append(l),document.addEventListener(`keydown`,R),L(),{close:B,ids:()=>[...n].sort((e,t)=>e-t),el:l}}function Fe(e,t,n=r(e.groups)){let i=e.groups.find(e=>e.path===t)?.color??0;if(i)return i;let a=n.indexOf(t);return W(a<0?0:a)}function Ie(e,t,n,i){let a=r(e.groups);if(i!==null){let r=t.byPath.get(i),o=new Set(r?Array.from(r.members):[]),s=q(Fe(e,i,a));return n.leds.map(e=>o.has(e.id)?s:null)}let o=new Map;return n.leds.map(n=>{let r=re(t,n.id);if(r===null)return null;let i=o.get(r);return i===void 0&&(i=q(Fe(e,r,a)),o.set(r,i)),i})}var Z=e=>JSON.stringify(R(e).groups);function Le(e){K();let t=()=>e.map().ledCount,i=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},o=i,c=Z(i),l=ie(i,t()),u=null,d=!1,p=null,m=null,h=document.createElement(`div`);h.className=`grp-panel`;let g=document.createElement(`div`);g.className=`grp-head`;let v=document.createElement(`div`),y=document.createElement(`div`);y.className=`grp-head-title`,y.textContent=`Groups`;let b=document.createElement(`div`);b.className=`grp-head-meta`,v.append(y,b);let x=T(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=V();if(i.groups.length===0)return;let t=r(i.groups).length;Oe(``,0,e,()=>I({...i,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],x)});g.append(v,x);let S=document.createElement(`div`);S.className=`grp-banner`,S.style.display=`none`;let E=document.createElement(`ul`);E.className=`grp-tree`,E.setAttribute(`aria-label`,`LED groups`);let k=document.createElement(`div`);k.className=`grp-empty`;let j=document.createElement(`div`);j.className=`grp-footer`;let M=s({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>se()}),N=s({label:`Save`,icon:`save`,onClick:()=>void he()});j.append(M,N);let P=s({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});P.classList.add(`grp-send`),P.style.display=`none`;let F=document.createElement(`p`);F.className=`gsheet-note`,F.style.display=`none`,h.append(g,S,E,k,j,P,F);function I(e,n=!0){i=e,l=ie(i,t()),(!n||u!==null&&!l.byPath.has(u))&&(u=null),z()}function L(){let t=e.view();if(t){if(!d){t.setGroupColors(null);return}t.setGroupColors(Ie(i,l,e.map(),u))}}function z(){let n=r(i.groups);b.textContent=i.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${V()} of ${t()} LEDs grouped`,E.innerHTML=``;for(let e of n)E.append(re(e,n));if(E.style.display=n.length?``:`none`,k.style.display=n.length?`none`:``,!n.length){k.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,k.append(e)}N.disabled=Z(i)===c,L(),e.onLayout()}function V(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function re(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(u===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(a(e))),r.dataset.path=e;let o=i.groups.find(t=>t.path===e),s=l.byPath.get(e),c=s?s.members.length:0,d=o?U(o.ranges):[],f=s?s.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=q(Fe(i,e,t)),p.append(m),p.addEventListener(`click`,()=>de(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(u===e));let g=document.createElement(`span`);g.className=`grp-name`+(o?``:` grp-name--implicit`),g.textContent=n(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=ee(d);_.textContent=`${c} LED${c===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{u=u===e?null:e,z()});let y=T(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Ae(e,ae(e),y)),r.append(p,h,y),r}function ae(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>le(e)},{label:`Rename`,icon:`tag`,onClick:()=>ue(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>se(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ue(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>de(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>fe(e)}]}function oe(e,t){let n=i.groups.findIndex(t=>t.path===e);if(n>=0)return i.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;i.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let a=i.groups.slice();return a.splice(r+1,0,{path:e,ranges:[],...t}),a}function se(e=``){pe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ce(t,e)})}function ce(e,n){let a=r(i.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:i,ledCount:t(),initialParent:n,initialColor:W(a.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>pe({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ce(e,n)}),onConfirm:(t,n)=>{let r=B({...i,groups:[...i.groups,{path:t,ranges:H(e),color:n}]});u=t,I(r),O(`Group '${t}' created: ${e.length} LEDs`)}})}function le(e){let t=i.groups.find(t=>t.path===e),n=t?U(t.ranges):[],r=new Set(n),a=l.byPath.get(e)?.members??new Uint32Array;pe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{I({...i,groups:oe(e,{ranges:H(t)})}),u=e,z()}})}function ue(e,r){Te({title:r,doc:i,ledCount:t(),initialName:n(e),initialParent:A(e),moving:e,showColor:!1,confirmLabel:r===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=_(i.groups,e,t);n!==null&&(u!==null&&(u===e||u.startsWith(e+`.`))&&(u=t+u.slice(e.length)),I({...i,groups:n}))}})}function de(e){De(`Colour of ${e}`,Fe(i,e),t=>I({...i,groups:oe(e,{color:t})}))}function fe(e){let t=r(i.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,l.byPath.get(e)?.members.length??0,()=>{I({...i,groups:C(i.groups,e)},!1),O(`Deleted '${e}'`)})}function pe(t){let n=e.view();if(!n)return;p?.close();let r=u;u=null,L(),p=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{p=null,t.onNext(e)},onCancel:()=>{p=null,u=r,z()}})}async function he(){let t=R({...i,mapId:e.map().mapId});await D.setGroups(e.mapId,t.groups.length?t:null),o=t,c=Z(i),z(),O(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let G=me();function ge(){let n=w.client;if(!n?.isConnected){O(`No device connected`,{error:!0});return}if(te(e.map())){O(f,{error:!0});return}let r=R({...i,mapId:e.map().mapId});if(m&&m.mapId!==r.mapId){O(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:n.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:r,send:async()=>{Z(i)!==c&&await he();let e=await G.send(n,r,t());return m=await G.read(n).catch(()=>m),ve(),e}})}function _e(){let t=w.client;if(P.style.display=`none`,F.style.display=`none`,!t?.isConnected){m=null,ve();return}if(!G.supported(t)){F.style.display=``,F.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}P.style.display=``,G.read(t).then(e=>{m=e,ve()}).catch(()=>{m=null,ve()}),e.onLayout()}function ve(){S.innerHTML=``;let t=R({...o,mapId:e.map().mapId}),n=t.groups.length?ne(t):0,r=m!==null&&m.mapId===t.mapId&&m.groupsHash!==n;if(S.style.display=r?``:`none`,r&&m){let n=m,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(s({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=w.client;t?.isConnected&&G.pull(t).then(async t=>{m=t,I({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await he(),ve()}).catch(e=>O(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),s({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),S.append(i,o)}e.onLayout()}return z(),{el:h,activate:()=>{d=!0,L(),_e()},deactivate:()=>{d=!1,u=null,p?.close(),p=null,z()},newGroup:()=>se(),dirty:()=>Z(i)!==c,dispose:()=>{p?.close(),p=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=ie(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=w.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(t){Xe();let{name:n,map:r,topology:i}=t,a=e(`Export map`,{desktop:`details`}),o=ze(r),c=null,l=`y`,u=()=>{let e=Ue(r,{channels:c}).filter(e=>!e.mapped).length,t=c?`${c.length} channel${c.length===1?``:`s`} (${c.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=F({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=F({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{l=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let g=(e,t,r)=>{try{ge(r(),Je(n,e),t)}catch(e){O(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(s({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>Ge(r,{topology:i,channels:c,up:l,groups:t.groups??null}))}),s({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>qe(r,{name:n,topology:i,channels:c}))})),a.body.append(d,_),Ze(o).then(e=>{e&&(c=e,u())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(e,n,r={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let a=document.createElement(`div`);a.className=`screen screen--detail`;let o=document.createElement(`canvas`);o.className=`detail-canvas`,o.width=640,o.height=420;let l=document.createElement(`div`);l.className=`detail-meta metric`;let d=document.createElement(`div`);d.className=`detail-viewtoggles`;let f=document.createElement(`div`);f.className=`detail-stage`,f.append(o,d,l);let h=document.createElement(`div`);h.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Ve,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let ee=E();r.preview||y.append(ee.el),_.append(y);let C=document.createElement(`div`);C.className=`detail-toolrow detail-actionrow`,C.addEventListener(`scroll`,Ve,{passive:!0});let T=r.preview?y:document.createElement(`div`);r.preview||(T.className=`detail-tools detail-actions`,T.setAttribute(`role`,`group`),T.setAttribute(`aria-label`,`Map actions`),C.append(T));let A={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},j=null,M=null,P=document.createElement(`div`);P.className=`detail-panelregion`,P.append(A.xform.el,A.topo.el,A.groups.el,A.mesh.el),r.preview||h.append(P),h.append(_),r.preview||h.append(C);let F=document.createElement(`div`);F.className=`detail-controls`,F.append(h),a.append(f,F);let I=!1,ne=!1,R=null,z,B=null,V=null,H=null,U=!1,re=.5,ie={...$e},W=null,ge=null,ye=``,Se=null,K=null,Ce=null,q=!1,we={coincident:!1,edges:!1,chords:!1},J=null,Y=0,Te=()=>{let e=J?.stages??[];R?.setStage(Y>0?e[Y-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(k(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(k(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=A[e],i=X(t,n,t=>{let n=j===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),O(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(k(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!ge)return;let e=je(V);ge.disabled=e===`none`||e===ye},Ne=()=>{Se&&(Se.disabled=!I)};async function Pe(){if(r.preview)return Fe();let s=await D.get(n);if(ne)return;if(!s){F.hidden=!0,a.replaceChildren(u(`Map not found.`));return}B=s,i.textContent=B.name||`Map`,i.title=i.textContent,w.setSelectedMap(n);let c=B.map;R=new S(o,c),R.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,R.setTrajectory(c.trajectory??null),R.setMesh(B.mesh??null),R.start(),l.textContent=`${c.ledCount} LEDs · rms ${(B.rmsReprojPx||0).toFixed(1)} px · ${new Date(B.updatedAt).toLocaleDateString()}`+(te(c)?` · ${L}`:``),d.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{R&&(R.showTrajectory=e)})),A.mesh.content.append(xe(n,B.mesh??null,e=>R?.setMesh(e))),W=Le({mapId:n,map:()=>B.map,topology:()=>V??B?.topology??null,view:()=>R,screenEl:a,stage:f,initial:B.groups??null,onLayout:()=>ze()}),A.groups.content.append(W.el),y.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),T.append(X(`download`,`Export`,()=>{B&&Re(B,V??B.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let m=B.map.leds.length===0;T.append(ke(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),m?`This map has no solved LEDs to register a new scan to.`:null)),le()&&T.append(ke(X(`alert`,`Bundle`,()=>void ut()),B.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(T,B.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(t(n))),B.topology&&B.topology.segments.length>0&&(V=p(B.topology),R.setTopology(V)),ye=je(B.topology??null),st(),r.topologyOpen?He(`topo`):r.groupsOpen&&He(`groups`)}function Fe(){if(B=se(),B===null){F.hidden=!0,a.replaceChildren(u(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=B.map;R=new S(o,t),R.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,R.setTrajectory(t.trajectory??null),R.start();let n=ae.lastPulled()?.info;l.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),d.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e))),B.topology&&B.topology.segments.length>0&&(V=p(B.topology),R.setTopology(V));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=te(t);r.textContent=i?L:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let c=s({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{c.disabled=!0;let t=w.client;if(!t?.isConnected){O(`No device connected`,{error:!0}),c.disabled=!1;return}ae.save(t).then(t=>{O(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{c.disabled=!1,O(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(y.append(X(`download`,`Export`,()=>{B&&Re(B,V??null)})),i){F.prepend(u(r));return}Ie(y,`Calibrate`,()=>void oe(t=>e.navigate(t))),F.prepend(u(r,c))}function Ie(e,t,n){if(ne)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=w.client,n=t?.isConnected&&g(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=b(n);u===void 0&&r.remove(),l(u),m(n).then(e=>{c===o&&l(e)})}let c=w.subscribe(s);z=()=>{o++,c()},s()}function Z(e,t){R&&(R[e]=t)}let Re=async(e,t)=>{let r=(await D.get(n).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:r})};function ze(){let e=j?A[j].content.offsetHeight:0;P.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){ee.position(j?A[j].tool:null)}function Ve(){for(let[e,t]of[[_,y],[C,T]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=j?A[j]:null,n=e?A[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),j=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(A)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&M?.unobserve(t.content),n&&M?.observe(n.content),a.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?W?.activate():W?.deactivate(),ze(),Be(),e===`topo`&&V===null&&ct()}let Ue=!1;function We(){I=!0,Me(),Ne()}function Q(e){if(B===null)return;let t=G(B.map,V??void 0,e);B.map=t.map,t.topology&&(V=t.topology),R?.update(B.map),V&&R?.setTopology(V),We()}function Ge(e){if(B===null)return;let t=Ke(),n=B.map,r=V??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=G(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(B.map=n,r&&(V=r),R?.update(B.map),V&&R?.setTopology(V),We())}function Ke(){let e=B?fe(B.map):null;return e?e.centroid:[0,0,0]}function qe(){if(B===null)return;let e=he(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),O(`Centered on origin`)}function Je(){if(B===null)return;let e=pe(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),O(`Scaled to unit box`)}async function Ye(){let e=await D.get(n);e&&(B=e,V=e.topology&&e.topology.segments.length>0?e.topology:null,R?.update(B.map),R?.setTopology(V),I=!1,Me(),Ne(),O(`Reverted edits`))}async function Xe(){B===null||!I||(await D.setMap(n,B.map,V??void 0),I=!1,Ne(),ye=je(V),Me(),O(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let c=s({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,c),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));Se=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),Se),A.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!q){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(J===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=J;$.textContent=be(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ve(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=A.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=N({label:`Cleanup`,min:0,max:1,step:.02,value:re,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{re=e,ct()}});e.append(n.el),K=n.el,Ce=n.input;let r=Ae(`Fine-tune`,U),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=U?``:`none`;let a=()=>{K?.classList.toggle(`k-slider--disabled`,U),Ce&&(Ce.disabled=U)};a(),r.addEventListener(`click`,()=>{U=!U,i.style.display=U?``:`none`,r.classList.toggle(`topo-disclosure--open`,U),r.setAttribute(`aria-expanded`,String(U)),a()});let o=(e,t,n,r,a)=>{i.append(N({label:t,min:n,max:r,step:a,value:ie[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{ie[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let c=Ae(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ee(e,!1,e=>{we[t]=e,R?.setDebugOverlay(J,we)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:J?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=N({label:`Stage`,min:0,max:p.length,step:1,value:Y,format:m,onInput:e=>{Y=e,Te()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!q),h.el.classList.toggle(`topo-debug-layers--off`,!q)};g();let _=Ee(`Diagnostics`,q,e=>{q=e,g(),e?ct():(J=null,Y=0,h.input.value=`0`,h.setValueText(m(0)),R?.setStage(null),R?.setDebugOverlay(null,we),ot())});u.append(_,d,h.el,$,it,at),e.append(c,u),ot(),ge=s({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(ge),e.append(v),Me()}async function ct(e=!1){if(B===null||R===null)return;let t=B.map,n=e||U?{...ie}:et(re,ie);q&&(n.debug=!0),H?.abort();let r=new AbortController;H=r;let i=window.setTimeout(()=>{H===r&&(rt.style.display=``)},300);try{let e=await c(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,V=p(e),R.setTopology(V),J=q?e.debug??null:null,R.setDebugOverlay(J,we),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||O(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{H===r&&(H=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(V===null||V.segments.length===0){O(`No topology to save`,{error:!0});return}await D.setTopology(n,V),B&&(B.topology=V),ye=je(V),Me(),O(`Topology saved`)}async function ut(){if(!B)return;let e=await D.getObservations(n);if(!e){O(`This map kept no capture data`,{error:!0});return}let t=ue({name:B.name,map:B.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:v.version??null,gitCommit:v.gitCommit,gitDirty:v.gitDirty},solver:{version:null,wasmSha256:null},device:ce()}),r=await de.save(t);O(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=w.client;if(e===null||!e.isConnected){O(`No device connected`,{error:!0}),_e();return}if(B!==null){if(te(B.map)){O(x,{error:!0,ms:9e3});return}try{await e.submitMap(B.map),V&&V.segments.length>0&&await e.submitTopology(V);let t=(await D.get(n))?.groups??null,r=me();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:B.map.mapId},B.map.ledCount),O(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):O(`Sent to device`)}catch(e){O(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:a,title:i,details:F,onMount:()=>{M=new ResizeObserver(()=>{Ve(),j&&(ze(),Be())}),M.observe(_),M.observe(y),r.preview||(M.observe(C),M.observe(T)),Pe()},onUnmount:()=>{ne=!0,M?.disconnect(),z?.(),H?.abort(),W?.dispose(),R?.stop(),R=null}}}export{nt as MapDetailScreen};