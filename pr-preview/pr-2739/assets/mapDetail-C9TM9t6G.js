import{$i as e,$l as t,Af as n,An as r,Bn as i,En as a,Fn as o,Gi as s,Gl as c,Hi as l,In as u,It as d,J as f,Ki as p,Kl as m,Ln as h,Lt as g,Mn as _,Mr as v,Nn as y,On as b,Pn as x,Qn as S,Qo as C,Rn as ee,Vn as w,Wi as T,Xi as E,Yi as D,Zi as O,Zl as k,au as A,cu as j,fu as M,hr as N,jn as P,kn as F,nu as I,q as L,ql as R,zn as z}from"./app-startup-ChP_ds36.js";import{a as B,c as V,i as te,l as ne,n as re,o as ie,r as H,s as ae,t as U}from"./ledGroups-DAPETH7V.js";import{o as oe,r as se,s as ce}from"./deviceMapCard-DS3THYyg.js";import{a as le,m as ue,p as de,t as fe}from"./debugMode-uuR3Um9i.js";import{t as W}from"./saveFile-CHdo0iew.js";import{n as G,t as pe}from"./mapNotOnLamp-BuhTeJIa.js";import{a as me,i as he,n as ge,o as _e,s as ve}from"./groupDevice-CrllzvTq.js";import{r as ye}from"./deviceSheet-B19cykO_.js";function be(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function xe(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Se(e){let t=e.coincident.length,n=xe(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${be(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function Ce(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let l=document.createElement(`input`);l.type=`file`,l.accept=`.obj,.stl`,l.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),i.append(o,s,l,u,d);let f=()=>{n(r),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!r){d.textContent=`No mesh attached`;return}d.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,f())}),t.append(i),u.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,f())}),t.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,u.append(t,o),o.append(c({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,p(),f())}}),c({label:`Save mesh`,onClick:()=>{a.setMesh(e,r).then(()=>{d.textContent=`Mesh saved`}).catch(e=>j(String(e),{error:!0}))}}),c({label:`Remove mesh`,variant:`danger`,onClick:()=>{a.setMesh(e,null).then(()=>{r=null,n(null),p()}).catch(e=>j(String(e),{error:!0}))}}))}return l.addEventListener(`change`,()=>{let e=l.files?.[0];if(e){if(e.size>20*1024*1024){j(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),l.value=``;return}e.arrayBuffer().then(t=>{r=N(new Uint8Array(t),e.name),p(),f()}).catch(e=>j(String(e),{error:!0})).finally(()=>{l.value=``})}}),p(),i}var K=!1;function q(){if(K||typeof document>`u`)return;K=!0;let e=document.createElement(`style`);e.textContent=we,document.head.appendChild(e)}var we=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Te=Array.from({length:12},(e,t)=>U(t));function Ee(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(o(n,r))return`A group can't go inside itself.`;if(z(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=z(e.groups,r,n);return De({...e,groups:i},t,n)}return F(e.groups).includes(n)?`There's already a group called '${n}'.`:De({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function De(e,t,n){let r=ne(e,Math.max(1,t)).filter(e=>(e.path===void 0||o(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Oe(e){q();let n=!1,r=t(e.title,{onClose:()=>{n||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let s=document.createElement(`span`);s.textContent=`Name`;let l=document.createElement(`input`);l.type=`text`,l.autocomplete=`off`,l.spellcheck=!1,l.placeholder=`e.g. Tip 3`,l.value=e.initialName??``;let u=document.createElement(`div`);u.className=`gsheet-slug`;let d=document.createElement(`div`);d.className=`gsheet-err`,d.setAttribute(`role`,`alert`),a.append(s,l,u,d);let p=document.createElement(`label`);p.className=`gsheet-field`;let m=document.createElement(`span`);m.textContent=`Inside`;let h=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,h.append(g);for(let t of F(e.doc.groups)){if(e.moving!==void 0&&o(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,h.append(n)}h.value=e.initialParent??``,p.append(m,h),i.append(a,p);let _=e.initialColor??Te[0],v=null;e.showColor!==!1&&(v=ke(_,e=>_=e).el,i.append(v));let y=c({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(c({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,r.close(),e.onBack?.()}})),i.append(b),r.body.append(i);let x=()=>{let e=V(l.value);return h.value?e?`${h.value}.${e}`:`${h.value}.`:e},S=()=>{let t=x(),n=l.value.trim()!==``;u.textContent=n?`Saved as ${t}`:``;let r=n?Ee(e.doc,e.ledCount,t,e.moving):null;d.textContent=r??``,l.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return l.addEventListener(`input`,S),h.addEventListener(`change`,S),l.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let t=x();Ee(e.doc,e.ledCount,t,e.moving)===null&&(n=!0,r.close(),e.onConfirm(t,_))}),S(),f()||requestAnimationFrame(()=>l.focus()),{close:r.close}}function ke(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Te){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=L({value:l(a),title:`Group colour`,display:S,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function Y(e,n,r){q();let i=t(e),a=document.createElement(`div`);a.className=`gsheet`;let o=n;a.append(ke(n,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(c({label:`Use this colour`,block:!0,onClick:()=>{i.close(),r(o)}})),a.append(s),i.body.append(a)}function Ae(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(e,n,r,i,a=Ae(e,n,r)){q();let o=t(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let l=document.createElement(`p`);l.className=`gsheet-msg`,l.style.margin=`0`,l.textContent=a;let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(c({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(l,u,d),o.body.append(s)}function je(e,n,r){q();let i=t(n?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let l=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),s.append(r),a},u=l(`From LED`,0),d=l(`To LED`,Math.max(0,e-1)),f=document.createElement(`div`);f.className=`gsheet-btns`,f.append(c({label:n?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),r(Number(u.value),Number(d.value))}})),a.append(o,s,f),i.body.append(a)}function Me(e,n,r){q();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(M(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(f()){let r=t(e),a=document.createElement(`div`);a.className=`gsheet gmenu-list`,a.style.gap=`var(--sp-2)`;for(let e of n){let t=i(e,r.close);t.style.minHeight=`48px`,a.append(t)}r.body.append(a);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,e);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of n)a.append(i(e,s));document.body.append(a);let c=r.getBoundingClientRect(),l=a.offsetWidth,u=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,a.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function Ne(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Pe(e){q();let n=t(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=y(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Ne(a),l=[`add`,`rem`,`chg`],u=[a.added.length,a.removed.length,a.changed.length],d=0;if(u.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=l[t],n.textContent=s[d++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=c({label:`Send`,icon:`map-to-device`,block:!0}),h=c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),r.append(i,o,f,p,g),n.body.append(r)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Fe(e){q();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),a=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(M(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(M(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},y=document.createElement(`div`);y.className=`gsel-row gsel-tools`;let b=new Map;for(let e of Z){let t=v(e.label,e.icon,()=>L(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),b.set(e.id,t),y.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,z()}),n},E=T(`Add`,!1),D=T(`Remove`,!0);C.append(E,D);let O=v(`Invert`,`invert`,()=>{n=x(n,t),z()});O.title=`Invert (I)`;let k=v(`Clear`,`eraser`,()=>{n=new Set,z()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...n].sort((e,t)=>e-t);te(),e.onNext(t)}),S.append(C,O,k,A);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(M(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{c=!c,z()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),_.append(y,S,N),u.append(d,_);function L(t){if(t===`segment`&&l.length===0){j(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){je(e.map.ledCount,s,(t,i)=>{n=r(n,ee(t,i,e.map.ledCount),s?`remove`:`add`),z()});return}o=t,z()}let R=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;n=r(n,w(l,t),s?`remove`:`add`)}else n=t===`toggle`?r(n,e,`toggle`):r(n,e,s||t===`remove`?`remove`:`add`);z()};function z(){for(let[e,t]of b){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!s)),D.setAttribute(`aria-checked`,String(s)),P.setAttribute(`aria-pressed`,String(c)),P.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,R),e.view.selectionNearestSide=c,e.view.setSelectedLeds(n),e.view.setLockedLeds(a.size?a:null);let r=n.size,l=i(n);g.textContent=`${r} LED${r===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&r===0}let B=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ne();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)O.click();else{let e=Z.find(e=>e.key===n);e&&L(e.id)}},V=!0;function te(){V&&(V=!1,document.removeEventListener(`keydown`,B),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function ne(){te(),e.onCancel()}return f.addEventListener(`click`,ne),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,B),z(),{close:te,ids:()=>[...n].sort((e,t)=>e-t),el:u}}function Ie(e,t,n=F(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return U(i<0?0:i)}function Le(e,t,n,r){let i=F(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Ie(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=H(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Ie(e,r,i)),a.set(r,o)),o})}var Q=e=>JSON.stringify(B(e).groups);function Re(t){q();let n=()=>t.map().ledCount,r=t.initial?{mapId:t.map().mapId,groups:t.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:t.map().mapId,groups:[]},o=r,s=Q(r),l=ae(r,n()),d=null,f=!1,p=null,m=null,g=document.createElement(`div`);g.className=`grp-panel`;let y=document.createElement(`div`);y.className=`grp-head`;let b=document.createElement(`div`),x=document.createElement(`div`);x.className=`grp-head-title`,x.textContent=`Groups`;let S=document.createElement(`div`);S.className=`grp-head-meta`,b.append(x,S);let ee=k(`more`,{title:`More`,onClick:()=>Me(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ne();if(r.groups.length===0)return;let t=F(r.groups).length;X(``,0,e,()=>L({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],ee)});y.append(b,ee);let w=document.createElement(`div`);w.className=`grp-banner`,w.style.display=`none`;let T=document.createElement(`ul`);T.className=`grp-tree`,T.setAttribute(`aria-label`,`LED groups`);let E=document.createElement(`div`);E.className=`grp-empty`;let O=document.createElement(`div`);O.className=`grp-footer`;let A=c({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ce()}),M=c({label:`Save`,icon:`save`,onClick:()=>void pe()});O.append(A,M);let N=c({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});N.classList.add(`grp-send`),N.style.display=`none`;let I=document.createElement(`p`);I.className=`gsheet-note`,I.style.display=`none`,g.append(y,w,T,E,O,N,I);function L(e,t=!0){r=e,l=ae(r,n()),(!t||d!==null&&!l.byPath.has(d))&&(d=null),V()}function R(){let e=t.view();if(e){if(!f){e.setGroupColors(null);return}e.setGroupColors(Le(r,l,t.map(),d))}}function V(){let e=F(r.groups);S.textContent=r.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${ne()} of ${n()} LEDs grouped`,T.innerHTML=``;for(let t of e)T.append(H(t,e));if(T.style.display=e.length?``:`none`,E.style.display=e.length?`none`:``,!e.length){E.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,E.append(e)}M.disabled=Q(r)===s,R(),t.onLayout()}function ne(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function H(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(d===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(_(e))),n.dataset.path=e;let a=r.groups.find(t=>t.path===e),o=l.byPath.get(e),s=o?o.members.length:0,c=a?ie(a.ranges):[],f=o?o.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=J(Ie(r,e,t)),p.append(m),p.addEventListener(`click`,()=>fe(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(d===e));let g=document.createElement(`span`);g.className=`grp-name`+(a?``:` grp-name--implicit`),g.textContent=u(e);let v=document.createElement(`span`);v.className=`grp-count`;let y=i(c);v.textContent=`${s} LED${s===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(y>1?` · ${y} runs`:``),h.append(g,v),h.addEventListener(`click`,()=>{d=d===e?null:e,V()});let b=k(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>Me(e,oe(e),b)),n.append(p,h,b),n}function oe(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ue(e)},{label:`Rename`,icon:`tag`,onClick:()=>de(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ce(e)},{label:`Move under…`,icon:`folder`,onClick:()=>de(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>fe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>W(e)}]}function se(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function ce(e=``){G({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>le(t,e)})}function le(e,t){let i=F(r.groups);Oe({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:n(),initialParent:t,initialColor:U(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>G({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>le(e,t)}),onConfirm:(t,n)=>{let i=te({...r,groups:[...r.groups,{path:t,ranges:re(e),color:n}]});d=t,L(i),j(`Group '${t}' created: ${e.length} LEDs`)}})}function ue(e){let t=r.groups.find(t=>t.path===e),n=t?ie(t.ranges):[],i=new Set(n),a=l.byPath.get(e)?.members??new Uint32Array;G({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{L({...r,groups:se(e,{ranges:re(t)})}),d=e,V()}})}function de(e,t){Oe({title:t,doc:r,ledCount:n(),initialName:u(e),initialParent:h(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=z(r.groups,e,t);n!==null&&(d!==null&&(d===e||d.startsWith(e+`.`))&&(d=t+d.slice(e.length)),L({...r,groups:n}))}})}function fe(e){Y(`Colour of ${e}`,Ie(r,e),t=>L({...r,groups:se(e,{color:t})}))}function W(e){let t=F(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,t,l.byPath.get(e)?.members.length??0,()=>{L({...r,groups:P(r.groups,e)},!1),j(`Deleted '${e}'`)})}function G(e){let n=t.view();if(!n)return;p?.close();let r=d;d=null,R(),p=Fe({screenEl:t.screenEl,stage:t.stage,view:n,map:t.map(),topology:t.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{p=null,e.onNext(t)},onCancel:()=>{p=null,d=r,V()}})}async function pe(){let e=B({...r,mapId:t.map().mapId});await a.setGroups(t.mapId,e.groups.length?e:null),o=e,s=Q(r),V(),j(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let me=ge();function he(){let i=v.client;if(!i?.isConnected){j(`No device connected`,{error:!0});return}if(e(t.map())){j(D,{error:!0});return}let a=B({...r,mapId:t.map().mapId});if(m&&m.mapId!==a.mapId){j(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Pe({deviceName:i.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:a,send:async()=>{Q(r)!==s&&await pe();let e=await me.send(i,a,n());return m=await me.read(i).catch(()=>m),ve(),e}})}function _e(){let e=v.client;if(N.style.display=`none`,I.style.display=`none`,!e?.isConnected){m=null,ve();return}if(!me.supported(e)){I.style.display=``,I.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,t.onLayout();return}N.style.display=``,me.read(e).then(e=>{m=e,ve()}).catch(()=>{m=null,ve()}),t.onLayout()}function ve(){w.innerHTML=``;let e=B({...o,mapId:t.map().mapId}),n=e.groups.length?C(e):0,r=m!==null&&m.mapId===e.mapId&&m.groupsHash!==n;if(w.style.display=r?``:`none`,r&&m){let n=m,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(c({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=v.client;e?.isConnected&&me.pull(e).then(async e=>{m=e,L({mapId:t.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await pe(),ve()}).catch(e=>j(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),c({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),w.append(i,o)}t.onLayout()}return V(),{el:g,activate:()=>{f=!0,R(),_e()},deactivate:()=>{f=!1,d=null,p?.close(),p=null,V()},newGroup:()=>ce(),dirty:()=>Q(r)!==s,dispose:()=>{p?.close(),p=null}}}var ze=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Be(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ve(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function He(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Ue(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function We(e,t={}){let n=Be(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ge(t.groups??null,n),d=Ve(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=He(s[p-1],s[p])),f.push({index:p,xyz:Ue(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ge(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=ae(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function $(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ke(e,t={}){let n=[ze.join(`,`)];for(let r of We(e,t))n.push([r.index,$(r.xyz[0],5),$(r.xyz[1],5),$(r.xyz[2],5),+!!r.mapped,$(r.confidence,3),r.channel,r.channelIndex,r.segment,$(r.arclength,5),$(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function qe(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Je(e,t={}){let n=We(e,{...t,up:`y`}),r=Ve(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number($(e.xyz[0],5)),y:Number($(e.xyz[1],5)),z:Number($(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:qe(o)}};return JSON.stringify(c,null,2)}function Ye(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Xe=!1;function Ze(){if(Xe||typeof document>`u`)return;Xe=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Qe(e){let t=v.client;if(!t?.isConnected)return null;try{return Ve(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function $e(e){Ze();let{name:n,map:r,topology:i}=e,a=t(`Export map`,{desktop:`details`}),o=Be(r),s=null,l=`y`,u=()=>{let e=We(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=R({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=R({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{l=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let g=(e,t,r)=>{try{W(r(),Ye(n,e),t)}catch(e){j(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(c({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>Ke(r,{topology:i,channels:s,up:l,groups:e.groups??null}))}),c({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>Je(r,{name:n,topology:i,channels:s}))})),a.body.append(d,_),Qe(o).then(e=>{e&&(s=e,u())})}var et={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function tt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function nt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function rt(t,r,i={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let u=document.createElement(`div`);u.className=`screen screen--detail`;let f=document.createElement(`canvas`);f.className=`detail-canvas`,f.width=640,f.height=420;let h=document.createElement(`div`);h.className=`detail-meta metric`;let _=document.createElement(`div`);_.className=`detail-viewtoggles`;let y=document.createElement(`div`);y.className=`detail-stage`,y.append(f,_,h);let x=document.createElement(`div`);x.className=`detail-dock`;let S=document.createElement(`div`);S.className=`detail-toolrow`,S.addEventListener(`scroll`,qe,{passive:!0});let C=document.createElement(`div`);C.className=`detail-tools`,C.setAttribute(`role`,`group`),C.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let ee=A();i.preview||C.append(ee.el),S.append(C);let w=document.createElement(`div`);w.className=`detail-toolrow detail-actionrow`,w.addEventListener(`scroll`,qe,{passive:!0});let D=i.preview?C:document.createElement(`div`);i.preview||(D.className=`detail-tools detail-actions`,D.setAttribute(`role`,`group`),D.setAttribute(`aria-label`,`Map actions`),w.append(D));let k={xform:nt(`xform`,`detail-xform`),topo:nt(`topo`),groups:nt(`groups`,`detail-groups`),mesh:nt(`mesh`)},N=null,P=null,F=document.createElement(`div`);F.className=`detail-panelregion`,F.append(k.xform.el,k.topo.el,k.groups.el,k.mesh.el),i.preview||x.append(F),x.append(S),i.preview||x.append(w);let L=document.createElement(`div`);L.className=`detail-controls`,L.append(x);let R=document.createElement(`div`);R.className=`detail-unsent`,R.setAttribute(`role`,`status`),R.hidden=!0;let z=document.createElement(`p`),B=c({label:`Send again`,onClick:()=>void bt()});R.append(z,B),u.append(y,R,L);let V=!1,te=[],ne=null,re=!1,ie=!1,H=null,ae,U=null,W=null,xe=null,K=!1,q=.5,we={...et},J=null,Te=null,Ee=``,De=null,Oe=null,ke=null,Y=!1,Ae={coincident:!1,edges:!1,chords:!1},X=null,je=0,Me=()=>{let e=X?.stages??[];H?.setStage(je>0?e[je-1]??null:null)},Ne=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Pe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(M(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},Z=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(M(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Fe=(e,t,n)=>{let r=k[e],i=Z(t,n,t=>{let n=N===e?null:e;Je(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ie=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),j(t)},{capture:!0}),e),Le=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(M(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Q=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},ze=()=>{if(!Te)return;let e=Q(W);Te.disabled=e===`none`||e===Ee},Be=()=>{De&&(De.disabled=!re)};async function Ve(){if(i.preview)return He();let n=await a.get(r);if(ie)return;if(!n){L.hidden=!0,u.replaceChildren(m(`Map not found.`));return}U=n,yt(),o.textContent=U.name||`Map`,o.title=o.textContent,v.setSelectedMap(r);let s=U.map;H=new b(f,s),H.hintRightInset=()=>_.offsetWidth?_.offsetWidth+8:0,H.setTrajectory(s.trajectory??null),H.setMesh(U.mesh??null),H.start(),h.textContent=`${s.ledCount} LEDs · rms ${(U.rmsReprojPx||0).toFixed(1)} px · ${new Date(U.updatedAt).toLocaleDateString()}`+(e(s)?` · ${O}`:``),_.append(Pe(`grid`,`Grid`,H.showGrid,e=>We(`showGrid`,e)),Pe(`triad`,`World triad`,H.showTriad,e=>We(`showTriad`,e)),Pe(`camera-path`,`Camera path`,!1,e=>{H&&(H.showTrajectory=e)})),k.mesh.content.append(Ce(r,U.mesh??null,e=>H?.setMesh(e))),J=Re({mapId:r,map:()=>U.map,topology:()=>W??U?.topology??null,view:()=>H,screenEl:u,stage:y,initial:U.groups??null,onLayout:()=>$()}),k.groups.content.append(J.el),C.append(Fe(`xform`,`move`,`Transform`),Fe(`topo`,`tree`,`Topology`),Fe(`groups`,`groups`,`Groups`),Fe(`mesh`,`cube`,`Digital twin`)),D.append(Z(`download`,`Export`,()=>{U&&Ge(U,W??U.topology??null)}),Z(`map-to-device`,`Push`,()=>void bt()));let c=U.map.leds.length===0;D.append(Ie(Z(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(r)}`)),c?`This map has no solved LEDs to register a new scan to.`:null)),fe()&&D.append(Ie(Z(`alert`,`Bundle`,()=>void vt()),U.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ue(D,U.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(l(r))),U.topology&&U.topology.segments.length>0&&(W=g(U.topology),H.setTopology(W)),Ee=Q(U.topology??null),ht(),i.topologyOpen?Je(`topo`):i.groupsOpen&&Je(`groups`)}function He(){if(U=ce(),U===null){L.hidden=!0,u.replaceChildren(m(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=U.map;H=new b(f,n),H.hintRightInset=()=>_.offsetWidth?_.offsetWidth+8:0,H.setTrajectory(n.trajectory??null),H.start();let r=oe.lastPulled()?.info;h.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),_.append(Pe(`grid`,`Grid`,H.showGrid,e=>We(`showGrid`,e)),Pe(`triad`,`World triad`,H.showTriad,e=>We(`showTriad`,e))),U.topology&&U.topology.segments.length>0&&(W=g(U.topology),H.setTopology(W));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=e(n);i.textContent=a?O:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=c({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let e=v.client;if(!e?.isConnected){j(`No device connected`,{error:!0}),o.disabled=!1;return}oe.save(e).then(e=>{j(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{o.disabled=!1,j(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(C.append(Z(`download`,`Export`,()=>{U&&Ge(U,W??null)})),a){L.prepend(m(i));return}Ue(C,`Calibrate`,()=>void se(e=>t.navigate(e))),L.prepend(m(i,o))}function Ue(e,t,n){if(ie)return;let r=Z(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function c(){let t=v.client,n=t?.isConnected&&s(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===a)return;i=n,a=c;let l=++o,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=p(n);d===void 0&&r.remove(),u(d),T(n).then(e=>{l===o&&u(e)})}let l=v.subscribe(c);ae=()=>{o++,l()},c()}function We(e,t){H&&(H[e]=t)}let Ge=async(e,t)=>{let n=(await a.get(r).catch(()=>void 0))?.groups??e.groups??null;$e({name:e.name,map:e.map,topology:t,groups:n})};function $(){let e=N?k[N].content.offsetHeight:0;F.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Ke(){ee.position(N?k[N].tool:null)}function qe(){for(let[e,t]of[[S,C],[w,D]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Je(e){let t=N?k[N]:null,n=e?k[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),N=e,e===`xform`&&!Ye&&(ct(),Ye=!0);for(let e of Object.values(k)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&P?.unobserve(t.content),n&&P?.observe(n.content),u.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?J?.activate():J?.deactivate(),$(),Ke(),e===`topo`&&W===null&&gt()}let Ye=!1;function Xe(){re=!0,ze(),Be()}function Ze(e){if(U===null)return;let t=ve(U.map,W??void 0,e);U.map=t.map,t.topology&&(W=t.topology),H?.update(U.map),W&&H?.setTopology(W),Xe()}function Qe(e){if(U===null)return;let t=rt(),n=U.map,r=W??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ve(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(U.map=n,r&&(W=r),H?.update(U.map),W&&H?.setTopology(W),Xe())}function rt(){let e=U?me(U.map):null;return e?e.centroid:[0,0,0]}function it(){if(U===null)return;let e=_e(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),H?.update(U.map),W&&H?.setTopology(W),Xe(),j(`Centered on origin`)}function at(){if(U===null)return;let e=he(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),H?.update(U.map),W&&H?.setTopology(W),Xe(),j(`Scaled to unit box`)}async function ot(){let e=await a.get(r);e&&(U=e,W=e.topology&&e.topology.segments.length>0?e.topology:null,H?.update(U.map),H?.setTopology(W),re=!1,ze(),Be(),j(`Reverted edits`))}async function st(){U===null||!re||(await a.setMap(r,U.map,W??void 0),re=!1,Be(),Ee=Q(W),ze(),j(`Transform saved`))}function ct(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=c({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ze({translate:e})),n=e(`Rotate`,0,e=>Qe(e)),r=e(`Scale`,1,e=>Ze({scale:e,pivot:rt()}));De=Z(`save`,`Save`,()=>void st());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Z(`center`,`Center`,it),Z(`autoscale`,`Autoscale`,at),Z(`reset`,`Reset`,()=>void ot()),De),k.xform.content.append(t,n,r,i),Be()}let lt=document.createElement(`div`);lt.className=`topo-summary metric`;let ut=document.createElement(`div`);ut.className=`topo-progress`,ut.style.display=`none`;let dt=document.createElement(`div`);dt.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!Y){dt.textContent=``,dt.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(X===null){dt.textContent=`Diagnostics on — extracting…`,dt.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=X;dt.textContent=Se(e),dt.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${be(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=k.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,lt);let n=I({label:`Cleanup`,min:0,max:1,step:.02,value:q,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{q=e,gt()}});e.append(n.el),Oe=n.el,ke=n.input;let r=Le(`Fine-tune`,K),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=K?``:`none`;let a=()=>{Oe?.classList.toggle(`k-slider--disabled`,K),ke&&(ke.disabled=K)};a(),r.addEventListener(`click`,()=>{K=!K,i.style.display=K?``:`none`,r.classList.toggle(`topo-disclosure--open`,K),r.setAttribute(`aria-expanded`,String(K)),a()});let o=(e,t,n,r,a)=>{i.append(I({label:t,min:n,max:r,step:a,value:we[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{we[e]=t,gt(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,ut);let s=Le(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,s.classList.toggle(`topo-disclosure--open`,l),s.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ne(e,!1,e=>{Ae[t]=e,H?.setDebugOverlay(X,Ae)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:X?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=I({label:`Stage`,min:0,max:p.length,step:1,value:je,format:m,onInput:e=>{je=e,Me()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!Y),h.el.classList.toggle(`topo-debug-layers--off`,!Y)};g();let _=Ne(`Diagnostics`,Y,e=>{Y=e,g(),e?gt():(X=null,je=0,h.input.value=`0`,h.setValueText(m(0)),H?.setStage(null),H?.setDebugOverlay(null,Ae),mt())});u.append(_,d,h.el,dt,ft,pt),e.append(s,u),mt(),Te=c({label:`Save`,icon:`save`,onClick:()=>void _t()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(Te),e.append(v),ze()}async function gt(e=!1){if(U===null||H===null)return;let t=U.map,n=e||K?{...we}:tt(q,we);Y&&(n.debug=!0),xe?.abort();let r=new AbortController;xe=r;let i=window.setTimeout(()=>{xe===r&&(ut.style.display=``)},300);try{let e=await d(t,n,{signal:r.signal,onProgress:e=>ut.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,W=g(e),H.setTopology(W),X=Y?e.debug??null:null,H.setDebugOverlay(X,Ae),Me(),mt(),ze();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);lt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||j(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{xe===r&&(xe=null,clearTimeout(i),ut.style.display=`none`)}}async function _t(){if(W===null||W.segments.length===0){j(`No topology to save`,{error:!0});return}await a.setTopology(r,W),U&&(U.topology=W),Ee=Q(W),ze(),j(`Topology saved`)}async function vt(){if(!U)return;let e=await a.getObservations(r);if(!e){j(`This map kept no capture data`,{error:!0});return}let t=de({name:U.name,map:U.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:n.version??null,gitCommit:n.gitCommit,gitDirty:n.gitDirty},solver:{version:null,wasmSha256:null},device:ue()}),i=await le.save(t);j(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}function yt(){if(ie)return;let e=i.preview||U===null?null:G.get(r);if(R.hidden=e===null,B.disabled=V,e===null)return;let t=V?`Sending the map to the lamp…`:`${pe} ${e.reason}`;z.textContent!==t&&(z.textContent=t);let n=v.client;!e.maybeThere||V||!n?.isConnected||ne===n.welcome||(ne=n.welcome,oe.probe(n).then(e=>{!ie&&`info`in e&&e.info.mapId===U?.map.mapId&&G.clear(r)}))}async function bt(){if(V)return;let t=v.client;if(t===null||!t.isConnected){j(`No device connected`,{error:!0}),ye();return}if(U!==null){if(e(U.map)){j(E,{error:!0,ms:9e3});return}V=!0,yt();try{let e=await G.trySend(t,U.map,G.get(r)?.maybeThere);if(G.record(r,e),e!==null)return;W&&W.segments.length>0&&await t.submitTopology(W);let n=(await a.get(r))?.groups??null,i=ge();n&&n.groups.length>0&&i.supported(t)?(await i.send(t,{...n,mapId:U.map.mapId},U.map.ledCount),j(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):j(`Sent to device`)}catch(e){j(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V=!1,yt()}}}return{el:u,title:o,details:L,onMount:()=>{P=new ResizeObserver(()=>{qe(),N&&($(),Ke())}),P.observe(S),P.observe(C),i.preview||(P.observe(w),P.observe(D)),i.preview||(te=[G.subscribe(yt),v.subscribe(yt)]),Ve()},onUnmount:()=>{ie=!0;for(let e of te)e();P?.disconnect(),ae?.(),xe?.abort(),J?.dispose(),H?.stop(),H=null}}}export{rt as MapDetailScreen};