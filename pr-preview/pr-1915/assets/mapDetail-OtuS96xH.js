import{An as e,Cn as t,Dn as n,Du as r,En as i,Fn as a,It as o,J as s,Js as c,Kn as l,Ks as u,Lt as d,Mn as f,Nn as p,On as m,Pn as h,Qs as g,Sn as _,Tn as v,W as y,bn as b,di as x,dr as S,ec as C,hi as w,jn as T,kn as E,lc as D,lr as O,mi as k,oc as A,pc as j,pi as M,q as N,qs as P,rc as F,wn as I}from"./app-startup-Dtp5wkGh.js";import{a as L,c as R,i as ee,l as z,n as B,o as V,r as H,s as U,t as W}from"./ledGroups-DAPETH7V.js";import{o as te,r as ne,s as re}from"./deviceMapCard-20zq5Qy7.js";import{m as ie,o as ae,p as oe,r as se}from"./captureBundleStore-KSLUgBMp.js";import{a as ce,i as le,n as ue,o as de,s as fe}from"./groupDevice-Cr59x4fS.js";import{t as G}from"./saveFile-CHdo0iew.js";import{r as pe}from"./deviceSheet-oyHZ8_qR.js";function me(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function he(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ge(e){let t=e.coincident.length,n=he(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${me(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function _e(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let d=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function f(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(u({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),u({label:`Save mesh`,onClick:()=>{b.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>D(String(e),{error:!0}))}}),u({label:`Remove mesh`,variant:`danger`,onClick:()=>{b.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>D(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){D(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=O(new Uint8Array(t),e.name),f(),d()}).catch(e=>D(String(e),{error:!0})).finally(()=>{s.value=``})}}),f(),i}var ve=!1;function K(){if(ve||typeof document>`u`)return;ve=!0;let e=document.createElement(`style`);e.textContent=ye,document.head.appendChild(e)}var ye=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var J=Array.from({length:12},(e,t)=>W(t));function be(e,n,r,i){if(r===``||r.endsWith(`.`))return`Type a name.`;if(i!==void 0){if(r===i)return null;if(E(r,i))return`A group can't go inside itself.`;if(p(e.groups,i,r)===null)return`There's already a group called '${r}'.`;let t=p(e.groups,i,r);return Y({...e,groups:t},n,r)}return t(e.groups).includes(r)?`There's already a group called '${r}'.`:Y({...e,groups:[...e.groups,{path:r,ranges:[0,1]}]},n,r)}function Y(e,t,n){let r=z(e,Math.max(1,t)).filter(e=>(e.path===void 0||E(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function xe(e){K();let n=!1,r=C(e.title,{onClose:()=>{n||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let c=document.createElement(`input`);c.type=`text`,c.autocomplete=`off`,c.spellcheck=!1,c.placeholder=`e.g. Tip 3`,c.value=e.initialName??``;let l=document.createElement(`div`);l.className=`gsheet-slug`;let d=document.createElement(`div`);d.className=`gsheet-err`,d.setAttribute(`role`,`alert`),a.append(o,c,l,d);let f=document.createElement(`label`);f.className=`gsheet-field`;let p=document.createElement(`span`);p.textContent=`Inside`;let m=document.createElement(`select`),h=document.createElement(`option`);h.value=``,h.textContent=`Top level`,m.append(h);for(let n of t(e.doc.groups)){if(e.moving!==void 0&&E(n,e.moving)||n.split(`.`).length>=4)continue;let t=document.createElement(`option`);t.value=n,t.textContent=n,m.append(t)}m.value=e.initialParent??``,f.append(p,m),i.append(a,f);let g=e.initialColor??J[0],_=null;e.showColor!==!1&&(_=Se(g,e=>g=e).el,i.append(_));let v=u({label:e.confirmLabel,variant:`primary`,block:!0}),y=document.createElement(`div`);y.className=`gsheet-btns`,y.append(v),e.onBack&&y.append(u({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,r.close(),e.onBack?.()}})),i.append(y),r.body.append(i);let b=()=>{let e=R(c.value);return m.value?e?`${m.value}.${e}`:`${m.value}.`:e},x=()=>{let t=b(),n=c.value.trim()!==``;l.textContent=n?`Saved as ${t}`:``;let r=n?be(e.doc,e.ledCount,t,e.moving):null;d.textContent=r??``,c.setAttribute(`aria-invalid`,String(r!==null)),v.disabled=!n||r!==null};return c.addEventListener(`input`,x),m.addEventListener(`change`,x),c.addEventListener(`keydown`,e=>{e.key===`Enter`&&!v.disabled&&v.click()}),v.addEventListener(`click`,()=>{let t=b();be(e.doc,e.ledCount,t,e.moving)===null&&(n=!0,r.close(),e.onConfirm(t,g))}),x(),s()||requestAnimationFrame(()=>c.focus()),{close:r.close}}function Se(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of J){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=N({value:u(a),title:`Group colour`,display:l,onInput:e=>{a=d(e),s(),t(a)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,c.append(f.el,p),s(),n.append(r,i,c),{el:n}}function Ce(e,t,n){K();let r=C(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Se(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(u({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function we(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(e,t,n,r,i=we(e,t,n)){K();let a=C(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(u({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),u({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Te(e,t,n){K();let r=C(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(u({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,d),r.body.append(i)}function Ee(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(j(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(s()){let n=C(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let c=n.getBoundingClientRect(),l=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,i.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function De(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Oe(e){K();let t=C(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=n(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=De(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],d=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[d++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=u({label:`Send`,icon:`map-to-device`,block:!0}),h=u({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),r.append(i,o,f,p,g),t.body.append(r)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function ke(e){K();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),i=`lasso`,o=!1,s=!0,c=e.topology?.associations??[],l=document.createElement(`div`);l.className=`gsel`;let u=document.createElement(`div`);u.className=`gsel-top`;let d=document.createElement(`button`);d.type=`button`,d.className=`k-btn k-btn--quiet gsel-cancel`,d.append(j(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,d.append(p);let g=document.createElement(`div`);g.className=`gsel-title`;let _=document.createElement(`b`);_.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let v=document.createElement(`span`);v.className=`gsel-count`,v.setAttribute(`aria-live`,`polite`),g.append(_,v),u.append(d,g);let y=document.createElement(`div`);y.className=`gsel-bar`,y.setAttribute(`role`,`toolbar`),y.setAttribute(`aria-label`,`Select LEDs`);let b=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(j(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},x=document.createElement(`div`);x.className=`gsel-row gsel-tools`;let S=new Map;for(let e of Z){let t=b(e.label,e.icon,()=>R(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&c.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),S.set(e.id,t),x.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{o=t,z()}),n},E=T(`Add`,!1),O=T(`Remove`,!0);w.append(E,O);let k=b(`Invert`,`invert`,()=>{n=m(n,t),z()});k.title=`Invert (I)`;let A=b(`Clear`,`eraser`,()=>{n=new Set,z()}),M=document.createElement(`button`);M.type=`button`,M.className=`k-btn gsel-next`,M.textContent=e.nextLabel,M.title=`${e.nextLabel} (Enter)`,M.addEventListener(`click`,()=>{if(M.disabled)return;let t=[...n].sort((e,t)=>e-t);H(),e.onNext(t)}),C.append(w,k,A,M);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(j(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{s=!s,z()});let L=document.createElement(`span`);L.className=`gsel-hint`,L.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,L),y.append(x,C,N),l.append(u,y);function R(t){if(t===`segment`&&c.length===0){D(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Te(e.map.ledCount,o,(t,r)=>{n=I(n,f(t,r,e.map.ledCount),o?`remove`:`add`),z()});return}i=t,z()}let ee=(e,t)=>{if(i===`segment`){let t=e[0];if(t===void 0)return;n=I(n,a(c,t),o?`remove`:`add`)}else n=t===`toggle`?I(n,e,`toggle`):I(n,e,o||t===`remove`?`remove`:`add`);z()};function z(){for(let[e,t]of S){let n=e===i;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!o)),O.setAttribute(`aria-checked`,String(o)),P.setAttribute(`aria-pressed`,String(s)),P.setAttribute(`aria-checked`,String(s));let t=i===`lasso`||i===`box`?i:`tap`;e.view.setSelectionTool(t,ee),e.view.selectionNearestSide=s,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let a=n.size,c=h(n);v.textContent=`${a} LED${a===1?``:`s`}`+(c>1?` · ${c} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),M.disabled=(e.requireSome??!0)&&a===0}let B=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),U();else if(n===`enter`)e.preventDefault(),M.click();else if(n===`i`)k.click();else{let e=Z.find(e=>e.key===n);e&&R(e.id)}},V=!0;function H(){V&&(V=!1,document.removeEventListener(`keydown`,B),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),l.remove())}function U(){H(),e.onCancel()}return d.addEventListener(`click`,U),e.screenEl.classList.add(`detail--selecting`),e.stage.append(l),document.addEventListener(`keydown`,B),z(),{close:H,ids:()=>[...n].sort((e,t)=>e-t),el:l}}function Ae(e,n,r=t(e.groups)){let i=e.groups.find(e=>e.path===n)?.color??0;if(i)return i;let a=r.indexOf(n);return W(a<0?0:a)}function je(e,n,r,i){let a=t(e.groups);if(i!==null){let t=n.byPath.get(i),o=new Set(t?Array.from(t.members):[]),s=q(Ae(e,i,a));return r.leds.map(e=>o.has(e.id)?s:null)}let o=new Map;return r.leds.map(t=>{let r=H(n,t.id);if(r===null)return null;let i=o.get(r);return i===void 0&&(i=q(Ae(e,r,a)),o.set(r,i)),i})}var Me=e=>JSON.stringify(L(e).groups);function Ne(n){K();let r=()=>n.map().ledCount,a=n.initial?{mapId:n.map().mapId,groups:n.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:n.map().mapId,groups:[]},o=a,s=Me(a),c=U(a,r()),l=null,d=!1,f=null,m=null,_=document.createElement(`div`);_.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let C=document.createElement(`div`),w=document.createElement(`div`);w.className=`grp-head-title`,w.textContent=`Groups`;let E=document.createElement(`div`);E.className=`grp-head-meta`,C.append(w,E);let O=g(`more`,{title:`More`,onClick:()=>Ee(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=te();if(a.groups.length===0)return;let n=t(a.groups).length;X(``,0,e,()=>R({...a,groups:[]},!1),`Delete all ${n} groups (${e} LEDs)?`)}}],O)});x.append(C,O);let k=document.createElement(`div`);k.className=`grp-banner`,k.style.display=`none`;let A=document.createElement(`ul`);A.className=`grp-tree`,A.setAttribute(`aria-label`,`LED groups`);let j=document.createElement(`div`);j.className=`grp-empty`;let M=document.createElement(`div`);M.className=`grp-footer`;let N=u({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ae()}),P=u({label:`Save`,icon:`save`,onClick:()=>void G()});M.append(N,P);let F=u({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>me()});F.classList.add(`grp-send`),F.style.display=`none`;let I=document.createElement(`p`);I.className=`gsheet-note`,I.style.display=`none`,_.append(x,k,A,j,M,F,I);function R(e,t=!0){a=e,c=U(a,r()),(!t||l!==null&&!c.byPath.has(l))&&(l=null),H()}function z(){let e=n.view();if(e){if(!d){e.setGroupColors(null);return}e.setGroupColors(je(a,c,n.map(),l))}}function H(){let e=t(a.groups);E.textContent=a.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${te()} of ${r()} LEDs grouped`,A.innerHTML=``;for(let t of e)A.append(ne(t,e));if(A.style.display=e.length?``:`none`,j.style.display=e.length?`none`:``,!e.length){j.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,j.append(e)}P.disabled=Me(a)===s,z(),n.onLayout()}function te(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function ne(t,n){let r=document.createElement(`li`);r.className=`grp-row`+(l===t?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(i(t))),r.dataset.path=t;let o=a.groups.find(e=>e.path===t),s=c.byPath.get(t),u=s?s.members.length:0,d=o?V(o.ranges):[],f=s?s.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${t}`,p.setAttribute(`aria-label`,`Colour of ${t}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=q(Ae(a,t,n)),p.append(m),p.addEventListener(`click`,()=>le(t));let _=document.createElement(`button`);_.type=`button`,_.className=`grp-main`,_.setAttribute(`aria-pressed`,String(l===t));let v=document.createElement(`span`);v.className=`grp-name`+(o?``:` grp-name--implicit`),v.textContent=e(t);let y=document.createElement(`span`);y.className=`grp-count`;let b=h(d);y.textContent=`${u} LED${u===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(b>1?` · ${b} runs`:``),_.append(v,y),_.addEventListener(`click`,()=>{l=l===t?null:t,H()});let x=g(`more`,{title:`Options for ${t}`,className:`grp-more`});return x.addEventListener(`click`,()=>Ee(t,re(t),x)),r.append(p,_,x),r}function re(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>se(e)},{label:`Rename`,icon:`tag`,onClick:()=>ce(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ae(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ce(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>le(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>de(e)}]}function ie(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function ae(e=``){fe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>oe(t,e)})}function oe(e,n){let i=t(a.groups);xe({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:r(),initialParent:n,initialColor:W(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>fe({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>oe(e,n)}),onConfirm:(t,n)=>{let r=ee({...a,groups:[...a.groups,{path:t,ranges:B(e),color:n}]});l=t,R(r),D(`Group '${t}' created: ${e.length} LEDs`)}})}function se(e){let t=a.groups.find(t=>t.path===e),n=t?V(t.ranges):[],r=new Set(n),i=c.byPath.get(e)?.members??new Uint32Array;fe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{R({...a,groups:ie(e,{ranges:B(t)})}),l=e,H()}})}function ce(t,n){xe({title:n,doc:a,ledCount:r(),initialName:e(t),initialParent:T(t),moving:t,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:e=>{let n=p(a.groups,t,e);n!==null&&(l!==null&&(l===t||l.startsWith(t+`.`))&&(l=e+l.slice(t.length)),R({...a,groups:n}))}})}function le(e){Ce(`Colour of ${e}`,Ae(a,e),t=>R({...a,groups:ie(e,{color:t})}))}function de(e){let n=t(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,n,c.byPath.get(e)?.members.length??0,()=>{R({...a,groups:v(a.groups,e)},!1),D(`Deleted '${e}'`)})}function fe(e){let t=n.view();if(!t)return;f?.close();let r=l;l=null,z(),f=ke({screenEl:n.screenEl,stage:n.stage,view:t,map:n.map(),topology:n.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{f=null,e.onNext(t)},onCancel:()=>{f=null,l=r,H()}})}async function G(){let e=L({...a,mapId:n.map().mapId});await b.setGroups(n.mapId,e.groups.length?e:null),o=e,s=Me(a),H(),D(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let pe=ue();function me(){let e=S.client;if(!e?.isConnected){D(`No device connected`,{error:!0});return}let t=L({...a,mapId:n.map().mapId});if(m&&m.mapId!==t.mapId){D(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Oe({deviceName:e.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:t,send:async()=>{Me(a)!==s&&await G();let n=await pe.send(e,t,r());return m=await pe.read(e).catch(()=>m),ge(),n}})}function he(){let e=S.client;if(F.style.display=`none`,I.style.display=`none`,!e?.isConnected){m=null,ge();return}if(!pe.supported(e)){I.style.display=``,I.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,n.onLayout();return}F.style.display=``,pe.read(e).then(e=>{m=e,ge()}).catch(()=>{m=null,ge()}),n.onLayout()}function ge(){k.innerHTML=``;let e=L({...o,mapId:n.map().mapId}),t=e.groups.length?y(e):0,r=m!==null&&m.mapId===e.mapId&&m.groupsHash!==t;if(k.style.display=r?``:`none`,r&&m){let t=m,r=t.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?t.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(u({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=S.client;e?.isConnected&&pe.pull(e).then(async e=>{m=e,R({mapId:n.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await G(),ge()}).catch(e=>D(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),u({label:`Send mine`,icon:`map-to-device`,onClick:()=>me()})),k.append(i,o)}n.onLayout()}return H(),{el:_,activate:()=>{d=!0,z(),he()},deactivate:()=>{d=!1,l=null,f?.close(),f=null,H()},newGroup:()=>ae(),dirty:()=>Me(a)!==s,dispose:()=>{f?.close(),f=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=U(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=S.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:t,map:n,topology:r}=e,i=C(`Export map`,{desktop:`details`}),a=Fe(n),o=null,s=`y`,l=()=>{let e=ze(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=c({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=c({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{s=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let g=(e,n,r)=>{try{G(r(),We(t,e),n)}catch(e){D(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(u({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>Ve(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),u({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>Ue(n,{name:t,topology:r,channels:o}))})),i.body.append(d,_),qe(a).then(e=>{e&&(o=e,l())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,t,n={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=n.preview?`Device map`:n.topologyOpen?`Topology`:n.groupsOpen?`Groups`:`Map`;let a=document.createElement(`div`);a.className=`screen screen--detail`;let s=document.createElement(`canvas`);s.className=`detail-canvas`,s.width=640,s.height=420;let c=document.createElement(`div`);c.className=`detail-meta metric`;let l=document.createElement(`div`);l.className=`detail-viewtoggles`;let f=document.createElement(`div`);f.className=`detail-stage`,f.append(s,l,c);let p=document.createElement(`div`);p.className=`detail-dock`;let m=document.createElement(`div`);m.className=`detail-toolrow`,m.addEventListener(`scroll`,Re,{passive:!0});let h=document.createElement(`div`);h.className=`detail-tools`,h.setAttribute(`role`,`group`),h.setAttribute(`aria-label`,n.preview?`Map actions`:`Map editor tools`);let g=A();n.preview||h.append(g.el),m.append(h);let v=document.createElement(`div`);v.className=`detail-toolrow detail-actionrow`,v.addEventListener(`scroll`,Re,{passive:!0});let y=n.preview?h:document.createElement(`div`);n.preview||(y.className=`detail-tools detail-actions`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,`Map actions`),v.append(y));let C={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},T=null,E=null,O=document.createElement(`div`);O.className=`detail-panelregion`,O.append(C.xform.el,C.topo.el,C.groups.el,C.mesh.el),n.preview||p.append(O),p.append(m),n.preview||p.append(v);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(p),a.append(f,N);let I=!1,L=!1,R=null,ee,z=null,B=null,V=null,H=!1,U=.5,W={...Ye},G=null,he=null,ve=``,K=null,ye=null,q=null,J=!1,be={coincident:!1,edges:!1,chords:!1},Y=null,xe=0,Se=()=>{let e=Y?.stages??[];R?.setStage(xe>0?e[xe-1]??null:null)},Ce=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},we=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(j(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(j(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Te=(e,t,n)=>{let r=C[e],i=X(t,n,t=>{let n=T===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ee=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),D(t)},{capture:!0}),e),De=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(j(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Oe=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Z=()=>{if(!he)return;let e=Oe(B);he.disabled=e===`none`||e===ve},ke=()=>{K&&(K.disabled=!I)};async function Ae(){if(n.preview)return je();let r=await b.get(t);if(L)return;if(!r){N.hidden=!0,a.replaceChildren(P(`Map not found.`));return}z=r,i.textContent=z.name||`Map`,i.title=i.textContent,S.setSelectedMap(t);let o=z.map;R=new _(s,o),R.hintRightInset=()=>l.offsetWidth?l.offsetWidth+8:0,R.setTrajectory(o.trajectory??null),R.setMesh(z.mesh??null),R.start(),c.textContent=`${o.ledCount} LEDs · rms ${(z.rmsReprojPx||0).toFixed(1)} px · ${new Date(z.updatedAt).toLocaleDateString()}`,l.append(we(`grid`,`Grid`,R.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,R.showTriad,e=>Pe(`showTriad`,e)),we(`camera-path`,`Camera path`,!1,e=>{R&&(R.showTrajectory=e)})),C.mesh.content.append(_e(t,z.mesh??null,e=>R?.setMesh(e))),G=Ne({mapId:t,map:()=>z.map,topology:()=>B??z?.topology??null,view:()=>R,screenEl:a,stage:f,initial:z.groups??null,onLayout:()=>Ie()}),C.groups.content.append(G.el),h.append(Te(`xform`,`move`,`Transform`),Te(`topo`,`tree`,`Topology`),Te(`groups`,`groups`,`Groups`),Te(`mesh`,`cube`,`Digital twin`)),y.append(X(`download`,`Export`,()=>{z&&Fe(z,B??z.topology??null)}),X(`map-to-device`,`Push`,()=>void ct()));let u=z.map.leds.length===0;y.append(Ee(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),u?`This map has no solved LEDs to register a new scan to.`:null)),ae()&&y.append(Ee(X(`alert`,`Bundle`,()=>void st()),z.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Me(y,z.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(x(t))),z.topology&&z.topology.segments.length>0&&(B=d(z.topology),R.setTopology(B)),ve=Oe(z.topology??null),it(),n.topologyOpen?ze(`topo`):n.groupsOpen&&ze(`groups`)}function je(){if(z=re(),z===null){N.hidden=!0,a.replaceChildren(P(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=z.map;R=new _(s,t),R.hintRightInset=()=>l.offsetWidth?l.offsetWidth+8:0,R.setTrajectory(t.trajectory??null),R.start();let n=te.lastPulled()?.info;c.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),l.append(we(`grid`,`Grid`,R.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,R.showTriad,e=>Pe(`showTriad`,e))),z.topology&&z.topology.segments.length>0&&(B=d(z.topology),R.setTopology(B));let r=document.createElement(`p`);r.className=`detail-preview-note`,r.textContent=`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let i=u({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{i.disabled=!0;let t=S.client;if(!t?.isConnected){D(`No device connected`,{error:!0}),i.disabled=!1;return}te.save(t).then(t=>{D(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{i.disabled=!1,D(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});h.append(X(`download`,`Export`,()=>{z&&Fe(z,B??null)})),Me(h,`Calibrate`,()=>void ne(t=>e.navigate(t))),N.prepend(P(r,i))}function Me(e,t,n){if(L)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=S.client,n=t?.isConnected&&k(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=w(n);u===void 0&&r.remove(),l(u),M(n).then(e=>{c===o&&l(e)})}let c=S.subscribe(s);ee=()=>{o++,c()},s()}function Pe(e,t){R&&(R[e]=t)}let Fe=async(e,n)=>{let r=(await b.get(t).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:n,groups:r})};function Ie(){let e=T?C[T].content.offsetHeight:0;O.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){g.position(T?C[T].tool:null)}function Re(){for(let[e,t]of[[m,h],[v,y]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=T?C[T]:null,n=e?C[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),T=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(C)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&E?.unobserve(t.content),n&&E?.observe(n.content),a.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?G?.activate():G?.deactivate(),Ie(),Le(),e===`topo`&&B===null&&at()}let Be=!1;function Q(){I=!0,Z(),ke()}function Ve(e){if(z===null)return;let t=fe(z.map,B??void 0,e);z.map=t.map,t.topology&&(B=t.topology),R?.update(z.map),B&&R?.setTopology(B),Q()}function He(e){if(z===null)return;let t=Ue(),n=z.map,r=B??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=fe(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(z.map=n,r&&(B=r),R?.update(z.map),B&&R?.setTopology(B),Q())}function Ue(){let e=z?ce(z.map):null;return e?e.centroid:[0,0,0]}function We(){if(z===null)return;let e=de(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),R?.update(z.map),B&&R?.setTopology(B),Q(),D(`Centered on origin`)}function Ge(){if(z===null)return;let e=le(z.map,B??void 0);z.map=e.map,e.topology&&(B=e.topology),R?.update(z.map),B&&R?.setTopology(B),Q(),D(`Scaled to unit box`)}async function Ke(){let e=await b.get(t);e&&(z=e,B=e.topology&&e.topology.segments.length>0?e.topology:null,R?.update(z.map),R?.setTopology(B),I=!1,Z(),ke(),D(`Reverted edits`))}async function qe(){z===null||!I||(await b.setMap(t,z.map,B??void 0),I=!1,ke(),ve=Oe(B),Z(),D(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=u({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));K=X(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,We),X(`autoscale`,`Autoscale`,Ge),X(`reset`,`Reset`,()=>void Ke()),K),C.xform.content.append(t,n,r,i),ke()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=Y;$.textContent=ge(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${me(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=C.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=F({label:`Cleanup`,min:0,max:1,step:.02,value:U,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{U=e,at()}});e.append(n.el),ye=n.el,q=n.input;let r=De(`Fine-tune`,H),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=H?``:`none`;let a=()=>{ye?.classList.toggle(`k-slider--disabled`,H),q&&(q.disabled=H)};a(),r.addEventListener(`click`,()=>{H=!H,i.style.display=H?``:`none`,r.classList.toggle(`topo-disclosure--open`,H),r.setAttribute(`aria-expanded`,String(H)),a()});let o=(e,t,n,r,a)=>{i.append(F({label:t,min:n,max:r,step:a,value:W[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{W[e]=t,at(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,et);let s=De(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ce(e,!1,e=>{be[t]=e,R?.setDebugOverlay(Y,be)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=F({label:`Stage`,min:0,max:p.length,step:1,value:xe,format:m,onInput:e=>{xe=e,Se()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Ce(`Diagnostics`,J,e=>{J=e,g(),e?at():(Y=null,xe=0,h.input.value=`0`,h.setValueText(m(0)),R?.setStage(null),R?.setDebugOverlay(null,be),rt())});l.append(_,d,h.el,$,tt,nt),e.append(s,l),rt(),he=u({label:`Save`,icon:`save`,onClick:()=>void ot()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(he),e.append(v),Z()}async function at(e=!1){if(z===null||R===null)return;let t=z.map,n=e||H?{...W}:Xe(U,W);J&&(n.debug=!0),V?.abort();let r=new AbortController;V=r;let i=window.setTimeout(()=>{V===r&&(et.style.display=``)},300);try{let e=await o(t,n,{signal:r.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,B=d(e),R.setTopology(B),Y=J?e.debug??null:null,R.setDebugOverlay(Y,be),Se(),rt(),Z();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||D(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V===r&&(V=null,clearTimeout(i),et.style.display=`none`)}}async function ot(){if(B===null||B.segments.length===0){D(`No topology to save`,{error:!0});return}await b.setTopology(t,B),z&&(z.topology=B),ve=Oe(B),Z(),D(`Topology saved`)}async function st(){if(!z)return;let e=await b.getObservations(t);if(!e){D(`This map kept no capture data`,{error:!0});return}let n=oe({name:z.name,map:z.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:r.version??null,gitCommit:r.gitCommit,gitDirty:r.gitDirty},solver:{version:null,wasmSha256:null},device:ie()}),i=await se.save(n);D(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}async function ct(){let e=S.client;if(e===null||!e.isConnected){D(`No device connected`,{error:!0}),pe();return}if(z!==null)try{await e.submitMap(z.map),B&&B.segments.length>0&&await e.submitTopology(B);let n=(await b.get(t))?.groups??null,r=ue();n&&n.groups.length>0&&r.supported(e)?(await r.send(e,{...n,mapId:z.map.mapId},z.map.ledCount),D(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):D(`Sent to device`)}catch(e){D(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:a,title:i,details:N,onMount:()=>{E=new ResizeObserver(()=>{Re(),T&&(Ie(),Le())}),E.observe(m),E.observe(h),n.preview||(E.observe(v),E.observe(y)),Ae()},onUnmount:()=>{L=!0,E?.disconnect(),ee?.(),V?.abort(),G?.dispose(),R?.stop(),R=null}}}export{Qe as MapDetailScreen};