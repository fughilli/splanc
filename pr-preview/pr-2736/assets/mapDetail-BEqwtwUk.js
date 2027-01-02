import{$i as e,$l as t,An as n,Bn as r,Df as i,En as a,Fn as o,Gi as s,Hi as c,Hl as l,In as u,It as d,J as f,Jl as p,Ki as m,Ln as h,Lt as g,Mn as _,Mr as v,Nn as y,On as b,Pn as x,Qn as S,Rn as C,Ul as w,Vn as T,Wi as E,Wl as D,Xi as ee,Xl as O,Yi as k,Yo as A,Zi as te,au as j,hr as M,jn as ne,kn as N,lu as P,nu as F,q as I,zn as L}from"./app-startup-DdkEa_03.js";import{a as R,c as z,i as re,l as ie,n as ae,o as oe,r as B,s as se,t as V}from"./ledGroups-DAPETH7V.js";import{o as ce,r as le,s as ue}from"./deviceMapCard-W8EmBgGg.js";import{a as de,m as fe,p as pe,t as me}from"./debugMode-CbcQbA1L.js";import{t as H}from"./saveFile-CHdo0iew.js";import{n as U,t as he}from"./mapNotOnLamp-DcNhG9zK.js";import{a as ge,i as _e,n as ve,o as ye,s as W}from"./groupDevice-CSZz3Q8q.js";import{r as be}from"./deviceSheet-D6dTszGo.js";function xe(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function Se(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Ce(e){let t=e.coincident.length,n=Se(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${xe(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function we(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),i.append(o,s,c,u,d);let f=()=>{n(r),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!r){d.textContent=`No mesh attached`;return}d.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,f())}),t.append(i),u.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,f())}),t.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,u.append(t,o),o.append(l({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,p(),f())}}),l({label:`Save mesh`,onClick:()=>{a.setMesh(e,r).then(()=>{d.textContent=`Mesh saved`}).catch(e=>j(String(e),{error:!0}))}}),l({label:`Remove mesh`,variant:`danger`,onClick:()=>{a.setMesh(e,null).then(()=>{r=null,n(null),p()}).catch(e=>j(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){j(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{r=M(new Uint8Array(t),e.name),p(),f()}).catch(e=>j(String(e),{error:!0})).finally(()=>{c.value=``})}}),p(),i}var G=!1;function K(){if(G||typeof document>`u`)return;G=!0;let e=document.createElement(`style`);e.textContent=Te,document.head.appendChild(e)}var Te=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ee=Array.from({length:12},(e,t)=>V(t));function De(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(o(n,r))return`A group can't go inside itself.`;if(L(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=L(e.groups,r,n);return Oe({...e,groups:i},t,n)}return N(e.groups).includes(n)?`There's already a group called '${n}'.`:Oe({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Oe(e,t,n){let r=ie(e,Math.max(1,t)).filter(e=>(e.path===void 0||o(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function ke(e){K();let t=!1,n=O(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),i.append(a,s,c,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let p=document.createElement(`span`);p.textContent=`Inside`;let m=document.createElement(`select`),h=document.createElement(`option`);h.value=``,h.textContent=`Top level`,m.append(h);for(let t of N(e.doc.groups)){if(e.moving!==void 0&&o(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,m.append(n)}m.value=e.initialParent??``,d.append(p,m),r.append(i,d);let g=e.initialColor??Ee[0],_=null;e.showColor!==!1&&(_=Ae(g,e=>g=e).el,r.append(_));let v=l({label:e.confirmLabel,variant:`primary`,block:!0}),y=document.createElement(`div`);y.className=`gsheet-btns`,y.append(v),e.onBack&&y.append(l({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(y),n.body.append(r);let b=()=>{let e=z(s.value);return m.value?e?`${m.value}.${e}`:`${m.value}.`:e},x=()=>{let t=b(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?De(e.doc,e.ledCount,t,e.moving):null;u.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),v.disabled=!n||r!==null};return s.addEventListener(`input`,x),m.addEventListener(`change`,x),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!v.disabled&&v.click()}),v.addEventListener(`click`,()=>{let r=b();De(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,g))}),x(),f()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Ae(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ee){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=I({value:l(a),title:`Group colour`,display:S,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function J(e,t,n){K();let r=O(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ae(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(l({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function je(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=je(e,t,n)){K();let a=O(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(l({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),l({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,u),a.body.append(o)}function Me(e,t,n){K();let r=O(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),u=s(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(l({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(u.value))}})),i.append(a,o,d),r.body.append(i)}function Ne(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(P(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(f()){let n=O(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Pe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Fe(e){K();let t=O(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=y(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Pe(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],u=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[u++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=l({label:`Send`,icon:`map-to-device`,block:!0}),m=l({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(r,a,d,f,h),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ie(e){K();let t=e.map.leds.map(e=>e.id),i=new Set(e.initial??[]),a=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(P(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(P(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},y=document.createElement(`div`);y.className=`gsel-row gsel-tools`;let b=new Map;for(let e of X){let t=v(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),b.set(e.id,t),y.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,L()}),n},D=E(`Add`,!1),ee=E(`Remove`,!0);w.append(D,ee);let O=v(`Invert`,`invert`,()=>{i=x(i,t),L()});O.title=`Invert (I)`;let k=v(`Clear`,`eraser`,()=>{i=new Set,L()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...i].sort((e,t)=>e-t);re(),e.onNext(t)}),S.append(w,O,k,A);let te=document.createElement(`div`);te.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let ne=document.createElement(`span`);ne.textContent=`Nearest side only`,M.append(P(`eye`),ne),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,L()});let N=document.createElement(`span`);N.className=`gsel-hint`,N.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,te.append(M,N),_.append(y,S,te),u.append(d,_);function F(t){if(t===`segment`&&l.length===0){j(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Me(e.map.ledCount,s,(t,r)=>{i=n(i,C(t,r,e.map.ledCount),s?`remove`:`add`),L()});return}o=t,L()}let I=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;i=n(i,T(l,t),s?`remove`:`add`)}else i=t===`toggle`?n(i,e,`toggle`):n(i,e,s||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of b){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),ee.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,I),e.view.selectionNearestSide=c,e.view.setSelectedLeds(i),e.view.setLockedLeds(a.size?a:null);let n=i.size,l=r(i);g.textContent=`${n} LED${n===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&n===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ie();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)O.click();else{let e=X.find(e=>e.key===n);e&&F(e.id)}},z=!0;function re(){z&&(z=!1,document.removeEventListener(`keydown`,R),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function ie(){re(),e.onCancel()}return f.addEventListener(`click`,ie),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,R),L(),{close:re,ids:()=>[...i].sort((e,t)=>e-t),el:u}}function Le(e,t,n=N(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return V(i<0?0:i)}function Re(e,t,n,r){let i=N(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Le(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=B(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Le(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(R(e).groups);function ze(t){K();let n=()=>t.map().ledCount,i=t.initial?{mapId:t.map().mapId,groups:t.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:t.map().mapId,groups:[]},o=i,s=Z(i),c=se(i,n()),d=null,f=!1,m=null,g=null,y=document.createElement(`div`);y.className=`grp-panel`;let b=document.createElement(`div`);b.className=`grp-head`;let x=document.createElement(`div`),S=document.createElement(`div`);S.className=`grp-head-title`,S.textContent=`Groups`;let C=document.createElement(`div`);C.className=`grp-head-meta`,x.append(S,C);let w=p(`more`,{title:`More`,onClick:()=>Ne(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ie();if(i.groups.length===0)return;let t=N(i.groups).length;Y(``,0,e,()=>F({...i,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],w)});b.append(x,w);let T=document.createElement(`div`);T.className=`grp-banner`,T.style.display=`none`;let E=document.createElement(`ul`);E.className=`grp-tree`,E.setAttribute(`aria-label`,`LED groups`);let D=document.createElement(`div`);D.className=`grp-empty`;let ee=document.createElement(`div`);ee.className=`grp-footer`;let O=l({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ue()}),te=l({label:`Save`,icon:`save`,onClick:()=>void he()});ee.append(O,te);let M=l({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>_e()});M.classList.add(`grp-send`),M.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,y.append(b,T,E,D,ee,M,P);function F(e,t=!0){i=e,c=se(i,n()),(!t||d!==null&&!c.byPath.has(d))&&(d=null),z()}function I(){let e=t.view();if(e){if(!f){e.setGroupColors(null);return}e.setGroupColors(Re(i,c,t.map(),d))}}function z(){let e=N(i.groups);C.textContent=i.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${ie()} of ${n()} LEDs grouped`,E.innerHTML=``;for(let t of e)E.append(B(t,e));if(E.style.display=e.length?``:`none`,D.style.display=e.length?`none`:``,!e.length){D.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,D.append(e)}te.disabled=Z(i)===s,I(),t.onLayout()}function ie(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function B(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(d===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(_(e))),n.dataset.path=e;let a=i.groups.find(t=>t.path===e),o=c.byPath.get(e),s=o?o.members.length:0,l=a?oe(a.ranges):[],f=o?o.children.length:0,m=document.createElement(`button`);m.type=`button`,m.className=`grp-swatch`,m.title=`Colour of ${e}`,m.setAttribute(`aria-label`,`Colour of ${e}`);let h=document.createElement(`span`);h.className=`grp-swatch-dot`,h.style.background=q(Le(i,e,t)),m.append(h),m.addEventListener(`click`,()=>me(e));let g=document.createElement(`button`);g.type=`button`,g.className=`grp-main`,g.setAttribute(`aria-pressed`,String(d===e));let v=document.createElement(`span`);v.className=`grp-name`+(a?``:` grp-name--implicit`),v.textContent=u(e);let y=document.createElement(`span`);y.className=`grp-count`;let b=r(l);y.textContent=`${s} LED${s===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(b>1?` · ${b} runs`:``),g.append(v,y),g.addEventListener(`click`,()=>{d=d===e?null:e,z()});let x=p(`more`,{title:`Options for ${e}`,className:`grp-more`});return x.addEventListener(`click`,()=>Ne(e,ce(e),x)),n.append(m,g,x),n}function ce(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>fe(e)},{label:`Rename`,icon:`tag`,onClick:()=>pe(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ue(e)},{label:`Move under…`,icon:`folder`,onClick:()=>pe(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>me(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>H(e)}]}function le(e,t){let n=i.groups.findIndex(t=>t.path===e);if(n>=0)return i.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;i.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let a=i.groups.slice();return a.splice(r+1,0,{path:e,ranges:[],...t}),a}function ue(e=``){U({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>de(t,e)})}function de(e,t){let r=N(i.groups);ke({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:i,ledCount:n(),initialParent:t,initialColor:V(r.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>U({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>de(e,t)}),onConfirm:(t,n)=>{let r=re({...i,groups:[...i.groups,{path:t,ranges:ae(e),color:n}]});d=t,F(r),j(`Group '${t}' created: ${e.length} LEDs`)}})}function fe(e){let t=i.groups.find(t=>t.path===e),n=t?oe(t.ranges):[],r=new Set(n),a=c.byPath.get(e)?.members??new Uint32Array;U({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{F({...i,groups:le(e,{ranges:ae(t)})}),d=e,z()}})}function pe(e,t){ke({title:t,doc:i,ledCount:n(),initialName:u(e),initialParent:h(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=L(i.groups,e,t);n!==null&&(d!==null&&(d===e||d.startsWith(e+`.`))&&(d=t+d.slice(e.length)),F({...i,groups:n}))}})}function me(e){J(`Colour of ${e}`,Le(i,e),t=>F({...i,groups:le(e,{color:t})}))}function H(e){let t=N(i.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,c.byPath.get(e)?.members.length??0,()=>{F({...i,groups:ne(i.groups,e)},!1),j(`Deleted '${e}'`)})}function U(e){let n=t.view();if(!n)return;m?.close();let r=d;d=null,I(),m=Ie({screenEl:t.screenEl,stage:t.stage,view:n,map:t.map(),topology:t.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{m=null,e.onNext(t)},onCancel:()=>{m=null,d=r,z()}})}async function he(){let e=R({...i,mapId:t.map().mapId});await a.setGroups(t.mapId,e.groups.length?e:null),o=e,s=Z(i),z(),j(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let ge=ve();function _e(){let r=v.client;if(!r?.isConnected){j(`No device connected`,{error:!0});return}if(e(t.map())){j(k,{error:!0});return}let a=R({...i,mapId:t.map().mapId});if(g&&g.mapId!==a.mapId){j(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Fe({deviceName:r.welcome?.deviceName||`the device`,before:g?.groups?.groups??(g&&g.groupsHash===0?[]:null),deviceHasGroups:(g?.groupsHash??0)!==0,next:a,send:async()=>{Z(i)!==s&&await he();let e=await ge.send(r,a,n());return g=await ge.read(r).catch(()=>g),W(),e}})}function ye(){let e=v.client;if(M.style.display=`none`,P.style.display=`none`,!e?.isConnected){g=null,W();return}if(!ge.supported(e)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,t.onLayout();return}M.style.display=``,ge.read(e).then(e=>{g=e,W()}).catch(()=>{g=null,W()}),t.onLayout()}function W(){T.innerHTML=``;let e=R({...o,mapId:t.map().mapId}),n=e.groups.length?A(e):0,r=g!==null&&g.mapId===e.mapId&&g.groupsHash!==n;if(T.style.display=r?``:`none`,r&&g){let n=g,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(l({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=v.client;e?.isConnected&&ge.pull(e).then(async e=>{g=e,F({mapId:t.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await he(),W()}).catch(e=>j(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),l({label:`Send mine`,icon:`map-to-device`,onClick:()=>_e()})),T.append(i,o)}t.onLayout()}return z(),{el:y,activate:()=>{f=!0,I(),ye()},deactivate:()=>{f=!1,d=null,m?.close(),m=null,z()},newGroup:()=>ue(),dirty:()=>Z(i)!==s,dispose:()=>{m?.close(),m=null}}}var Be=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ve(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function He(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ue(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function We(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ge(e,t={}){let n=Ve(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=He(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ue(s[p-1],s[p])),f.push({index:p,xyz:We(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=se(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Be.join(`,`)];for(let r of Ge(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Ge(e,{...t,up:`y`}),r=He(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=v.client;if(!t?.isConnected)return null;try{return He(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(e){Qe();let{name:t,map:n,topology:r}=e,i=O(`Export map`,{desktop:`details`}),a=Ve(n),o=null,s=`y`,c=()=>{let e=Ge(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=D({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=D({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{s=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,n,r)=>{try{H(r(),Xe(t,e),n)}catch(e){j(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(l({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>qe(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),l({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Ye(n,{name:t,topology:r,channels:o}))})),i.body.append(u,g),$e(a).then(e=>{e&&(o=e,c())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(n,r,o={}){let u=document.createElement(`span`);u.className=`detail-title`,u.textContent=o.preview?`Device map`:o.topologyOpen?`Topology`:o.groupsOpen?`Groups`:`Map`;let f=document.createElement(`div`);f.className=`screen screen--detail`;let p=document.createElement(`canvas`);p.className=`detail-canvas`,p.width=640,p.height=420;let h=document.createElement(`div`);h.className=`detail-meta metric`;let _=document.createElement(`div`);_.className=`detail-viewtoggles`;let y=document.createElement(`div`);y.className=`detail-stage`,y.append(p,_,h);let x=document.createElement(`div`);x.className=`detail-dock`;let S=document.createElement(`div`);S.className=`detail-toolrow`,S.addEventListener(`scroll`,Je,{passive:!0});let C=document.createElement(`div`);C.className=`detail-tools`,C.setAttribute(`role`,`group`),C.setAttribute(`aria-label`,o.preview?`Map actions`:`Map editor tools`);let T=F();o.preview||C.append(T.el),S.append(C);let D=document.createElement(`div`);D.className=`detail-toolrow detail-actionrow`,D.addEventListener(`scroll`,Je,{passive:!0});let O=o.preview?C:document.createElement(`div`);o.preview||(O.className=`detail-tools detail-actions`,O.setAttribute(`role`,`group`),O.setAttribute(`aria-label`,`Map actions`),D.append(O));let k={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},A=null,M=null,ne=document.createElement(`div`);ne.className=`detail-panelregion`,ne.append(k.xform.el,k.topo.el,k.groups.el,k.mesh.el),o.preview||x.append(ne),x.append(S),o.preview||x.append(D);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(x);let I=document.createElement(`div`);I.className=`detail-unsent`,I.setAttribute(`role`,`status`),I.hidden=!0;let L=document.createElement(`p`),R=l({label:`Send again`,onClick:()=>void bt()});I.append(L,R),f.append(y,I,N);let z=!1,re=[],ie=null,ae=!1,oe=!1,B=null,se,V=null,H=null,Se=null,G=!1,K=.5,Te={...tt},q=null,Ee=null,De=``,Oe=null,ke=null,Ae=null,J=!1,je={coincident:!1,edges:!1,chords:!1},Y=null,Me=0,Ne=()=>{let e=Y?.stages??[];B?.setStage(Me>0?e[Me-1]??null:null)},Pe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Fe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(P(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(P(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ie=(e,t,n)=>{let r=k[e],i=X(t,n,t=>{let n=A===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Le=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),j(t)},{capture:!0}),e),Re=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(P(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Z=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Be=()=>{if(!Ee)return;let e=Z(H);Ee.disabled=e===`none`||e===De},Ve=()=>{Oe&&(Oe.disabled=!ae)};async function He(){if(o.preview)return Ue();let t=await a.get(r);if(oe)return;if(!t){N.hidden=!0,f.replaceChildren(w(`Map not found.`));return}V=t,yt(),u.textContent=V.name||`Map`,u.title=u.textContent,v.setSelectedMap(r);let i=V.map;B=new b(p,i),B.hintRightInset=()=>_.offsetWidth?_.offsetWidth+8:0,B.setTrajectory(i.trajectory??null),B.setMesh(V.mesh??null),B.start(),h.textContent=`${i.ledCount} LEDs · rms ${(V.rmsReprojPx||0).toFixed(1)} px · ${new Date(V.updatedAt).toLocaleDateString()}`+(e(i)?` · ${te}`:``),_.append(Fe(`grid`,`Grid`,B.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,B.showTriad,e=>Ge(`showTriad`,e)),Fe(`camera-path`,`Camera path`,!1,e=>{B&&(B.showTrajectory=e)})),k.mesh.content.append(we(r,V.mesh??null,e=>B?.setMesh(e))),q=ze({mapId:r,map:()=>V.map,topology:()=>H??V?.topology??null,view:()=>B,screenEl:f,stage:y,initial:V.groups??null,onLayout:()=>Q()}),k.groups.content.append(q.el),C.append(Ie(`xform`,`move`,`Transform`),Ie(`topo`,`tree`,`Topology`),Ie(`groups`,`groups`,`Groups`),Ie(`mesh`,`cube`,`Digital twin`)),O.append(X(`download`,`Export`,()=>{V&&Ke(V,H??V.topology??null)}),X(`map-to-device`,`Push`,()=>void bt()));let s=V.map.leds.length===0;O.append(Le(X(`camera`,`Add scan`,()=>n.navigate(`/capture?supplement=${encodeURIComponent(r)}`)),s?`This map has no solved LEDs to register a new scan to.`:null)),me()&&O.append(Le(X(`alert`,`Bundle`,()=>void vt()),V.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),We(O,V.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>n.navigate(c(r))),V.topology&&V.topology.segments.length>0&&(H=g(V.topology),B.setTopology(H)),De=Z(V.topology??null),ht(),o.topologyOpen?Ye(`topo`):o.groupsOpen&&Ye(`groups`)}function Ue(){if(V=ue(),V===null){N.hidden=!0,f.replaceChildren(w(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=V.map;B=new b(p,t),B.hintRightInset=()=>_.offsetWidth?_.offsetWidth+8:0,B.setTrajectory(t.trajectory??null),B.start();let r=ce.lastPulled()?.info;h.textContent=`${t.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),_.append(Fe(`grid`,`Grid`,B.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,B.showTriad,e=>Ge(`showTriad`,e))),V.topology&&V.topology.segments.length>0&&(H=g(V.topology),B.setTopology(H));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=e(t);i.textContent=a?te:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=l({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let e=v.client;if(!e?.isConnected){j(`No device connected`,{error:!0}),o.disabled=!1;return}ce.save(e).then(e=>{j(`Map saved to library`),n.navigate(`/map/${e}`)}).catch(e=>{o.disabled=!1,j(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(C.append(X(`download`,`Export`,()=>{V&&Ke(V,H??null)})),a){N.prepend(w(i));return}We(C,`Calibrate`,()=>void le(e=>n.navigate(e))),N.prepend(w(i,o))}function We(e,t,n){if(oe)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function c(){let t=v.client,n=t?.isConnected&&s(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===a)return;i=n,a=c;let l=++o,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=m(n);d===void 0&&r.remove(),u(d),E(n).then(e=>{l===o&&u(e)})}let l=v.subscribe(c);se=()=>{o++,l()},c()}function Ge(e,t){B&&(B[e]=t)}let Ke=async(e,t)=>{let n=(await a.get(r).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:t,groups:n})};function Q(){let e=A?k[A].content.offsetHeight:0;ne.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){T.position(A?k[A].tool:null)}function Je(){for(let[e,t]of[[S,C],[D,O]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=A?k[A]:null,n=e?k[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),A=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(k)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&M?.unobserve(t.content),n&&M?.observe(n.content),f.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Q(),qe(),e===`topo`&&H===null&&gt()}let Xe=!1;function Ze(){ae=!0,Be(),Ve()}function Qe(e){if(V===null)return;let t=W(V.map,H??void 0,e);V.map=t.map,t.topology&&(H=t.topology),B?.update(V.map),H&&B?.setTopology(H),Ze()}function $e(e){if(V===null)return;let t=it(),n=V.map,r=H??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=W(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(V.map=n,r&&(H=r),B?.update(V.map),H&&B?.setTopology(H),Ze())}function it(){let e=V?ge(V.map):null;return e?e.centroid:[0,0,0]}function at(){if(V===null)return;let e=ye(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),B?.update(V.map),H&&B?.setTopology(H),Ze(),j(`Centered on origin`)}function ot(){if(V===null)return;let e=_e(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),B?.update(V.map),H&&B?.setTopology(H),Ze(),j(`Scaled to unit box`)}async function st(){let e=await a.get(r);e&&(V=e,H=e.topology&&e.topology.segments.length>0?e.topology:null,B?.update(V.map),B?.setTopology(H),ae=!1,Be(),Ve(),j(`Reverted edits`))}async function ct(){V===null||!ae||(await a.setMap(r,V.map,H??void 0),ae=!1,Ve(),De=Z(H),Be(),j(`Transform saved`))}function lt(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=l({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Qe({translate:e})),n=e(`Rotate`,0,e=>$e(e)),r=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));Oe=X(`save`,`Save`,()=>void ct());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,at),X(`autoscale`,`Autoscale`,ot),X(`reset`,`Reset`,()=>void st()),Oe),k.xform.content.append(t,n,r,i),Ve()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=Y;$.textContent=Ce(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${xe(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=k.topo.content,n=document.createElement(`div`);n.className=`topo-head`,n.textContent=`Topology`,e.append(n,ut);let r=t({label:`Cleanup`,min:0,max:1,step:.02,value:K,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{K=e,gt()}});e.append(r.el),ke=r.el,Ae=r.input;let i=Re(`Fine-tune`,G),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=G?``:`none`;let o=()=>{ke?.classList.toggle(`k-slider--disabled`,G),Ae&&(Ae.disabled=G)};o(),i.addEventListener(`click`,()=>{G=!G,a.style.display=G?``:`none`,i.classList.toggle(`topo-disclosure--open`,G),i.setAttribute(`aria-expanded`,String(G)),o()});let s=(e,n,r,i,o)=>{a.append(t({label:n,min:r,max:i,step:o,value:Te[e],format:e=>o>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Te[e]=t,gt(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(i,a,dt);let c=Re(`Debug`,!1),u=!1,d=document.createElement(`div`);d.className=`topo-fine topo-debug`,d.style.display=`none`,c.addEventListener(`click`,()=>{u=!u,d.style.display=u?``:`none`,c.classList.toggle(`topo-disclosure--open`,u),c.setAttribute(`aria-expanded`,String(u))});let f=document.createElement(`div`);f.className=`topo-debug-layers`;let p=(e,t)=>Pe(e,!1,e=>{je[t]=e,B?.setDebugOverlay(Y,je)});f.append(p(`Flag coincident LEDs`,`coincident`),p(`Show graph edges`,`edges`),p(`Highlight loop-chords`,`chords`));let m=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],h=e=>e===0?`off`:Y?.stages[e-1]?.name??m[e-1]??`stage ${e}`,g=t({label:`Stage`,min:0,max:m.length,step:1,value:Me,format:h,onInput:e=>{Me=e,Ne()}});g.el.classList.add(`topo-debug-stage`);let _=()=>{f.classList.toggle(`topo-debug-layers--off`,!J),g.el.classList.toggle(`topo-debug-layers--off`,!J)};_();let v=Pe(`Diagnostics`,J,e=>{J=e,_(),e?gt():(Y=null,Me=0,g.input.value=`0`,g.setValueText(h(0)),B?.setStage(null),B?.setDebugOverlay(null,je),mt())});d.append(v,f,g.el,$,ft,pt),e.append(c,d),mt(),Ee=l({label:`Save`,icon:`save`,onClick:()=>void _t()});let y=document.createElement(`div`);y.className=`topo-btns`,y.append(Ee),e.append(y),Be()}async function gt(e=!1){if(V===null||B===null)return;let t=V.map,n=e||G?{...Te}:nt(K,Te);J&&(n.debug=!0),Se?.abort();let r=new AbortController;Se=r;let i=window.setTimeout(()=>{Se===r&&(dt.style.display=``)},300);try{let e=await d(t,n,{signal:r.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,H=g(e),B.setTopology(H),Y=J?e.debug??null:null,B.setDebugOverlay(Y,je),Ne(),mt(),Be();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||j(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{Se===r&&(Se=null,clearTimeout(i),dt.style.display=`none`)}}async function _t(){if(H===null||H.segments.length===0){j(`No topology to save`,{error:!0});return}await a.setTopology(r,H),V&&(V.topology=H),De=Z(H),Be(),j(`Topology saved`)}async function vt(){if(!V)return;let e=await a.getObservations(r);if(!e){j(`This map kept no capture data`,{error:!0});return}let t=pe({name:V.name,map:V.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:i.version??null,gitCommit:i.gitCommit,gitDirty:i.gitDirty},solver:{version:null,wasmSha256:null},device:fe()}),n=await de.save(t);j(n?`Capture bundle saved (${n.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,n?{}:{error:!0})}function yt(){if(oe)return;let e=o.preview||V===null?null:U.get(r);if(I.hidden=e===null,R.disabled=z,e===null)return;let t=z?`Sending the map to the lamp…`:`${he} ${e.reason}`;L.textContent!==t&&(L.textContent=t);let n=v.client;!e.maybeThere||z||!n?.isConnected||ie===n.welcome||(ie=n.welcome,ce.probe(n).then(e=>{!oe&&`info`in e&&e.info.mapId===V?.map.mapId&&U.clear(r)}))}async function bt(){if(z)return;let t=v.client;if(t===null||!t.isConnected){j(`No device connected`,{error:!0}),be();return}if(V!==null){if(e(V.map)){j(ee,{error:!0,ms:9e3});return}z=!0,yt();try{let e=await U.trySend(t,V.map,U.get(r)?.maybeThere);if(U.record(r,e),e!==null)return;H&&H.segments.length>0&&await t.submitTopology(H);let n=(await a.get(r))?.groups??null,i=ve();n&&n.groups.length>0&&i.supported(t)?(await i.send(t,{...n,mapId:V.map.mapId},V.map.ledCount),j(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):j(`Sent to device`)}catch(e){j(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{z=!1,yt()}}}return{el:f,title:u,details:N,onMount:()=>{M=new ResizeObserver(()=>{Je(),A&&(Q(),qe())}),M.observe(S),M.observe(C),o.preview||(M.observe(D),M.observe(O)),o.preview||(re=[U.subscribe(yt),v.subscribe(yt)]),He()},onUnmount:()=>{oe=!0;for(let e of re)e();M?.disconnect(),se?.(),Se?.abort(),q?.dispose(),B?.stop(),B=null}}}export{it as MapDetailScreen};