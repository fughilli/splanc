import{$n as e,Cn as t,Cs as n,J as r,Os as i,Pn as a,Ps as o,Rs as s,Sn as c,Ts as l,Tt as u,W as d,Zl as f,Zn as p,_n as m,_s as h,ai as g,bn as _,cn as v,dn as y,fn as b,gn as x,hn as S,ii as C,js as w,mn as T,pn as E,q as D,ri as O,ti as ee,un as te,vn as k,vs as ne,wt as A,xn as j,yn as M,ys as N}from"./app-startup-B1RXq2pc.js";import{a as P,c as F,i as re,l as I,n as L,o as R,r as z,s as B,t as V}from"./ledGroups-DAPETH7V.js";import{o as ie,r as ae,s as oe}from"./deviceMapCard-C1uAylsB.js";import{m as se,o as ce,p as le,r as ue}from"./captureBundleStore-CrEV1rsp.js";import{a as de,i as fe,n as pe,o as me,s as he}from"./groupDevice-BRtMe0p0.js";import{t as H}from"./saveFile-CHdo0iew.js";import{r as ge}from"./deviceSheet-D5DGFmi_.js";function _e(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${_e(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),i.append(a,s,c,l,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,l.append(t,a),a.append(h({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),h({label:`Save mesh`,onClick:()=>{v.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>o(String(e),{error:!0}))}}),h({label:`Remove mesh`,variant:`danger`,onClick:()=>{v.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>o(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){o(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{r=p(new Uint8Array(t),e.name),f(),d()}).catch(e=>o(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),i}var xe=!1;function U(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function W(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var G=Array.from({length:12},(e,t)=>V(t));function Ce(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(m(n,r))return`A group can't go inside itself.`;if(j(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=j(e.groups,r,n);return K({...e,groups:i},t,n)}return y(e.groups).includes(n)?`There's already a group called '${n}'.`:K({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function K(e,t,n){let r=I(e,Math.max(1,t)).filter(e=>(e.path===void 0||m(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function q(e){U();let t=!1,n=l(e.title,{onClose:()=>{t||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),a.append(o,s,c,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let f=document.createElement(`span`);f.textContent=`Inside`;let p=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,p.append(g);for(let t of y(e.doc.groups)){if(e.moving!==void 0&&m(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,p.append(n)}p.value=e.initialParent??``,d.append(f,p),i.append(a,d);let _=e.initialColor??G[0],v=null;e.showColor!==!1&&(v=we(_,e=>_=e).el,i.append(v));let b=h({label:e.confirmLabel,variant:`primary`,block:!0}),x=document.createElement(`div`);x.className=`gsheet-btns`,x.append(b),e.onBack&&x.append(h({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),i.append(x),n.body.append(i);let S=()=>{let e=F(s.value);return p.value?e?`${p.value}.${e}`:`${p.value}.`:e},C=()=>{let t=S(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?Ce(e.doc,e.ledCount,t,e.moving):null;u.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),b.disabled=!n||r!==null};return s.addEventListener(`input`,C),p.addEventListener(`change`,C),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!b.disabled&&b.click()}),b.addEventListener(`click`,()=>{let r=S();Ce(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,_))}),C(),r()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function we(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let o=e,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===o))};for(let e of G){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,W(e)),n.dataset.c=String(e),n.style.background=W(e),n.addEventListener(`click`,()=>{o=e,c(),t(e)}),s.push(n),i.append(n)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=D({value:u(o),title:`Group colour`,display:a,onInput:e=>{o=d(e),c(),t(o)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,l.append(f.el,p),c(),n.append(r,i,l),{el:n}}function Te(e,t,n){U();let r=l(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(we(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(h({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Ee(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function J(e,t,n,r,i=Ee(e,t,n)){U();let a=l(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(h({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),h({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,u),a.body.append(o)}function De(e,t,n){U();let r=l(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),u=s(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(h({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(u.value))}})),i.append(a,o,d),r.body.append(i)}function Oe(e,t,n){U();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(s(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(r()){let n=l(e),r=document.createElement(`div`);r.className=`gsheet gmenu-list`,r.style.gap=`var(--sp-2)`;for(let e of t){let t=i(e,n.close);t.style.minHeight=`48px`,r.append(t)}n.body.append(r);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,e);let o=new AbortController,c=()=>{o.abort(),a.remove()};for(let e of t)a.append(i(e,c));document.body.append(a);let u=n.getBoundingClientRect(),d=a.offsetWidth,f=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(u.right-d,innerWidth-d-8))}px`,a.style.top=`${u.bottom+f+8>innerHeight?Math.max(8,u.top-f-4):u.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||c()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&c(),{signal:o.signal})},0)}function ke(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Ae(e){U();let t=l(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=S(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=ke(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],u=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[u++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=h({label:`Send`,icon:`map-to-device`,block:!0}),m=h({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(p,m),n.append(r,a,d,f,g),t.body.append(n)}var Y=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function je(e){U();let n=e.map.leds.map(e=>e.id),r=new Set(e.initial??[]),i=new Set(e.locked??[]),a=`lasso`,l=!1,u=!0,d=e.topology?.associations??[],f=document.createElement(`div`);f.className=`gsel`;let p=document.createElement(`div`);p.className=`gsel-top`;let m=document.createElement(`button`);m.type=`button`,m.className=`k-btn k-btn--quiet gsel-cancel`,m.append(s(`close`));let h=document.createElement(`span`);h.textContent=`Cancel`,m.append(h);let g=document.createElement(`div`);g.className=`gsel-title`;let v=document.createElement(`b`);v.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let y=document.createElement(`span`);y.className=`gsel-count`,y.setAttribute(`aria-live`,`polite`),g.append(v,y),p.append(m,g);let S=document.createElement(`div`);S.className=`gsel-bar`,S.setAttribute(`role`,`toolbar`),S.setAttribute(`aria-label`,`Select LEDs`);let C=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(s(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},w=document.createElement(`div`);w.className=`gsel-row gsel-tools`;let T=new Map;for(let e of Y){let t=C(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&d.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),T.set(e.id,t),w.append(t)}let E=document.createElement(`div`);E.className=`gsel-row gsel-actions`;let D=document.createElement(`div`);D.className=`gsel-seg`,D.setAttribute(`role`,`radiogroup`),D.setAttribute(`aria-label`,`Add or remove`),D.setAttribute(`data-layout-joined`,``);let O=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{l=t,I()}),n},ee=O(`Add`,!1),te=O(`Remove`,!0);D.append(ee,te);let k=C(`Invert`,`invert`,()=>{r=x(r,n),I()});k.title=`Invert (I)`;let ne=C(`Clear`,`eraser`,()=>{r=new Set,I()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...r].sort((e,t)=>e-t);z(),e.onNext(t)}),E.append(D,k,ne,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(s(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{u=!u,I()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),S.append(w,E,j),f.append(p,S);function F(t){if(t===`segment`&&d.length===0){o(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){De(e.map.ledCount,l,(t,n)=>{r=b(r,_(t,n,e.map.ledCount),l?`remove`:`add`),I()});return}a=t,I()}let re=(e,n)=>{if(a===`segment`){let n=e[0];if(n===void 0)return;r=b(r,t(d,n),l?`remove`:`add`)}else r=n===`toggle`?b(r,e,`toggle`):b(r,e,l||n===`remove`?`remove`:`add`);I()};function I(){for(let[e,t]of T){let n=e===a;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}ee.setAttribute(`aria-checked`,String(!l)),te.setAttribute(`aria-checked`,String(l)),M.setAttribute(`aria-pressed`,String(u)),M.setAttribute(`aria-checked`,String(u));let t=a===`lasso`||a===`box`?a:`tap`;e.view.setSelectionTool(t,re),e.view.selectionNearestSide=u,e.view.setSelectedLeds(r),e.view.setLockedLeds(i.size?i:null);let n=r.size,o=c(r);y.textContent=`${n} LED${n===1?``:`s`}`+(o>1?` · ${o} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&n===0}let L=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),B();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)k.click();else{let e=Y.find(e=>e.key===n);e&&F(e.id)}},R=!0;function z(){R&&(R=!1,document.removeEventListener(`keydown`,L),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),f.remove())}function B(){z(),e.onCancel()}return m.addEventListener(`click`,B),e.screenEl.classList.add(`detail--selecting`),e.stage.append(f),document.addEventListener(`keydown`,L),I(),{close:z,ids:()=>[...r].sort((e,t)=>e-t),el:f}}function Me(e,t,n=y(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return V(i<0?0:i)}function Ne(e,t,n,r){let i=y(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=W(Me(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=z(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=W(Me(e,r,i)),a.set(r,o)),o})}var X=e=>JSON.stringify(P(e).groups);function Pe(t){U();let r=()=>t.map().ledCount,i=t.initial?{mapId:t.map().mapId,groups:t.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:t.map().mapId,groups:[]},a=i,s=X(i),l=B(i,r()),u=null,f=!1,p=null,m=null,g=document.createElement(`div`);g.className=`grp-panel`;let _=document.createElement(`div`);_.className=`grp-head`;let b=document.createElement(`div`),x=document.createElement(`div`);x.className=`grp-head-title`,x.textContent=`Groups`;let S=document.createElement(`div`);S.className=`grp-head-meta`,b.append(x,S);let C=n(`more`,{title:`More`,onClick:()=>Oe(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ie();if(i.groups.length===0)return;let t=y(i.groups).length;J(``,0,e,()=>F({...i,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],C)});_.append(b,C);let w=document.createElement(`div`);w.className=`grp-banner`,w.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let ee=document.createElement(`div`);ee.className=`grp-footer`;let te=h({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ce()}),ne=h({label:`Save`,icon:`save`,onClick:()=>void H()});ee.append(te,ne);let A=h({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>_e()});A.classList.add(`grp-send`),A.style.display=`none`;let N=document.createElement(`p`);N.className=`gsheet-note`,N.style.display=`none`,g.append(_,w,D,O,ee,A,N);function F(e,t=!0){i=e,l=B(i,r()),(!t||u!==null&&!l.byPath.has(u))&&(u=null),z()}function I(){let e=t.view();if(e){if(!f){e.setGroupColors(null);return}e.setGroupColors(Ne(i,l,t.map(),u))}}function z(){let e=y(i.groups);S.textContent=i.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${ie()} of ${r()} LEDs grouped`,D.innerHTML=``;for(let t of e)D.append(ae(t,e));if(D.style.display=e.length?``:`none`,O.style.display=e.length?`none`:``,!e.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}ne.disabled=X(i)===s,I(),t.onLayout()}function ie(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function ae(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(u===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(T(e))),r.dataset.path=e;let a=i.groups.find(t=>t.path===e),o=l.byPath.get(e),s=o?o.members.length:0,d=a?R(a.ranges):[],f=o?o.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=W(Me(i,e,t)),p.append(m),p.addEventListener(`click`,()=>fe(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(u===e));let g=document.createElement(`span`);g.className=`grp-name`+(a?``:` grp-name--implicit`),g.textContent=k(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=c(d);_.textContent=`${s} LED${s===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{u=u===e?null:e,z()});let y=n(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Oe(e,oe(e),y)),r.append(p,h,y),r}function oe(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ue(e)},{label:`Rename`,icon:`tag`,onClick:()=>de(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ce(e)},{label:`Move under…`,icon:`folder`,onClick:()=>de(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>fe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>me(e)}]}function se(e,t){let n=i.groups.findIndex(t=>t.path===e);if(n>=0)return i.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;i.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let a=i.groups.slice();return a.splice(r+1,0,{path:e,ranges:[],...t}),a}function ce(e=``){he({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>le(t,e)})}function le(e,t){let n=y(i.groups);q({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:i,ledCount:r(),initialParent:t,initialColor:V(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>he({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>le(e,t)}),onConfirm:(t,n)=>{let r=re({...i,groups:[...i.groups,{path:t,ranges:L(e),color:n}]});u=t,F(r),o(`Group '${t}' created: ${e.length} LEDs`)}})}function ue(e){let t=i.groups.find(t=>t.path===e),n=t?R(t.ranges):[],r=new Set(n),a=l.byPath.get(e)?.members??new Uint32Array;he({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{F({...i,groups:se(e,{ranges:L(t)})}),u=e,z()}})}function de(e,t){q({title:t,doc:i,ledCount:r(),initialName:k(e),initialParent:M(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=j(i.groups,e,t);n!==null&&(u!==null&&(u===e||u.startsWith(e+`.`))&&(u=t+u.slice(e.length)),F({...i,groups:n}))}})}function fe(e){Te(`Colour of ${e}`,Me(i,e),t=>F({...i,groups:se(e,{color:t})}))}function me(e){let t=y(i.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;J(e,t,l.byPath.get(e)?.members.length??0,()=>{F({...i,groups:E(i.groups,e)},!1),o(`Deleted '${e}'`)})}function he(e){let n=t.view();if(!n)return;p?.close();let r=u;u=null,I(),p=je({screenEl:t.screenEl,stage:t.stage,view:n,map:t.map(),topology:t.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{p=null,e.onNext(t)},onCancel:()=>{p=null,u=r,z()}})}async function H(){let e=P({...i,mapId:t.map().mapId});await v.setGroups(t.mapId,e.groups.length?e:null),a=e,s=X(i),z(),o(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let ge=pe();function _e(){let n=e.client;if(!n?.isConnected){o(`No device connected`,{error:!0});return}let a=P({...i,mapId:t.map().mapId});if(m&&m.mapId!==a.mapId){o(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Ae({deviceName:n.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:a,send:async()=>{X(i)!==s&&await H();let e=await ge.send(n,a,r());return m=await ge.read(n).catch(()=>m),ye(),e}})}function ve(){let n=e.client;if(A.style.display=`none`,N.style.display=`none`,!n?.isConnected){m=null,ye();return}if(!ge.supported(n)){N.style.display=``,N.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,t.onLayout();return}A.style.display=``,ge.read(n).then(e=>{m=e,ye()}).catch(()=>{m=null,ye()}),t.onLayout()}function ye(){w.innerHTML=``;let n=P({...a,mapId:t.map().mapId}),r=n.groups.length?d(n):0,i=m!==null&&m.mapId===n.mapId&&m.groupsHash!==r;if(w.style.display=i?``:`none`,i&&m){let r=m,i=r.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let s=document.createElement(`strong`);s.textContent=`Device has different groups`,a.append(s,i===void 0?r.groupsHash===0?`The fixture has no groups; this map has ${n.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${n.groups.length}. Pick which to keep.`);let c=document.createElement(`div`);c.className=`grp-banner-btns`,c.append(h({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let n=e.client;n?.isConnected&&ge.pull(n).then(async e=>{m=e,F({mapId:t.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await H(),ye()}).catch(e=>o(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),h({label:`Send mine`,icon:`map-to-device`,onClick:()=>_e()})),w.append(a,c)}t.onLayout()}return z(),{el:g,activate:()=>{f=!0,I(),ve()},deactivate:()=>{f=!1,u=null,p?.close(),p=null,z()},newGroup:()=>ce(),dirty:()=>X(i)!==s,dispose:()=>{p?.close(),p=null}}}var Fe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ie(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Le(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Re(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function ze(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Be(e,t={}){let n=Ie(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ve(t.groups??null,n),d=Le(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Re(s[p-1],s[p])),f.push({index:p,xyz:ze(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ve(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=B(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Z(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function He(e,t={}){let n=[Fe.join(`,`)];for(let r of Be(e,t))n.push([r.index,Z(r.xyz[0],5),Z(r.xyz[1],5),Z(r.xyz[2],5),+!!r.mapped,Z(r.confidence,3),r.channel,r.channelIndex,r.segment,Z(r.arclength,5),Z(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ue(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function We(e,t={}){let n=Be(e,{...t,up:`y`}),r=Le(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Z(e.xyz[0],5)),y:Number(Z(e.xyz[1],5)),z:Number(Z(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ue(o)}};return JSON.stringify(c,null,2)}function Ge(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ke=!1;function qe(){if(Ke||typeof document>`u`)return;Ke=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Je(t){let n=e.client;if(!n?.isConnected)return null;try{return Le(t,(await Promise.race([n.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Ye(e){qe();let{name:t,map:n,topology:r}=e,i=l(`Export map`,{desktop:`details`}),a=Ie(n),s=null,c=`y`,u=()=>{let e=Be(n,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=N({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>g(`y`)}),m=N({label:`Z up (Blender)`,onClick:()=>g(`z`)}),g=e=>{c=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let _=(e,n,r)=>{try{H(r(),Ge(t,e),n)}catch(e){o(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},v=document.createElement(`div`);v.className=`mapexport-actions`,v.append(h({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>_(`csv`,`text/csv`,()=>He(n,{topology:r,channels:s,up:c,groups:e.groups??null}))}),h({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>_(`lxf`,`application/json`,()=>We(n,{name:t,topology:r,channels:s}))})),i.body.append(d,v),Je(a).then(e=>{e&&(s=e,u())})}var Xe={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Ze(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Qe(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function $e(t,n,r={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let c=document.createElement(`div`);c.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let d=document.createElement(`div`);d.className=`detail-meta metric`;let p=document.createElement(`div`);p.className=`detail-viewtoggles`;let m=document.createElement(`div`);m.className=`detail-stage`,m.append(l,p,d);let _=document.createElement(`div`);_.className=`detail-dock`;let y=document.createElement(`div`);y.className=`detail-toolrow`,y.addEventListener(`scroll`,ze,{passive:!0});let b=document.createElement(`div`);b.className=`detail-tools`,b.setAttribute(`role`,`group`),b.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let x=w();r.preview||b.append(x.el),y.append(b);let S=document.createElement(`div`);S.className=`detail-toolrow detail-actionrow`,S.addEventListener(`scroll`,ze,{passive:!0});let T=r.preview?b:document.createElement(`div`);r.preview||(T.className=`detail-tools detail-actions`,T.setAttribute(`role`,`group`),T.setAttribute(`aria-label`,`Map actions`),S.append(T));let E={xform:Qe(`xform`,`detail-xform`),topo:Qe(`topo`),groups:Qe(`groups`,`detail-groups`),mesh:Qe(`mesh`)},D=null,k=null,j=document.createElement(`div`);j.className=`detail-panelregion`,j.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),r.preview||_.append(j),_.append(y),r.preview||_.append(S);let M=document.createElement(`div`);M.className=`detail-controls`,M.append(_),c.append(m,M);let N=!1,P=!1,F=null,re,I=null,L=null,R=null,z=!1,B=.5,V={...Xe},H=null,ve=null,xe=``,U=null,Se=null,W=null,G=!1,Ce={coincident:!1,edges:!1,chords:!1},K=null,q=0,we=()=>{let e=K?.stages??[];F?.setStage(q>0?e[q-1]??null:null)},Te=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Ee=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(s(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},J=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(s(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},De=(e,t,n)=>{let r=E[e],i=J(t,n,t=>{let n=D===e?null:e;Be(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Oe=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),o(t)},{capture:!0}),e),ke=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(s(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Ae=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Y=()=>{if(!ve)return;let e=Ae(L);ve.disabled=e===`none`||e===xe},je=()=>{U&&(U.disabled=!N)};async function Me(){if(r.preview)return Ne();let i=await v.get(n);if(P)return;if(!i){M.hidden=!0,c.replaceChildren(ne(`Map not found.`));return}I=i,a.textContent=I.name||`Map`,a.title=a.textContent,e.setSelectedMap(n);let o=I.map;F=new te(l,o),F.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,F.setTrajectory(o.trajectory??null),F.setMesh(I.mesh??null),F.start(),d.textContent=`${o.ledCount} LEDs · rms ${(I.rmsReprojPx||0).toFixed(1)} px · ${new Date(I.updatedAt).toLocaleDateString()}`,p.append(Ee(`grid`,`Grid`,F.showGrid,e=>Fe(`showGrid`,e)),Ee(`triad`,`World triad`,F.showTriad,e=>Fe(`showTriad`,e)),Ee(`camera-path`,`Camera path`,!1,e=>{F&&(F.showTrajectory=e)})),E.mesh.content.append(be(n,I.mesh??null,e=>F?.setMesh(e))),H=Pe({mapId:n,map:()=>I.map,topology:()=>L??I?.topology??null,view:()=>F,screenEl:c,stage:m,initial:I.groups??null,onLayout:()=>Le()}),E.groups.content.append(H.el),b.append(De(`xform`,`move`,`Transform`),De(`topo`,`tree`,`Topology`),De(`groups`,`groups`,`Groups`),De(`mesh`,`cube`,`Digital twin`)),T.append(J(`download`,`Export`,()=>{I&&Ie(I,L??I.topology??null)}),J(`map-to-device`,`Push`,()=>void ct()));let s=I.map.leds.length===0;T.append(Oe(J(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),s?`This map has no solved LEDs to register a new scan to.`:null)),ce()&&T.append(Oe(J(`alert`,`Bundle`,()=>void st()),I.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),X(T,I.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(ee(n))),I.topology&&I.topology.segments.length>0&&(L=u(I.topology),F.setTopology(L)),xe=Ae(I.topology??null),it(),r.topologyOpen?Be(`topo`):r.groupsOpen&&Be(`groups`)}function Ne(){if(I=oe(),I===null){M.hidden=!0,c.replaceChildren(ne(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=I.map;F=new te(l,n),F.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,F.setTrajectory(n.trajectory??null),F.start();let r=ie.lastPulled()?.info;d.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),p.append(Ee(`grid`,`Grid`,F.showGrid,e=>Fe(`showGrid`,e)),Ee(`triad`,`World triad`,F.showTriad,e=>Fe(`showTriad`,e))),I.topology&&I.topology.segments.length>0&&(L=u(I.topology),F.setTopology(L));let i=document.createElement(`p`);i.className=`detail-preview-note`,i.textContent=`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=h({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let n=e.client;if(!n?.isConnected){o(`No device connected`,{error:!0}),a.disabled=!1;return}ie.save(n).then(e=>{o(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{a.disabled=!1,o(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});b.append(J(`download`,`Export`,()=>{I&&Ie(I,L??null)})),X(b,`Calibrate`,()=>void ae(e=>t.navigate(e))),M.prepend(ne(i,a))}function X(t,n,r){if(P)return;let i=J(`camera`,n,r);i.disabled=!0,i.classList.add(`k-fade-disabled`);let a=null,o,s=0;function c(){let n=e.client,r=n?.isConnected&&C(n.welcome)?n:null,c=r?.welcome?.sessionId;if(r===a&&c===o)return;a=r,o=c;let l=++s,u=e=>{e!==void 0&&(i.disabled=e!==`ready`,e===`none`?i.remove():i.parentNode||t.append(i))};if(i.disabled=!0,!r){i.remove();return}let d=g(r);d===void 0&&i.remove(),u(d),O(r).then(e=>{l===s&&u(e)})}let l=e.subscribe(c);re=()=>{s++,l()},c()}function Fe(e,t){F&&(F[e]=t)}let Ie=async(e,t)=>{let r=(await v.get(n).catch(()=>void 0))?.groups??e.groups??null;Ye({name:e.name,map:e.map,topology:t,groups:r})};function Le(){let e=D?E[D].content.offsetHeight:0;j.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Re(){x.position(D?E[D].tool:null)}function ze(){for(let[e,t]of[[y,b],[S,T]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Be(e){let t=D?E[D]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),D=e,e===`xform`&&!Ve&&($e(),Ve=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),c.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?H?.activate():H?.deactivate(),Le(),Re(),e===`topo`&&L===null&&at()}let Ve=!1;function Z(){N=!0,Y(),je()}function He(e){if(I===null)return;let t=he(I.map,L??void 0,e);I.map=t.map,t.topology&&(L=t.topology),F?.update(I.map),L&&F?.setTopology(L),Z()}function Ue(e){if(I===null)return;let t=We(),n=I.map,r=L??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=he(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(I.map=n,r&&(L=r),F?.update(I.map),L&&F?.setTopology(L),Z())}function We(){let e=I?de(I.map):null;return e?e.centroid:[0,0,0]}function Ge(){if(I===null)return;let e=me(I.map,L??void 0);I.map=e.map,e.topology&&(L=e.topology),F?.update(I.map),L&&F?.setTopology(L),Z(),o(`Centered on origin`)}function Ke(){if(I===null)return;let e=fe(I.map,L??void 0);I.map=e.map,e.topology&&(L=e.topology),F?.update(I.map),L&&F?.setTopology(L),Z(),o(`Scaled to unit box`)}async function qe(){let e=await v.get(n);e&&(I=e,L=e.topology&&e.topology.segments.length>0?e.topology:null,F?.update(I.map),F?.setTopology(L),N=!1,Y(),je(),o(`Reverted edits`))}async function Je(){I===null||!N||(await v.setMap(n,I.map,L??void 0),N=!1,je(),xe=Ae(L),Y(),o(`Transform saved`))}function $e(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=h({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>He({translate:e})),n=e(`Rotate`,0,e=>Ue(e)),r=e(`Scale`,1,e=>He({scale:e,pivot:We()}));U=J(`save`,`Save`,()=>void Je());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(J(`center`,`Center`,Ge),J(`autoscale`,`Autoscale`,Ke),J(`reset`,`Reset`,()=>void qe()),U),E.xform.content.append(t,n,r,i),je()}let et=document.createElement(`div`);et.className=`topo-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-progress`,tt.style.display=`none`;let Q=document.createElement(`div`);Q.className=`topo-debug-summary metric`;let $=document.createElement(`div`);$.className=`topo-debug-hint`,$.style.display=`none`,$.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!G){Q.textContent=``,Q.classList.remove(`topo-debug-summary--warn`),$.style.display=`none`,nt.innerHTML=``;return}if(K===null){Q.textContent=`Diagnostics on — extracting…`,Q.classList.remove(`topo-debug-summary--warn`),$.style.display=`none`,nt.innerHTML=``;return}let e=K;Q.textContent=ye(e),Q.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),$.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${_e(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=E.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,et);let n=i({label:`Cleanup`,min:0,max:1,step:.02,value:B,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{B=e,at()}});e.append(n.el),Se=n.el,W=n.input;let r=ke(`Fine-tune`,z),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=z?``:`none`;let o=()=>{Se?.classList.toggle(`k-slider--disabled`,z),W&&(W.disabled=z)};o(),r.addEventListener(`click`,()=>{z=!z,a.style.display=z?``:`none`,r.classList.toggle(`topo-disclosure--open`,z),r.setAttribute(`aria-expanded`,String(z)),o()});let s=(e,t,n,r,o)=>{a.append(i({label:t,min:n,max:r,step:o,value:V[e],format:e=>o>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{V[e]=t,at(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(r,a,tt);let c=ke(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Te(e,!1,e=>{Ce[t]=e,F?.setDebugOverlay(K,Ce)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:K?.stages[e-1]?.name??p[e-1]??`stage ${e}`,g=i({label:`Stage`,min:0,max:p.length,step:1,value:q,format:m,onInput:e=>{q=e,we()}});g.el.classList.add(`topo-debug-stage`);let _=()=>{d.classList.toggle(`topo-debug-layers--off`,!G),g.el.classList.toggle(`topo-debug-layers--off`,!G)};_();let v=Te(`Diagnostics`,G,e=>{G=e,_(),e?at():(K=null,q=0,g.input.value=`0`,g.setValueText(m(0)),F?.setStage(null),F?.setDebugOverlay(null,Ce),rt())});u.append(v,d,g.el,Q,$,nt),e.append(c,u),rt(),ve=h({label:`Save`,icon:`save`,onClick:()=>void ot()});let y=document.createElement(`div`);y.className=`topo-btns`,y.append(ve),e.append(y),Y()}async function at(e=!1){if(I===null||F===null)return;let t=I.map,n=e||z?{...V}:Ze(B,V);G&&(n.debug=!0),R?.abort();let r=new AbortController;R=r;let i=window.setTimeout(()=>{R===r&&(tt.style.display=``)},300);try{let e=await A(t,n,{signal:r.signal,onProgress:e=>tt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,L=u(e),F.setTopology(L),K=G?e.debug??null:null,F.setDebugOverlay(K,Ce),we(),rt(),Y();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);et.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||o(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{R===r&&(R=null,clearTimeout(i),tt.style.display=`none`)}}async function ot(){if(L===null||L.segments.length===0){o(`No topology to save`,{error:!0});return}await v.setTopology(n,L),I&&(I.topology=L),xe=Ae(L),Y(),o(`Topology saved`)}async function st(){if(!I)return;let e=await v.getObservations(n);if(!e){o(`This map kept no capture data`,{error:!0});return}let t=le({name:I.name,map:I.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:f.version??null,gitCommit:f.gitCommit,gitDirty:f.gitDirty},solver:{version:null,wasmSha256:null},device:se()}),r=await ue.save(t);o(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function ct(){let t=e.client;if(t===null||!t.isConnected){o(`No device connected`,{error:!0}),ge();return}if(I!==null)try{await t.submitMap(I.map),L&&L.segments.length>0&&await t.submitTopology(L);let e=(await v.get(n))?.groups??null,r=pe();e&&e.groups.length>0&&r.supported(t)?(await r.send(t,{...e,mapId:I.map.mapId},I.map.ledCount),o(`Sent to device with ${e.groups.length} LED group${e.groups.length===1?``:`s`}`)):o(`Sent to device`)}catch(e){o(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:c,title:a,details:M,onMount:()=>{k=new ResizeObserver(()=>{ze(),D&&(Le(),Re())}),k.observe(y),k.observe(b),r.preview||(k.observe(S),k.observe(T)),Me()},onUnmount:()=>{P=!0,k?.disconnect(),re?.(),R?.abort(),H?.dispose(),F?.stop(),F=null}}}export{$e as MapDetailScreen};