import{$a as e,Ac as t,Ai as n,An as r,Cn as i,Dn as a,Ec as o,Ei as s,En as c,Fc as l,Fi as u,Ft as d,Gc as f,Gn as p,It as m,K as h,Li as g,Mc as _,Mn as v,Ni as y,Nn as ee,Oi as te,On as b,Pi as x,Pn as S,Rc as C,Sn as w,Tc as T,Tn as E,Vc as D,ad as O,cr as k,jn as A,ki as j,kn as M,q as N,wc as P,wn as F,wr as I,xn as ne,yn as L}from"./app-startup-uN8WQUf_.js";import{a as R,c as z,i as B,l as V,n as H,o as U,r as re,s as W,t as G}from"./ledGroups-DAPETH7V.js";import{o as ie,r as ae,s as oe}from"./deviceMapCard-B0mk18Kb.js";import{m as se,o as ce,p as le,r as ue}from"./captureBundleStore-D_VHATYi.js";import{a as de,i as fe,n as pe,o as me,s as he}from"./groupDevice-TqWF91Kq.js";import{t as ge}from"./saveFile-CHdo0iew.js";import{r as _e}from"./deviceSheet-Orq-MBFk.js";function ve(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ye(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function be(e){let t=e.coincident.length,n=ye(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ve(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function xe(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(P({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),P({label:`Save mesh`,onClick:()=>{L.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>D(String(e),{error:!0}))}}),P({label:`Remove mesh`,variant:`danger`,onClick:()=>{L.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>D(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){D(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=k(new Uint8Array(t),e.name),d(),u()}).catch(e=>D(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var Se=!1;function K(){if(Se||typeof document>`u`)return;Se=!0;let e=document.createElement(`style`);e.textContent=Ce,document.head.appendChild(e)}var Ce=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var we=Array.from({length:12},(e,t)=>G(t));function J(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(b(n,r))return`A group can't go inside itself.`;if(v(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=v(e.groups,r,n);return Y({...e,groups:i},t,n)}return w(e.groups).includes(n)?`There's already a group called '${n}'.`:Y({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Y(e,t,n){let r=V(e,Math.max(1,t)).filter(e=>(e.path===void 0||b(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Te(e){K();let t=!1,n=_(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let l=document.createElement(`label`);l.className=`gsheet-field`;let u=document.createElement(`span`);u.textContent=`Inside`;let d=document.createElement(`select`),f=document.createElement(`option`);f.value=``,f.textContent=`Top level`,d.append(f);for(let t of w(e.doc.groups)){if(e.moving!==void 0&&b(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,d.append(n)}d.value=e.initialParent??``,l.append(u,d),r.append(i,l);let p=e.initialColor??we[0],m=null;e.showColor!==!1&&(m=Ee(p,e=>p=e).el,r.append(m));let h=P({label:e.confirmLabel,variant:`primary`,block:!0}),g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(h),e.onBack&&g.append(P({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(g),n.body.append(r);let v=()=>{let e=z(o.value);return d.value?e?`${d.value}.${e}`:`${d.value}.`:e},y=()=>{let t=v(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?J(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),h.disabled=!n||r!==null};return o.addEventListener(`input`,y),d.addEventListener(`change`,y),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!h.disabled&&h.click()}),h.addEventListener(`click`,()=>{let r=v();J(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,p))}),y(),N()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function Ee(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of we){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=h({value:l(a),title:`Group colour`,display:p,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function De(e,t,n){K();let r=_(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ee(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(P({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function X(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Oe(e,t,n,r,i=X(e,t,n)){K();let a=_(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(P({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function ke(e,t,n){K();let r=_(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(P({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ae(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(f(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(N()){let n=_(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function je(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Me(e){K();let t=_(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=c(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=je(i),s=[`add`,`rem`,`chg`],l=[i.added.length,i.removed.length,i.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[u++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=P({label:`Send`,icon:`map-to-device`,block:!0}),m=P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(r,a,d,f,h),t.body.append(n)}var Ne=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Pe(e){K();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let p=document.createElement(`button`);p.type=`button`,p.className=`k-btn k-btn--quiet gsel-cancel`,p.append(f(`close`));let m=document.createElement(`span`);m.textContent=`Cancel`,p.append(m);let h=document.createElement(`div`);h.className=`gsel-title`;let g=document.createElement(`b`);g.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),h.append(g,_),d.append(p,h);let v=document.createElement(`div`);v.className=`gsel-bar`,v.setAttribute(`role`,`toolbar`),v.setAttribute(`aria-label`,`Select LEDs`);let y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(f(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},te=document.createElement(`div`);te.className=`gsel-row gsel-tools`;let b=new Map;for(let e of Ne){let t=y(e.label,e.icon,()=>I(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),b.set(e.id,t),te.append(t)}let x=document.createElement(`div`);x.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let w=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,L()}),n},T=w(`Add`,!1),E=w(`Remove`,!0);C.append(T,E);let O=y(`Invert`,`invert`,()=>{n=a(n,t),L()});O.title=`Invert (I)`;let k=y(`Clear`,`eraser`,()=>{n=new Set,L()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=e.nextLabel,j.title=`${e.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let t=[...n].sort((e,t)=>e-t);B(),e.onNext(t)}),x.append(C,O,k,j);let M=document.createElement(`div`);M.className=`gsel-opts`;let N=document.createElement(`button`);N.type=`button`,N.className=`gsel-near`,N.setAttribute(`role`,`switch`);let P=document.createElement(`span`);P.textContent=`Nearest side only`,N.append(f(`eye`),P),N.title=`Lasso and box take only the LEDs facing you`,N.addEventListener(`click`,()=>{c=!c,L()});let F=document.createElement(`span`);F.className=`gsel-hint`,F.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,M.append(N,F),v.append(te,x,M),u.append(d,v);function I(t){if(t===`segment`&&l.length===0){D(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){ke(e.map.ledCount,s,(t,r)=>{n=i(n,A(t,r,e.map.ledCount),s?`remove`:`add`),L()});return}o=t,L()}let ne=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;n=i(n,S(l,t),s?`remove`:`add`)}else n=t===`toggle`?i(n,e,`toggle`):i(n,e,s||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of b){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}T.setAttribute(`aria-checked`,String(!s)),E.setAttribute(`aria-checked`,String(s)),N.setAttribute(`aria-pressed`,String(c)),N.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,ne),e.view.selectionNearestSide=c,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let i=n.size,a=ee(n);_.textContent=`${i} LED${i===1?``:`s`}`+(a>1?` · ${a} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),j.disabled=(e.requireSome??!0)&&i===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),V();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)O.click();else{let e=Ne.find(e=>e.key===n);e&&I(e.id)}},z=!0;function B(){z&&(z=!1,document.removeEventListener(`keydown`,R),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function V(){B(),e.onCancel()}return p.addEventListener(`click`,V),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,R),L(),{close:B,ids:()=>[...n].sort((e,t)=>e-t),el:u}}function Fe(e,t,n=w(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return G(i<0?0:i)}function Ie(e,t,n,r){let i=w(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Fe(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=re(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Fe(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(R(e).groups);function Le(n){K();let i=()=>n.map().ledCount,a=n.initial?{mapId:n.map().mapId,groups:n.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:n.map().mapId,groups:[]},o=a,s=Z(a),c=W(a,i()),l=null,u=!1,d=null,f=null,p=document.createElement(`div`);p.className=`grp-panel`;let m=document.createElement(`div`);m.className=`grp-head`;let h=document.createElement(`div`),_=document.createElement(`div`);_.className=`grp-head-title`,_.textContent=`Groups`;let te=document.createElement(`div`);te.className=`grp-head-meta`,h.append(_,te);let b=t(`more`,{title:`More`,onClick:()=>Ae(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=V();if(a.groups.length===0)return;let t=w(a.groups).length;Oe(``,0,e,()=>N({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],b)});m.append(h,b);let x=document.createElement(`div`);x.className=`grp-banner`,x.style.display=`none`;let S=document.createElement(`ul`);S.className=`grp-tree`,S.setAttribute(`aria-label`,`LED groups`);let C=document.createElement(`div`);C.className=`grp-empty`;let T=document.createElement(`div`);T.className=`grp-footer`;let O=P({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),k=P({label:`Save`,icon:`save`,onClick:()=>void me()});T.append(O,k);let A=P({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});A.classList.add(`grp-send`),A.style.display=`none`;let j=document.createElement(`p`);j.className=`gsheet-note`,j.style.display=`none`,p.append(m,x,S,C,T,A,j);function N(e,t=!0){a=e,c=W(a,i()),(!t||l!==null&&!c.byPath.has(l))&&(l=null),z()}function ne(){let e=n.view();if(e){if(!u){e.setGroupColors(null);return}e.setGroupColors(Ie(a,c,n.map(),l))}}function z(){let e=w(a.groups);te.textContent=a.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${V()} of ${i()} LEDs grouped`,S.innerHTML=``;for(let t of e)S.append(re(t,e));if(S.style.display=e.length?``:`none`,C.style.display=e.length?`none`:``,!e.length){C.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,C.append(e)}k.disabled=Z(a)===s,ne(),n.onLayout()}function V(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function re(e,n){let r=document.createElement(`li`);r.className=`grp-row`+(l===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(E(e))),r.dataset.path=e;let i=a.groups.find(t=>t.path===e),o=c.byPath.get(e),s=o?o.members.length:0,u=i?U(i.ranges):[],d=o?o.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${e}`,f.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=q(Fe(a,e,n)),f.append(p),f.addEventListener(`click`,()=>ue(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(l===e));let h=document.createElement(`span`);h.className=`grp-name`+(i?``:` grp-name--implicit`),h.textContent=M(e);let g=document.createElement(`span`);g.className=`grp-count`;let _=ee(u);g.textContent=`${s} LED${s===1?``:`s`}`+(d?` · ${d} subgroup${d===1?``:`s`}`:``)+(_>1?` · ${_} runs`:``),m.append(h,g),m.addEventListener(`click`,()=>{l=l===e?null:e,z()});let v=t(`more`,{title:`Options for ${e}`,className:`grp-more`});return v.addEventListener(`click`,()=>Ae(e,ie(e),v)),r.append(f,m,v),r}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ae(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function oe(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,t){let n=w(a.groups);Te({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:i(),initialParent:t,initialColor:G(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,t)}),onConfirm:(t,n)=>{let r=B({...a,groups:[...a.groups,{path:t,ranges:H(e),color:n}]});l=t,N(r),D(`Group '${t}' created: ${e.length} LEDs`)}})}function ce(e){let t=a.groups.find(t=>t.path===e),n=t?U(t.ranges):[],r=new Set(n),i=c.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{N({...a,groups:ae(e,{ranges:H(t)})}),l=e,z()}})}function le(e,t){Te({title:t,doc:a,ledCount:i(),initialName:M(e),initialParent:r(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=v(a.groups,e,t);n!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),N({...a,groups:n}))}})}function ue(e){De(`Colour of ${e}`,Fe(a,e),t=>N({...a,groups:ae(e,{color:t})}))}function de(e){let t=w(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Oe(e,t,c.byPath.get(e)?.members.length??0,()=>{N({...a,groups:F(a.groups,e)},!1),D(`Deleted '${e}'`)})}function fe(e){let t=n.view();if(!t)return;d?.close();let r=l;l=null,ne(),d=Pe({screenEl:n.screenEl,stage:n.stage,view:t,map:n.map(),topology:n.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{d=null,e.onNext(t)},onCancel:()=>{d=null,l=r,z()}})}async function me(){let e=R({...a,mapId:n.map().mapId});await L.setGroups(n.mapId,e.groups.length?e:null),o=e,s=Z(a),z(),D(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let he=pe();function ge(){let e=I.client;if(!e?.isConnected){D(`No device connected`,{error:!0});return}if(g(n.map())){D(y,{error:!0});return}let t=R({...a,mapId:n.map().mapId});if(f&&f.mapId!==t.mapId){D(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Me({deviceName:e.welcome?.deviceName||`the device`,before:f?.groups?.groups??(f&&f.groupsHash===0?[]:null),deviceHasGroups:(f?.groupsHash??0)!==0,next:t,send:async()=>{Z(a)!==s&&await me();let n=await he.send(e,t,i());return f=await he.read(e).catch(()=>f),ve(),n}})}function _e(){let e=I.client;if(A.style.display=`none`,j.style.display=`none`,!e?.isConnected){f=null,ve();return}if(!he.supported(e)){j.style.display=``,j.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,n.onLayout();return}A.style.display=``,he.read(e).then(e=>{f=e,ve()}).catch(()=>{f=null,ve()}),n.onLayout()}function ve(){x.innerHTML=``;let t=R({...o,mapId:n.map().mapId}),r=t.groups.length?e(t):0,i=f!==null&&f.mapId===t.mapId&&f.groupsHash!==r;if(x.style.display=i?``:`none`,i&&f){let e=f,r=e.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?e.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(P({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=I.client;e?.isConnected&&he.pull(e).then(async e=>{f=e,N({mapId:n.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await me(),ve()}).catch(e=>D(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),P({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),x.append(i,o)}n.onLayout()}return z(),{el:p,activate:()=>{u=!0,ne(),_e()},deactivate:()=>{u=!1,l=null,d?.close(),d=null,z()},newGroup:()=>oe(),dirty:()=>Z(a)!==s,dispose:()=>{d?.close(),d=null}}}var Re=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function ze(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Be(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ve(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function He(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ue(e,t={}){let n=ze(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=We(t.groups??null,n),d=Be(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ve(s[p-1],s[p])),f.push({index:p,xyz:He(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function We(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=W(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ge(e,t={}){let n=[Re.join(`,`)];for(let r of Ue(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ke(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function qe(e,t={}){let n=Ue(e,{...t,up:`y`}),r=Be(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ke(o)}};return JSON.stringify(c,null,2)}function Je(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ye=!1;function Xe(){if(Ye||typeof document>`u`)return;Ye=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Ze(e){let t=I.client;if(!t?.isConnected)return null;try{return Be(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Qe(e){Xe();let{name:t,map:n,topology:r}=e,i=_(`Export map`,{desktop:`details`}),a=ze(n),s=null,c=`y`,l=()=>{let e=Ue(n,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=o({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=o({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,n,r)=>{try{ge(r(),Je(t,e),n)}catch(e){D(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(P({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>Ge(n,{topology:r,channels:s,up:c,groups:e.groups??null}))}),P({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>qe(n,{name:t,topology:r,channels:s}))})),i.body.append(u,g),Ze(a).then(e=>{e&&(s=e,l())})}var $e={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function et(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function tt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function nt(e,t,r={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let a=document.createElement(`div`);a.className=`screen screen--detail`;let o=document.createElement(`canvas`);o.className=`detail-canvas`,o.width=640,o.height=420;let c=document.createElement(`div`);c.className=`detail-meta metric`;let p=document.createElement(`div`);p.className=`detail-viewtoggles`;let h=document.createElement(`div`);h.className=`detail-stage`,h.append(o,p,c);let _=document.createElement(`div`);_.className=`detail-dock`;let v=document.createElement(`div`);v.className=`detail-toolrow`,v.addEventListener(`scroll`,Ve,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let ee=C();r.preview||y.append(ee.el),v.append(y);let b=document.createElement(`div`);b.className=`detail-toolrow detail-actionrow`,b.addEventListener(`scroll`,Ve,{passive:!0});let S=r.preview?y:document.createElement(`div`);r.preview||(S.className=`detail-tools detail-actions`,S.setAttribute(`role`,`group`),S.setAttribute(`aria-label`,`Map actions`),b.append(S));let w={xform:tt(`xform`,`detail-xform`),topo:tt(`topo`),groups:tt(`groups`,`detail-groups`),mesh:tt(`mesh`)},E=null,k=null,A=document.createElement(`div`);A.className=`detail-panelregion`,A.append(w.xform.el,w.topo.el,w.groups.el,w.mesh.el),r.preview||_.append(A),_.append(v),r.preview||_.append(b);let M=document.createElement(`div`);M.className=`detail-controls`,M.append(_),a.append(h,M);let N=!1,F=!1,R=null,z,B=null,V=null,H=null,U=!1,re=.5,W={...$e},G=null,ge=null,ye=``,Se=null,K=null,Ce=null,q=!1,we={coincident:!1,edges:!1,chords:!1},J=null,Y=0,Te=()=>{let e=J?.stages??[];R?.setStage(Y>0?e[Y-1]??null:null)},Ee=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},De=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(f(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(f(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Oe=(e,t,n)=>{let r=w[e],i=X(t,n,t=>{let n=E===e?null:e;He(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},ke=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),D(t)},{capture:!0}),e),Ae=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(f(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},je=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Me=()=>{if(!ge)return;let e=je(V);ge.disabled=e===`none`||e===ye},Ne=()=>{Se&&(Se.disabled=!N)};async function Pe(){if(r.preview)return Fe();let n=await L.get(t);if(F)return;if(!n){M.hidden=!0,a.replaceChildren(T(`Map not found.`));return}B=n,i.textContent=B.name||`Map`,i.title=i.textContent,I.setSelectedMap(t);let l=B.map;R=new ne(o,l),R.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,R.setTrajectory(l.trajectory??null),R.setMesh(B.mesh??null),R.start(),c.textContent=`${l.ledCount} LEDs · rms ${(B.rmsReprojPx||0).toFixed(1)} px · ${new Date(B.updatedAt).toLocaleDateString()}`+(g(l)?` · ${u}`:``),p.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e)),De(`camera-path`,`Camera path`,!1,e=>{R&&(R.showTrajectory=e)})),w.mesh.content.append(xe(t,B.mesh??null,e=>R?.setMesh(e))),G=Le({mapId:t,map:()=>B.map,topology:()=>V??B?.topology??null,view:()=>R,screenEl:a,stage:h,initial:B.groups??null,onLayout:()=>ze()}),w.groups.content.append(G.el),y.append(Oe(`xform`,`move`,`Transform`),Oe(`topo`,`tree`,`Topology`),Oe(`groups`,`groups`,`Groups`),Oe(`mesh`,`cube`,`Digital twin`)),S.append(X(`download`,`Export`,()=>{B&&Re(B,V??B.topology??null)}),X(`map-to-device`,`Push`,()=>void dt()));let d=B.map.leds.length===0;S.append(ke(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),d?`This map has no solved LEDs to register a new scan to.`:null)),ce()&&S.append(ke(X(`alert`,`Bundle`,()=>void ut()),B.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ie(S,B.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(s(t))),B.topology&&B.topology.segments.length>0&&(V=m(B.topology),R.setTopology(V)),ye=je(B.topology??null),st(),r.topologyOpen?He(`topo`):r.groupsOpen&&He(`groups`)}function Fe(){if(B=oe(),B===null){M.hidden=!0,a.replaceChildren(T(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=B.map;R=new ne(o,t),R.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,R.setTrajectory(t.trajectory??null),R.start();let n=ie.lastPulled()?.info;c.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),p.append(De(`grid`,`Grid`,R.showGrid,e=>Z(`showGrid`,e)),De(`triad`,`World triad`,R.showTriad,e=>Z(`showTriad`,e))),B.topology&&B.topology.segments.length>0&&(V=m(B.topology),R.setTopology(V));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=g(t);r.textContent=i?u:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let s=P({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{s.disabled=!0;let t=I.client;if(!t?.isConnected){D(`No device connected`,{error:!0}),s.disabled=!1;return}ie.save(t).then(t=>{D(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{s.disabled=!1,D(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(y.append(X(`download`,`Export`,()=>{B&&Re(B,V??null)})),i){M.prepend(T(r));return}Ie(y,`Calibrate`,()=>void ae(t=>e.navigate(t))),M.prepend(T(r,s))}function Ie(e,t,r){if(F)return;let i=X(`camera`,t,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,o,s=0;function c(){let t=I.client,r=t?.isConnected&&j(t.welcome)?t:null,c=r?.welcome?.sessionId;if(r===a&&c===o)return;a=r,o=c;let l=++s,u=t=>{t!==void 0&&(i.disabled=t!==`ready`,t===`none`?i.remove():i.parentNode||e.append(i))};if(i.disabled=!0,!r){i.remove();return}let d=n(r);d===void 0&&i.remove(),u(d),te(r).then(e=>{l===s&&u(e)})}let l=I.subscribe(c);z=()=>{s++,l()},c()}function Z(e,t){R&&(R[e]=t)}let Re=async(e,n)=>{let r=(await L.get(t).catch(()=>void 0))?.groups??e.groups??null;Qe({name:e.name,map:e.map,topology:n,groups:r})};function ze(){let e=E?w[E].content.offsetHeight:0;A.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Be(){ee.position(E?w[E].tool:null)}function Ve(){for(let[e,t]of[[v,y],[b,S]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function He(e){let t=E?w[E]:null,n=e?w[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),E=e,e===`xform`&&!Ue&&(Ze(),Ue=!0);for(let e of Object.values(w)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),a.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),ze(),Be(),e===`topo`&&V===null&&ct()}let Ue=!1;function We(){N=!0,Me(),Ne()}function Q(e){if(B===null)return;let t=he(B.map,V??void 0,e);B.map=t.map,t.topology&&(V=t.topology),R?.update(B.map),V&&R?.setTopology(V),We()}function Ge(e){if(B===null)return;let t=Ke(),n=B.map,r=V??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=he(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(B.map=n,r&&(V=r),R?.update(B.map),V&&R?.setTopology(V),We())}function Ke(){let e=B?de(B.map):null;return e?e.centroid:[0,0,0]}function qe(){if(B===null)return;let e=me(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),D(`Centered on origin`)}function Je(){if(B===null)return;let e=fe(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),R?.update(B.map),V&&R?.setTopology(V),We(),D(`Scaled to unit box`)}async function Ye(){let e=await L.get(t);e&&(B=e,V=e.topology&&e.topology.segments.length>0?e.topology:null,R?.update(B.map),R?.setTopology(V),N=!1,Me(),Ne(),D(`Reverted edits`))}async function Xe(){B===null||!N||(await L.setMap(t,B.map,V??void 0),N=!1,Ne(),ye=je(V),Me(),D(`Transform saved`))}function Ze(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=P({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Q({translate:e})),n=e(`Rotate`,0,e=>Ge(e)),r=e(`Scale`,1,e=>Q({scale:e,pivot:Ke()}));Se=X(`save`,`Save`,()=>void Xe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,qe),X(`autoscale`,`Autoscale`,Je),X(`reset`,`Reset`,()=>void Ye()),Se),w.xform.content.append(t,n,r,i),Ne()}let nt=document.createElement(`div`);nt.className=`topo-summary metric`;let rt=document.createElement(`div`);rt.className=`topo-progress`,rt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!q){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(J===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=J;$.textContent=be(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ve(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=w.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,nt);let n=l({label:`Cleanup`,min:0,max:1,step:.02,value:re,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{re=e,ct()}});e.append(n.el),K=n.el,Ce=n.input;let r=Ae(`Fine-tune`,U),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=U?``:`none`;let a=()=>{K?.classList.toggle(`k-slider--disabled`,U),Ce&&(Ce.disabled=U)};a(),r.addEventListener(`click`,()=>{U=!U,i.style.display=U?``:`none`,r.classList.toggle(`topo-disclosure--open`,U),r.setAttribute(`aria-expanded`,String(U)),a()});let o=(e,t,n,r,a)=>{i.append(l({label:t,min:n,max:r,step:a,value:W[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{W[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,rt);let s=Ae(`Debug`,!1),c=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,u.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ee(e,!1,e=>{we[t]=e,R?.setDebugOverlay(J,we)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:J?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=l({label:`Stage`,min:0,max:p.length,step:1,value:Y,format:m,onInput:e=>{Y=e,Te()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!q),h.el.classList.toggle(`topo-debug-layers--off`,!q)};g();let _=Ee(`Diagnostics`,q,e=>{q=e,g(),e?ct():(J=null,Y=0,h.input.value=`0`,h.setValueText(m(0)),R?.setStage(null),R?.setDebugOverlay(null,we),ot())});u.append(_,d,h.el,$,it,at),e.append(s,u),ot(),ge=P({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(ge),e.append(v),Me()}async function ct(e=!1){if(B===null||R===null)return;let t=B.map,n=e||U?{...W}:et(re,W);q&&(n.debug=!0),H?.abort();let r=new AbortController;H=r;let i=window.setTimeout(()=>{H===r&&(rt.style.display=``)},300);try{let e=await d(t,n,{signal:r.signal,onProgress:e=>rt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,V=m(e),R.setTopology(V),J=q?e.debug??null:null,R.setDebugOverlay(J,we),Te(),ot(),Me();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);nt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||D(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{H===r&&(H=null,clearTimeout(i),rt.style.display=`none`)}}async function lt(){if(V===null||V.segments.length===0){D(`No topology to save`,{error:!0});return}await L.setTopology(t,V),B&&(B.topology=V),ye=je(V),Me(),D(`Topology saved`)}async function ut(){if(!B)return;let e=await L.getObservations(t);if(!e){D(`This map kept no capture data`,{error:!0});return}let n=le({name:B.name,map:B.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:O.version??null,gitCommit:O.gitCommit,gitDirty:O.gitDirty},solver:{version:null,wasmSha256:null},device:se()}),r=await ue.save(n);D(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=I.client;if(e===null||!e.isConnected){D(`No device connected`,{error:!0}),_e();return}if(B!==null){if(g(B.map)){D(x,{error:!0,ms:9e3});return}try{await e.submitMap(B.map),V&&V.segments.length>0&&await e.submitTopology(V);let n=(await L.get(t))?.groups??null,r=pe();n&&n.groups.length>0&&r.supported(e)?(await r.send(e,{...n,mapId:B.map.mapId},B.map.ledCount),D(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):D(`Sent to device`)}catch(e){D(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:a,title:i,details:M,onMount:()=>{k=new ResizeObserver(()=>{Ve(),E&&(ze(),Be())}),k.observe(v),k.observe(y),r.preview||(k.observe(b),k.observe(S)),Pe()},onUnmount:()=>{F=!0,k?.disconnect(),z?.(),H?.abort(),G?.dispose(),R?.stop(),R=null}}}export{nt as MapDetailScreen};