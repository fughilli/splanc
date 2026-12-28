import{Ac as e,Ai as t,An as n,Cn as r,Dc as i,Dn as a,Ei as o,En as s,Ft as c,Gn as l,It as u,K as d,Lc as f,Mn as p,Nc as m,Ni as h,Nn as g,On as _,Pn as v,Sc as y,Si as b,Sn as x,Ti as ee,Tn as te,Zu as S,_c as C,cr as w,gc as T,ji as ne,jn as E,ki as D,kn as O,q as k,qa as A,vc as j,wc as M,wi as N,wn as P,wr as F,xn as re,yn as I}from"./app-startup-BiqD9IN8.js";import{a as L,c as R,i as z,l as B,n as V,o as H,r as ie,s as ae,t as U}from"./ledGroups-DAPETH7V.js";import{o as oe,r as se,s as ce}from"./deviceMapCard-DdqC3aKZ.js";import{m as le,o as ue,p as de,r as fe}from"./captureBundleStore-Cvy1nGiM.js";import{a as pe,i as me,n as he,o as ge,s as W}from"./groupDevice-8MF5zlkT.js";import{t as G}from"./saveFile-CHdo0iew.js";import{r as _e}from"./deviceSheet-toGEIrF3.js";function K(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${K(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(T({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),T({label:`Save mesh`,onClick:()=>{I.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>m(String(e),{error:!0}))}}),T({label:`Remove mesh`,variant:`danger`,onClick:()=>{I.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>m(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){m(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=w(new Uint8Array(t),e.name),d(),u()}).catch(e=>m(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var xe=!1;function q(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ce=Array.from({length:12},(e,t)=>U(t));function Y(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(_(n,r))return`A group can't go inside itself.`;if(p(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=p(e.groups,r,n);return we({...e,groups:i},t,n)}return x(e.groups).includes(n)?`There's already a group called '${n}'.`:we({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function we(e,t,n){let r=B(e,Math.max(1,t)).filter(e=>(e.path===void 0||_(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(e){q();let t=!1,n=M(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let l=document.createElement(`label`);l.className=`gsheet-field`;let u=document.createElement(`span`);u.textContent=`Inside`;let d=document.createElement(`select`),f=document.createElement(`option`);f.value=``,f.textContent=`Top level`,d.append(f);for(let t of x(e.doc.groups)){if(e.moving!==void 0&&_(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,d.append(n)}d.value=e.initialParent??``,l.append(u,d),r.append(i,l);let p=e.initialColor??Ce[0],m=null;e.showColor!==!1&&(m=Ee(p,e=>p=e).el,r.append(m));let h=T({label:e.confirmLabel,variant:`primary`,block:!0}),g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(h),e.onBack&&g.append(T({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(g),n.body.append(r);let v=()=>{let e=R(o.value);return d.value?e?`${d.value}.${e}`:`${d.value}.`:e},y=()=>{let t=v(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?Y(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),h.disabled=!n||r!==null};return o.addEventListener(`input`,y),d.addEventListener(`change`,y),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!h.disabled&&h.click()}),h.addEventListener(`click`,()=>{let r=v();Y(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,p))}),y(),k()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ce){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],f=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),p=d({value:u(a),title:`Group colour`,display:l,onInput:e=>{a=f(e),s(),t(a)}}),m=document.createElement(`span`);return m.textContent=`Custom…`,c.append(p.el,m),s(),n.append(r,i,c),{el:n}}function De(e,t,n){q();let r=M(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ee(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(T({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(e,t,n,r,i=X(e,t,n)){q();let a=M(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(T({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),T({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function ke(e,t,n){q();let r=M(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(T({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ae(e,t,n){q();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(f(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(k()){let n=M(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(e){q();let t=M(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=s(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=je(i),c=[`add`,`rem`,`chg`],l=[i.added.length,i.removed.length,i.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=o[u++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=T({label:`Send`,icon:`map-to-device`,block:!0}),m=T({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(r,a,d,f,h),t.body.append(n)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){q();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),i=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let p=document.createElement(`button`);p.type=`button`,p.className=`k-btn k-btn--quiet gsel-cancel`,p.append(f(`close`));let h=document.createElement(`span`);h.textContent=`Cancel`,p.append(h);let _=document.createElement(`div`);_.className=`gsel-title`;let y=document.createElement(`b`);y.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let b=document.createElement(`span`);b.className=`gsel-count`,b.setAttribute(`aria-live`,`polite`),_.append(y,b),d.append(p,_);let x=document.createElement(`div`);x.className=`gsel-bar`,x.setAttribute(`role`,`toolbar`),x.setAttribute(`aria-label`,`Select LEDs`);let ee=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(f(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},te=document.createElement(`div`);te.className=`gsel-row gsel-tools`;let S=new Map;for(let e of Ne){let t=ee(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),S.set(e.id,t),te.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,I()}),n},ne=T(`Add`,!1),D=T(`Remove`,!0);w.append(ne,D);let O=ee(`Invert`,`invert`,()=>{n=a(n,t),I()});O.title=`Invert (I)`;let k=ee(`Clear`,`eraser`,()=>{n=new Set,I()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...n].sort((e,t)=>e-t);z(),e.onNext(t)}),C.append(w,O,k,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(f(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,I()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),x.append(te,C,j),u.append(d,x);function F(t){if(t===`segment`&&l.length===0){m(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,s,(t,i)=>{n=r(n,E(t,i,e.map.ledCount),s?`remove`:`add`),I()});return}o=t,I()}let re=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;n=r(n,v(l,t),s?`remove`:`add`)}else n=t===`toggle`?r(n,e,`toggle`):r(n,e,s||t===`remove`?`remove`:`add`);I()};function I(){for(let[e,t]of S){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}ne.setAttribute(`aria-checked`,String(!s)),D.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,re),e.view.selectionNearestSide=c,e.view.setSelectedLeds(n),e.view.setLockedLeds(i.size?i:null);let r=n.size,a=g(n);b.textContent=`${r} LED${r===1?``:`s`}`+(a>1?` · ${a} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&r===0}let L=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),B();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)O.click();else{let e=Ne.find(e=>e.key===n);e&&F(e.id)}},R=!0;function z(){R&&(R=!1,document.removeEventListener(`keydown`,L),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function B(){z(),e.onCancel()}return p.addEventListener(`click`,B),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,L),I(),{close:z,ids:()=>[...n].sort((e,t)=>e-t),el:u}}function Fe(e,t,n=x(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return U(i<0?0:i)}function Ie(e,t,n,r){let i=x(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=ie(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(L(e).groups);function Le(e){q();let t=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=r,a=Z(r),o=ae(r,t()),s=null,c=!1,l=null,u=null,d=document.createElement(`div`);d.className=`grp-panel`;let f=document.createElement(`div`);f.className=`grp-head`;let _=document.createElement(`div`),v=document.createElement(`div`);v.className=`grp-head-title`,v.textContent=`Groups`;let b=document.createElement(`div`);b.className=`grp-head-meta`,_.append(v,b);let ee=y(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=B();if(r.groups.length===0)return;let t=x(r.groups).length;Oe(``,0,e,()=>N({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],ee)});f.append(_,ee);let S=document.createElement(`div`);S.className=`grp-banner`,S.style.display=`none`;let C=document.createElement(`ul`);C.className=`grp-tree`,C.setAttribute(`aria-label`,`LED groups`);let w=document.createElement(`div`);w.className=`grp-empty`;let ne=document.createElement(`div`);ne.className=`grp-footer`;let E=T({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ce()}),k=T({label:`Save`,icon:`save`,onClick:()=>void ge()});ne.append(E,k);let j=T({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>G()});j.classList.add(`grp-send`),j.style.display=`none`;let M=document.createElement(`p`);M.className=`gsheet-note`,M.style.display=`none`,d.append(f,S,C,w,ne,j,M);function N(e,n=!0){r=e,o=ae(r,t()),(!n||s!==null&&!o.byPath.has(s))&&(s=null),R()}function re(){let t=e.view();if(t){if(!c){t.setGroupColors(null);return}t.setGroupColors(Ie(r,o,e.map(),s))}}function R(){let n=x(r.groups);b.textContent=r.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${B()} of ${t()} LEDs grouped`,C.innerHTML=``;for(let e of n)C.append(ie(e,n));if(C.style.display=n.length?``:`none`,w.style.display=n.length?`none`:``,!n.length){w.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,w.append(e)}k.disabled=Z(r)===a,re(),e.onLayout()}function B(){let e=new Set;for(let t of o.byPath.values())for(let n of t.members)e.add(n);return e.size}function ie(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(s===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(te(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=o.byPath.get(e),c=a?a.members.length:0,l=i?H(i.ranges):[],u=a?a.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let f=document.createElement(`span`);f.className=`grp-swatch-dot`,f.style.background=J(Fe(r,e,t)),d.append(f),d.addEventListener(`click`,()=>fe(e));let p=document.createElement(`button`);p.type=`button`,p.className=`grp-main`,p.setAttribute(`aria-pressed`,String(s===e));let m=document.createElement(`span`);m.className=`grp-name`+(i?``:` grp-name--implicit`),m.textContent=O(e);let h=document.createElement(`span`);h.className=`grp-count`;let _=g(l);h.textContent=`${c} LED${c===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(_>1?` · ${_} runs`:``),p.append(m,h),p.addEventListener(`click`,()=>{s=s===e?null:e,R()});let v=y(`more`,{title:`Options for ${e}`,className:`grp-more`});return v.addEventListener(`click`,()=>Ae(e,oe(e),v)),n.append(d,p,v),n}function oe(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ue(e)},{label:`Rename`,icon:`tag`,onClick:()=>de(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ce(e)},{label:`Move under…`,icon:`folder`,onClick:()=>de(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>fe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>pe(e)}]}function se(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function ce(e=``){me({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>le(t,e)})}function le(e,n){let i=x(r.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:t(),initialParent:n,initialColor:U(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>me({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>le(e,n)}),onConfirm:(t,n)=>{let i=z({...r,groups:[...r.groups,{path:t,ranges:V(e),color:n}]});s=t,N(i),m(`Group '${t}' created: ${e.length} LEDs`)}})}function ue(e){let t=r.groups.find(t=>t.path===e),n=t?H(t.ranges):[],i=new Set(n),a=o.byPath.get(e)?.members??new Uint32Array;me({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{N({...r,groups:se(e,{ranges:V(t)})}),s=e,R()}})}function de(e,i){Te({title:i,doc:r,ledCount:t(),initialName:O(e),initialParent:n(e),moving:e,showColor:!1,confirmLabel:i===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=p(r.groups,e,t);n!==null&&(s!==null&&(s===e||s.startsWith(e+`.`))&&(s=t+s.slice(e.length)),N({...r,groups:n}))}})}function fe(e){De(`Colour of ${e}`,Fe(r,e),t=>N({...r,groups:se(e,{color:t})}))}function pe(e){let t=x(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,o.byPath.get(e)?.members.length??0,()=>{N({...r,groups:P(r.groups,e)},!1),m(`Deleted '${e}'`)})}function me(t){let n=e.view();if(!n)return;l?.close();let r=s;s=null,re(),l=Pe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{l=null,t.onNext(e)},onCancel:()=>{l=null,s=r,R()}})}async function ge(){let t=L({...r,mapId:e.map().mapId});await I.setGroups(e.mapId,t.groups.length?t:null),i=t,a=Z(r),R(),m(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let W=he();function G(){let n=F.client;if(!n?.isConnected){m(`No device connected`,{error:!0});return}if(h(e.map())){m(D,{error:!0});return}let i=L({...r,mapId:e.map().mapId});if(u&&u.mapId!==i.mapId){m(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:n.welcome?.deviceName||`the device`,before:u?.groups?.groups??(u&&u.groupsHash===0?[]:null),deviceHasGroups:(u?.groupsHash??0)!==0,next:i,send:async()=>{Z(r)!==a&&await ge();let e=await W.send(n,i,t());return u=await W.read(n).catch(()=>u),K(),e}})}function _e(){let t=F.client;if(j.style.display=`none`,M.style.display=`none`,!t?.isConnected){u=null,K();return}if(!W.supported(t)){M.style.display=``,M.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}j.style.display=``,W.read(t).then(e=>{u=e,K()}).catch(()=>{u=null,K()}),e.onLayout()}function K(){S.innerHTML=``;let t=L({...i,mapId:e.map().mapId}),n=t.groups.length?A(t):0,r=u!==null&&u.mapId===t.mapId&&u.groupsHash!==n;if(S.style.display=r?``:`none`,r&&u){let n=u,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(T({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=F.client;t?.isConnected&&W.pull(t).then(async t=>{u=t,N({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await ge(),K()}).catch(e=>m(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),T({label:`Send mine`,icon:`map-to-device`,onClick:()=>G()})),S.append(i,o)}e.onLayout()}return R(),{el:d,activate:()=>{c=!0,re(),_e()},deactivate:()=>{c=!1,s=null,l?.close(),l=null,R()},newGroup:()=>ce(),dirty:()=>Z(r)!==a,dispose:()=>{l?.close(),l=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=ae(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=F.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:r}=e,i=M(`Export map`,{desktop:`details`}),a=ze(n),o=null,s=`y`,c=()=>{let e=Ue(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=j({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=j({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let h=(e,n,r)=>{try{G(r(),Je(t,e),n)}catch(e){m(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(T({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>Ge(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),T({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>qe(n,{name:t,topology:r,channels:o}))})),i.body.append(l,g),Ze(a).then(e=>{e&&(o=e,c())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(n,r,a={}){let s=document.createElement(`span`);s.className=`detail-title`,s.textContent=a.preview?`Device map`:a.topologyOpen?`Topology`:a.groupsOpen?`Groups`:`Map`;let l=document.createElement(`div`);l.className=`screen screen--detail`;let d=document.createElement(`canvas`);d.className=`detail-canvas`,d.width=640,d.height=420;let p=document.createElement(`div`);p.className=`detail-meta metric`;let g=document.createElement(`div`);g.className=`detail-viewtoggles`;let _=document.createElement(`div`);_.className=`detail-stage`,_.append(d,g,p);let v=document.createElement(`div`);v.className=`detail-dock`;let y=document.createElement(`div`);y.className=`detail-toolrow`,y.addEventListener(`scroll`,Ve,{passive:!0});let x=document.createElement(`div`);x.className=`detail-tools`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,a.preview?`Map actions`:`Map editor tools`);let te=e();a.preview||x.append(te.el),y.append(x);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,Ve,{passive:!0});let E=a.preview?x:document.createElement(`div`);a.preview||(E.className=`detail-tools detail-actions`,E.setAttribute(`role`,`group`),E.setAttribute(`aria-label`,`Map actions`),w.append(E));let D={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},O=null,k=null,A=document.createElement(`div`);A.className=`detail-panelregion`,A.append(D.xform.el,D.topo.el,D.groups.el,D.mesh.el),a.preview||v.append(A),v.append(y),a.preview||v.append(w);let j=document.createElement(`div`);j.className=`detail-controls`,j.append(v),l.append(_,j);let M=!1,P=!1,L=null,R,z=null,B=null,V=null,H=!1,ie=.5,ae={...$e},U=null,G=null,ve=``,xe=null,q=null,Se=null,J=!1,Ce={coincident:!1,edges:!1,chords:!1},Y=null,we=0,Te=()=>{let e=Y?.stages??[];L?.setStage(we>0?e[we-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(f(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(f(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=D[e],i=X(t,n,t=>{let n=O===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),m(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(f(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!G)return;let e=je(B);G.disabled=e===`none`||e===ve},Ne=()=>{xe&&(xe.disabled=!M)};async function Pe(){if(a.preview)return Fe();let e=await I.get(r);if(P)return;if(!e){j.hidden=!0,l.replaceChildren(C(`Map not found.`));return}z=e,s.textContent=z.name||`Map`,s.title=s.textContent,F.setSelectedMap(r);let t=z.map;L=new re(d,t),L.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,L.setTrajectory(t.trajectory??null),L.setMesh(z.mesh??null),L.start(),p.textContent=`${t.ledCount} LEDs · rms ${(z.rmsReprojPx||0).toFixed(1)} px · ${new Date(z.updatedAt).toLocaleDateString()}`+(h(t)?` · ${ne}`:``),g.append(De(`grid`,`Grid`,L.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,L.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{L&&(L.showTrajectory=e)})),D.mesh.content.append(be(r,z.mesh??null,e=>L?.setMesh(e))),U=Le({mapId:r,map:()=>z.map,topology:()=>B??z?.topology??null,view:()=>L,screenEl:l,stage:_,initial:z.groups??null,onLayout:()=>ze()}),D.groups.content.append(U.el),x.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),E.append(X(`download`,`Export`,()=>{z&&Re(z,B??z.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let i=z.map.leds.length===0;E.append(ke(X(`camera`,`Add scan`,()=>n.navigate(`/capture?supplement=${encodeURIComponent(r)}`)),i?`This map has no solved LEDs to register a new scan to.`:null)),ue()&&E.append(ke(X(`alert`,`Bundle`,()=>void ut()),z.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(E,z.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>n.navigate(b(r))),z.topology&&z.topology.segments.length>0&&(B=u(z.topology),L.setTopology(B)),ve=je(z.topology??null),st(),a.topologyOpen?He(`topo`):a.groupsOpen&&He(`groups`)}function Fe(){if(z=ce(),z===null){j.hidden=!0,l.replaceChildren(C(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=z.map;L=new re(d,e),L.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,L.setTrajectory(e.trajectory??null),L.start();let t=oe.lastPulled()?.info;p.textContent=`${e.ledCount} LEDs`+(t?.mapped===void 0?``:` · ${t.mapped} mapped · ${t.interpolated??0} interpolated`),g.append(De(`grid`,`Grid`,L.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,L.showTriad,e=>Z(`showTriad`,e))),z.topology&&z.topology.segments.length>0&&(B=u(z.topology),L.setTopology(B));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=h(e);r.textContent=i?ne:`Preview of the map on ${t?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=T({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let e=F.client;if(!e?.isConnected){m(`No device connected`,{error:!0}),a.disabled=!1;return}oe.save(e).then(e=>{m(`Map saved to library`),n.navigate(`/map/${e}`)}).catch(e=>{a.disabled=!1,m(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(x.append(X(`download`,`Export`,()=>{z&&Re(z,B??null)})),i){j.prepend(C(r));return}Ie(x,`Calibrate`,()=>void se(e=>n.navigate(e))),j.prepend(C(r,a))}function Ie(e,t,n){if(P)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,s=0;function c(){let t=F.client,n=t?.isConnected&&ee(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===a)return;i=n,a=c;let l=++s,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=o(n);d===void 0&&r.remove(),u(d),N(n).then(e=>{l===s&&u(e)})}let l=F.subscribe(c);R=()=>{s++,l()},c()}function Z(e,t){L&&(L[e]=t)}let Re=async(e,t)=>{let n=(await I.get(r).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:t,groups:n})};function ze(){let e=O?D[O].content.offsetHeight:0;A.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){te.position(O?D[O].tool:null)}function Ve(){for(let[e,t]of[[y,x],[w,E]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=O?D[O]:null,n=e?D[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(D)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),l.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?U?.activate():U?.deactivate(),ze(),Be(),e===`topo`&&B===null&&ct()}let Ue=!1;function We(){M=!0,Me(),Ne()}function Q(e){if(z===null)return;let t=W(z.map,B??void 0,e);z.map=t.map,t.topology&&(B=t.topology),L?.update(z.map),B&&L?.setTopology(B),We()}function Ge(e){if(z===null)return;let t=Ke(),n=z.map,r=B??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=W(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(z.map=n,r&&(B=r),L?.update(z.map),B&&L?.setTopology(B),We())}function Ke(){let e=z?pe(z.map):null;return e?e.centroid:[0,0,0]}function qe(){if(z===null)return;let e=ge(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),L?.update(z.map),B&&L?.setTopology(B),We(),m(`Centered on origin`)}function Je(){if(z===null)return;let e=me(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),L?.update(z.map),B&&L?.setTopology(B),We(),m(`Scaled to unit box`)}async function Ye(){let e=await I.get(r);e&&(z=e,B=e.topology&&e.topology.segments.length>0?e.topology:null,L?.update(z.map),L?.setTopology(B),M=!1,Me(),Ne(),m(`Reverted edits`))}async function Xe(){z===null||!M||(await I.setMap(r,z.map,B??void 0),M=!1,Ne(),ve=je(B),Me(),m(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=T({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));xe=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),xe),D.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=Y;$.textContent=ye(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${K(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=D.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=i({label:`Cleanup`,min:0,max:1,step:.02,value:ie,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ie=e,ct()}});e.append(n.el),q=n.el,Se=n.input;let r=Ae(`Fine-tune`,H),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=H?``:`none`;let o=()=>{q?.classList.toggle(`k-slider--disabled`,H),Se&&(Se.disabled=H)};o(),r.addEventListener(`click`,()=>{H=!H,a.style.display=H?``:`none`,r.classList.toggle(`topo-disclosure--open`,H),r.setAttribute(`aria-expanded`,String(H)),o()});let s=(e,t,n,r,o)=>{a.append(i({label:t,min:n,max:r,step:o,value:ae[e],format:e=>o>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{ae[e]=t,ct(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(r,a,rt);let c=Ae(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ee(e,!1,e=>{Ce[t]=e,L?.setDebugOverlay(Y,Ce)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=i({label:`Stage`,min:0,max:p.length,step:1,value:we,format:m,onInput:e=>{we=e,Te()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Ee(`Diagnostics`,J,e=>{J=e,g(),e?ct():(Y=null,we=0,h.input.value=`0`,h.setValueText(m(0)),L?.setStage(null),L?.setDebugOverlay(null,Ce),ot())});u.append(_,d,h.el,$,it,at),e.append(c,u),ot(),G=T({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(G),e.append(v),Me()}async function ct(e=!1){if(z===null||L===null)return;let t=z.map,n=e||H?{...ae}:et(ie,ae);J&&(n.debug=!0),V?.abort();let r=new AbortController;V=r;let i=window.setTimeout(()=>{V===r&&(rt.style.display=``)},300);try{let e=await c(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,B=u(e),L.setTopology(B),Y=J?e.debug??null:null,L.setDebugOverlay(Y,Ce),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||m(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V===r&&(V=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(B===null||B.segments.length===0){m(`No topology to save`,{error:!0});return}await I.setTopology(r,B),z&&(z.topology=B),ve=je(B),Me(),m(`Topology saved`)}async function ut(){if(!z)return;let e=await I.getObservations(r);if(!e){m(`This map kept no capture data`,{error:!0});return}let t=de({name:z.name,map:z.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:S.version??null,gitCommit:S.gitCommit,gitDirty:S.gitDirty},solver:{version:null,wasmSha256:null},device:le()}),n=await fe.save(t);m(n?`Capture bundle saved (${n.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,n?{}:{error:!0})}async function dt(){let e=F.client;if(e===null||!e.isConnected){m(`No device connected`,{error:!0}),_e();return}if(z!==null){if(h(z.map)){m(t,{error:!0,ms:9e3});return}try{await e.submitMap(z.map),B&&B.segments.length>0&&await e.submitTopology(B);let t=(await I.get(r))?.groups??null,n=he();t&&t.groups.length>0&&n.supported(e)?(await n.send(e,{...t,mapId:z.map.mapId},z.map.ledCount),m(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):m(`Sent to device`)}catch(e){m(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:l,title:s,details:j,onMount:()=>{k=new ResizeObserver(()=>{Ve(),O&&(ze(),Be())}),k.observe(y),k.observe(x),a.preview||(k.observe(w),k.observe(E)),Pe()},onUnmount:()=>{P=!0,k?.disconnect(),R?.(),V?.abort(),U?.dispose(),L?.stop(),L=null}}}export{nt as MapDetailScreen};