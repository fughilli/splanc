import{$i as e,$n as t,An as n,Bn as r,Dn as i,Fn as a,Gi as o,Hn as s,In as c,J as l,Ji as u,Jl as d,Ln as f,Lt as p,Mn as m,Nf as h,Nn as g,Nr as _,Pn as v,Qi as y,Rn as b,Rt as x,Vn as S,Xl as C,Yi as ee,Yl as w,au as te,cu as T,du as E,ea as D,eu as O,gr as k,hu as A,jn as j,kn as M,na as ne,nu as N,q as P,qi as F,ts as I,zn as re}from"./app-startup-BRgpVsVV.js";import{a as L,c as R,i as ie,l as ae,n as oe,o as se,r as z,s as ce,t as B}from"./ledGroups-DAPETH7V.js";import{o as le,r as ue,s as de}from"./deviceMapCard-DBWNBp5u.js";import{a as fe,m as pe,p as me,t as he}from"./debugMode-CWS-N7ho.js";import{t as V}from"./saveFile-CHdo0iew.js";import{n as H,t as ge}from"./mapNotOnLamp-BXe5staU.js";import{a as _e,i as ve,n as ye,o as be,s as U}from"./groupDevice-CaZeAngZ.js";import{r as xe}from"./deviceSheet-CEVMY07I.js";function Se(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function W(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Ce(e){let t=e.coincident.length,n=W(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${Se(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function we(e,t,n){let r=t?structuredClone(t):null,a=document.createElement(`div`);a.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),a.append(o,s,c,l,u);let f=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function p(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,f())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=r.visible,t.append(a,` Show mesh`),a.addEventListener(`change`,()=>{r&&(r.visible=a.checked,f())}),t.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,l.append(t,o),o.append(d({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,p(),f())}}),d({label:`Save mesh`,onClick:()=>{i.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>E(String(e),{error:!0}))}}),d({label:`Remove mesh`,variant:`danger`,onClick:()=>{i.setMesh(e,null).then(()=>{r=null,n(null),p()}).catch(e=>E(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){E(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{r=k(new Uint8Array(t),e.name),p(),f()}).catch(e=>E(String(e),{error:!0})).finally(()=>{c.value=``})}}),p(),a}var G=!1;function K(){if(G||typeof document>`u`)return;G=!0;let e=document.createElement(`style`);e.textContent=Te,document.head.appendChild(e)}var Te=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ee=Array.from({length:12},(e,t)=>B(t));function De(e,t,i,a){if(i===``||i.endsWith(`.`))return`Type a name.`;if(a!==void 0){if(i===a)return null;if(c(i,a))return`A group can't go inside itself.`;if(r(e.groups,a,i)===null)return`There's already a group called '${i}'.`;let n=r(e.groups,a,i);return Oe({...e,groups:n},t,i)}return n(e.groups).includes(i)?`There's already a group called '${i}'.`:Oe({...e,groups:[...e.groups,{path:i,ranges:[0,1]}]},t,i)}function Oe(e,t,n){let r=ae(e,Math.max(1,t)).filter(e=>(e.path===void 0||c(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function ke(e){K();let t=!1,r=N(e.title,{onClose:()=>{t||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let u=document.createElement(`div`);u.className=`gsheet-slug`;let f=document.createElement(`div`);f.className=`gsheet-err`,f.setAttribute(`role`,`alert`),a.append(o,s,u,f);let p=document.createElement(`label`);p.className=`gsheet-field`;let m=document.createElement(`span`);m.textContent=`Inside`;let h=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,h.append(g);for(let t of n(e.doc.groups)){if(e.moving!==void 0&&c(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,h.append(n)}h.value=e.initialParent??``,p.append(m,h),i.append(a,p);let _=e.initialColor??Ee[0],v=null;e.showColor!==!1&&(v=Ae(_,e=>_=e).el,i.append(v));let y=d({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(d({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,r.close(),e.onBack?.()}})),i.append(b),r.body.append(i);let x=()=>{let e=R(s.value);return h.value?e?`${h.value}.${e}`:`${h.value}.`:e},S=()=>{let t=x(),n=s.value.trim()!==``;u.textContent=n?`Saved as ${t}`:``;let r=n?De(e.doc,e.ledCount,t,e.moving):null;f.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return s.addEventListener(`input`,S),h.addEventListener(`change`,S),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let n=x();De(e.doc,e.ledCount,n,e.moving)===null&&(t=!0,r.close(),e.onConfirm(n,_))}),S(),l()||requestAnimationFrame(()=>s.focus()),{close:r.close}}function Ae(e,n){let r=document.createElement(`div`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=`Colour`;let a=document.createElement(`div`);a.className=`gsheet-swatches`,a.setAttribute(`role`,`radiogroup`),a.setAttribute(`aria-label`,`Colour`);let o=e,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===o))};for(let e of Ee){let t=document.createElement(`button`);t.type=`button`,t.className=`gsheet-swatch`,t.setAttribute(`role`,`radio`),t.setAttribute(`aria-label`,q(e)),t.dataset.c=String(e),t.style.background=q(e),t.addEventListener(`click`,()=>{o=e,c(),n(e)}),s.push(t),a.append(t)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=P({value:u(o),title:`Group colour`,display:t,onInput:e=>{o=d(e),c(),n(o)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,l.append(f.el,p),c(),r.append(i,a,l),{el:r}}function J(e,t,n){K();let r=N(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ae(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(d({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function je(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=je(e,t,n)){K();let a=N(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(d({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),d({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Me(e,t,n){K();let r=N(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(d({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ne(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(A(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(l()){let n=N(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+u+8>innerHeight?Math.max(8,s.top-u-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Pe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Fe(e){K();let t=N(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=v(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Pe(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=d({label:`Send`,icon:`map-to-device`,block:!0}),m=d({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(r,a,u,f,h),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ie(e){K();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),i=`lasso`,o=!1,c=!0,l=e.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(A(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(A(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},y=document.createElement(`div`);y.className=`gsel-row gsel-tools`;let b=new Map;for(let e of X){let t=v(e.label,e.icon,()=>P(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),b.set(e.id,t),y.append(t)}let x=document.createElement(`div`);x.className=`gsel-row gsel-actions`;let C=document.createElement(`div`);C.className=`gsel-seg`,C.setAttribute(`role`,`radiogroup`),C.setAttribute(`aria-label`,`Add or remove`),C.setAttribute(`data-layout-joined`,``);let ee=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{o=t,I()}),n},w=ee(`Add`,!1),te=ee(`Remove`,!0);C.append(w,te);let T=v(`Invert`,`invert`,()=>{n=a(n,t),I()});T.title=`Invert (I)`;let D=v(`Clear`,`eraser`,()=>{n=new Set,I()}),O=document.createElement(`button`);O.type=`button`,O.className=`k-btn gsel-next`,O.textContent=e.nextLabel,O.title=`${e.nextLabel} (Enter)`,O.addEventListener(`click`,()=>{if(O.disabled)return;let t=[...n].sort((e,t)=>e-t);ie(),e.onNext(t)}),x.append(C,T,D,O);let k=document.createElement(`div`);k.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let ne=document.createElement(`span`);ne.textContent=`Nearest side only`,M.append(A(`eye`),ne),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,I()});let N=document.createElement(`span`);N.className=`gsel-hint`,N.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,k.append(M,N),_.append(y,x,k),u.append(d,_);function P(t){if(t===`segment`&&l.length===0){E(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Me(e.map.ledCount,o,(t,r)=>{n=j(n,re(t,r,e.map.ledCount),o?`remove`:`add`),I()});return}i=t,I()}let F=(e,t)=>{if(i===`segment`){let t=e[0];if(t===void 0)return;n=j(n,s(l,t),o?`remove`:`add`)}else n=t===`toggle`?j(n,e,`toggle`):j(n,e,o||t===`remove`?`remove`:`add`);I()};function I(){for(let[e,t]of b){let n=e===i;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}w.setAttribute(`aria-checked`,String(!o)),te.setAttribute(`aria-checked`,String(o)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let t=i===`lasso`||i===`box`?i:`tap`;e.view.setSelectionTool(t,F),e.view.selectionNearestSide=c,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let a=n.size,s=S(n);g.textContent=`${a} LED${a===1?``:`s`}`+(s>1?` · ${s} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),O.disabled=(e.requireSome??!0)&&a===0}let L=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ae();else if(n===`enter`)e.preventDefault(),O.click();else if(n===`i`)T.click();else{let e=X.find(e=>e.key===n);e&&P(e.id)}},R=!0;function ie(){R&&(R=!1,document.removeEventListener(`keydown`,L),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),u.remove())}function ae(){ie(),e.onCancel()}return f.addEventListener(`click`,ae),e.screenEl.classList.add(`detail--selecting`),e.stage.append(u),document.addEventListener(`keydown`,L),I(),{close:ie,ids:()=>[...n].sort((e,t)=>e-t),el:u}}function Le(e,t,r=n(e.groups)){let i=e.groups.find(e=>e.path===t)?.color??0;if(i)return i;let a=r.indexOf(t);return B(a<0?0:a)}function Re(e,t,r,i){let a=n(e.groups);if(i!==null){let n=t.byPath.get(i),o=new Set(n?Array.from(n.members):[]),s=q(Le(e,i,a));return r.leds.map(e=>o.has(e.id)?s:null)}let o=new Map;return r.leds.map(n=>{let r=z(t,n.id);if(r===null)return null;let i=o.get(r);return i===void 0&&(i=q(Le(e,r,a)),o.set(r,i)),i})}var Z=e=>JSON.stringify(L(e).groups);function ze(e){K();let t=()=>e.map().ledCount,a=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},o=a,s=Z(a),c=ce(a,t()),l=null,u=!1,p=null,h=null,v=document.createElement(`div`);v.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let C=document.createElement(`div`),ee=document.createElement(`div`);ee.className=`grp-head-title`,ee.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,C.append(ee,w);let te=O(`more`,{title:`More`,onClick:()=>Ne(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ae();if(a.groups.length===0)return;let t=n(a.groups).length;Y(``,0,e,()=>F({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],te)});x.append(C,te);let T=document.createElement(`div`);T.className=`grp-banner`,T.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let k=document.createElement(`div`);k.className=`grp-empty`;let A=document.createElement(`div`);A.className=`grp-footer`;let j=d({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>de()}),M=d({label:`Save`,icon:`save`,onClick:()=>void ge()});A.append(j,M);let N=d({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ve()});N.classList.add(`grp-send`),N.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,v.append(x,T,D,k,A,N,P);function F(e,n=!0){a=e,c=ce(a,t()),(!n||l!==null&&!c.byPath.has(l))&&(l=null),R()}function re(){let t=e.view();if(t){if(!u){t.setGroupColors(null);return}t.setGroupColors(Re(a,c,e.map(),l))}}function R(){let r=n(a.groups);w.textContent=a.groups.length===0?`No groups yet`:`${r.length} group${r.length===1?``:`s`} · ${ae()} of ${t()} LEDs grouped`,D.innerHTML=``;for(let e of r)D.append(z(e,r));if(D.style.display=r.length?``:`none`,k.style.display=r.length?`none`:``,!r.length){k.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,k.append(e)}M.disabled=Z(a)===s,re(),e.onLayout()}function ae(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function z(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(l===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(g(e))),n.dataset.path=e;let r=a.groups.find(t=>t.path===e),i=c.byPath.get(e),o=i?i.members.length:0,s=r?se(r.ranges):[],u=i?i.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=q(Le(a,e,t)),d.append(p),d.addEventListener(`click`,()=>he(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(l===e));let h=document.createElement(`span`);h.className=`grp-name`+(r?``:` grp-name--implicit`),h.textContent=f(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=S(s);_.textContent=`${o} LED${o===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),m.append(h,_),m.addEventListener(`click`,()=>{l=l===e?null:e,R()});let y=O(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Ne(e,le(e),y)),n.append(d,m,y),n}function le(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>pe(e)},{label:`Rename`,icon:`tag`,onClick:()=>me(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>de(e)},{label:`Move under…`,icon:`folder`,onClick:()=>me(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>he(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>V(e)}]}function ue(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function de(e=``){H({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>fe(t,e)})}function fe(e,r){let i=n(a.groups);ke({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:t(),initialParent:r,initialColor:B(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>H({title:`New group`,subtitle:r?`in ${r}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>fe(e,r)}),onConfirm:(t,n)=>{let r=ie({...a,groups:[...a.groups,{path:t,ranges:oe(e),color:n}]});l=t,F(r),E(`Group '${t}' created: ${e.length} LEDs`)}})}function pe(e){let t=a.groups.find(t=>t.path===e),n=t?se(t.ranges):[],r=new Set(n),i=c.byPath.get(e)?.members??new Uint32Array;H({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{F({...a,groups:ue(e,{ranges:oe(t)})}),l=e,R()}})}function me(e,n){ke({title:n,doc:a,ledCount:t(),initialName:f(e),initialParent:b(e),moving:e,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=r(a.groups,e,t);n!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),F({...a,groups:n}))}})}function he(e){J(`Colour of ${e}`,Le(a,e),t=>F({...a,groups:ue(e,{color:t})}))}function V(e){let t=n(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,c.byPath.get(e)?.members.length??0,()=>{F({...a,groups:m(a.groups,e)},!1),E(`Deleted '${e}'`)})}function H(t){let n=e.view();if(!n)return;p?.close();let r=l;l=null,re(),p=Ie({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{p=null,t.onNext(e)},onCancel:()=>{p=null,l=r,R()}})}async function ge(){let t=L({...a,mapId:e.map().mapId});await i.setGroups(e.mapId,t.groups.length?t:null),o=t,s=Z(a),R(),E(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let _e=ye();function ve(){let n=_.client;if(!n?.isConnected){E(`No device connected`,{error:!0});return}if(ne(e.map())){E(y,{error:!0});return}let r=L({...a,mapId:e.map().mapId});if(h&&h.mapId!==r.mapId){E(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Fe({deviceName:n.welcome?.deviceName||`the device`,before:h?.groups?.groups??(h&&h.groupsHash===0?[]:null),deviceHasGroups:(h?.groupsHash??0)!==0,next:r,send:async()=>{Z(a)!==s&&await ge();let e=await _e.send(n,r,t());return h=await _e.read(n).catch(()=>h),U(),e}})}function be(){let t=_.client;if(N.style.display=`none`,P.style.display=`none`,!t?.isConnected){h=null,U();return}if(!_e.supported(t)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}N.style.display=``,_e.read(t).then(e=>{h=e,U()}).catch(()=>{h=null,U()}),e.onLayout()}function U(){T.innerHTML=``;let t=L({...o,mapId:e.map().mapId}),n=t.groups.length?I(t):0,r=h!==null&&h.mapId===t.mapId&&h.groupsHash!==n;if(T.style.display=r?``:`none`,r&&h){let n=h,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(d({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=_.client;t?.isConnected&&_e.pull(t).then(async t=>{h=t,F({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await ge(),U()}).catch(e=>E(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),d({label:`Send mine`,icon:`map-to-device`,onClick:()=>ve()})),T.append(i,o)}e.onLayout()}return R(),{el:v,activate:()=>{u=!0,re(),be()},deactivate:()=>{u=!1,l=null,p?.close(),p=null,R()},newGroup:()=>de(),dirty:()=>Z(a)!==s,dispose:()=>{p?.close(),p=null}}}var Be=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ve(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function He(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ue(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function We(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ge(e,t={}){let n=Ve(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=He(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ue(s[p-1],s[p])),f.push({index:p,xyz:We(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=ce(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Be.join(`,`)];for(let r of Ge(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Ge(e,{...t,up:`y`}),r=He(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=_.client;if(!t?.isConnected)return null;try{return He(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(e){Qe();let{name:t,map:n,topology:r}=e,i=N(`Export map`,{desktop:`details`}),a=Ve(n),o=null,s=`y`,c=()=>{let e=Ge(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let f=C({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=C({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{s=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,f,p);let h=(e,n,r)=>{try{V(r(),Xe(t,e),n)}catch(e){E(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(d({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>qe(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),d({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Ye(n,{name:t,topology:r,channels:o}))})),i.body.append(l,g),$e(a).then(e=>{e&&(o=e,c())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(t,n,r={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let s=document.createElement(`div`);s.className=`screen screen--detail`;let c=document.createElement(`canvas`);c.className=`detail-canvas`,c.width=640,c.height=420;let l=document.createElement(`div`);l.className=`detail-meta metric`;let f=document.createElement(`div`);f.className=`detail-viewtoggles`;let m=document.createElement(`div`);m.className=`detail-stage`,m.append(c,f,l);let g=document.createElement(`div`);g.className=`detail-dock`;let v=document.createElement(`div`);v.className=`detail-toolrow`,v.addEventListener(`scroll`,Je,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let b=T();r.preview||y.append(b.el),v.append(y);let S=document.createElement(`div`);S.className=`detail-toolrow detail-actionrow`,S.addEventListener(`scroll`,Je,{passive:!0});let C=r.preview?y:document.createElement(`div`);r.preview||(C.className=`detail-tools detail-actions`,C.setAttribute(`role`,`group`),C.setAttribute(`aria-label`,`Map actions`),S.append(C));let O={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},k=null,j=null,N=document.createElement(`div`);N.className=`detail-panelregion`,N.append(O.xform.el,O.topo.el,O.groups.el,O.mesh.el),r.preview||g.append(N),g.append(v),r.preview||g.append(S);let P=document.createElement(`div`);P.className=`detail-controls`,P.append(g);let I=document.createElement(`div`);I.className=`detail-unsent`,I.setAttribute(`role`,`status`),I.hidden=!0;let re=document.createElement(`p`),L=d({label:`Send again`,onClick:()=>void bt()});I.append(re,L),s.append(m,I,P);let R=!1,ie=[],ae=null,oe=!1,se=!1,z=null,ce,B=null,V=null,W=null,G=!1,K=.5,Te={...tt},q=null,Ee=null,De=``,Oe=null,ke=null,Ae=null,J=!1,je={coincident:!1,edges:!1,chords:!1},Y=null,Me=0,Ne=()=>{let e=Y?.stages??[];z?.setStage(Me>0?e[Me-1]??null:null)},Pe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Fe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(A(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(A(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ie=(e,t,n)=>{let r=O[e],i=X(t,n,t=>{let n=k===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Le=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),E(t)},{capture:!0}),e),Re=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(A(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Z=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Be=()=>{if(!Ee)return;let e=Z(V);Ee.disabled=e===`none`||e===De},Ve=()=>{Oe&&(Oe.disabled=!oe)};async function He(){if(r.preview)return Ue();let e=await i.get(n);if(se)return;if(!e){P.hidden=!0,s.replaceChildren(w(`Map not found.`));return}B=e,yt(),a.textContent=B.name||`Map`,a.title=a.textContent,_.setSelectedMap(n);let u=B.map;z=new M(c,u),z.hintRightInset=()=>f.offsetWidth?f.offsetWidth+8:0,z.setTrajectory(u.trajectory??null),z.setMesh(B.mesh??null),z.start(),l.textContent=`${u.ledCount} LEDs · rms ${(B.rmsReprojPx||0).toFixed(1)} px · ${new Date(B.updatedAt).toLocaleDateString()}`+(ne(u)?` · ${D}`:``),f.append(Fe(`grid`,`Grid`,z.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,z.showTriad,e=>Ge(`showTriad`,e)),Fe(`camera-path`,`Camera path`,!1,e=>{z&&(z.showTrajectory=e)})),O.mesh.content.append(we(n,B.mesh??null,e=>z?.setMesh(e))),q=ze({mapId:n,map:()=>B.map,topology:()=>V??B?.topology??null,view:()=>z,screenEl:s,stage:m,initial:B.groups??null,onLayout:()=>Q()}),O.groups.content.append(q.el),y.append(Ie(`xform`,`move`,`Transform`),Ie(`topo`,`tree`,`Topology`),Ie(`groups`,`groups`,`Groups`),Ie(`mesh`,`cube`,`Digital twin`)),C.append(X(`download`,`Export`,()=>{B&&Ke(B,V??B.topology??null)}),X(`map-to-device`,`Push`,()=>void bt()));let d=B.map.leds.length===0;C.append(Le(X(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),d?`This map has no solved LEDs to register a new scan to.`:null)),he()&&C.append(Le(X(`alert`,`Bundle`,()=>void vt()),B.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),We(C,B.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(o(n))),B.topology&&B.topology.segments.length>0&&(V=x(B.topology),z.setTopology(V)),De=Z(B.topology??null),ht(),r.topologyOpen?Ye(`topo`):r.groupsOpen&&Ye(`groups`)}function Ue(){if(B=de(),B===null){P.hidden=!0,s.replaceChildren(w(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=B.map;z=new M(c,e),z.hintRightInset=()=>f.offsetWidth?f.offsetWidth+8:0,z.setTrajectory(e.trajectory??null),z.start();let n=le.lastPulled()?.info;l.textContent=`${e.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),f.append(Fe(`grid`,`Grid`,z.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,z.showTriad,e=>Ge(`showTriad`,e))),B.topology&&B.topology.segments.length>0&&(V=x(B.topology),z.setTopology(V));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=ne(e);r.textContent=i?D:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=d({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let e=_.client;if(!e?.isConnected){E(`No device connected`,{error:!0}),a.disabled=!1;return}le.save(e).then(e=>{E(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{a.disabled=!1,E(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(y.append(X(`download`,`Export`,()=>{B&&Ke(B,V??null)})),i){P.prepend(w(r));return}We(y,`Calibrate`,()=>void ue(e=>t.navigate(e))),P.prepend(w(r,a))}function We(e,t,n){if(se)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=_.client,n=t?.isConnected&&u(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=ee(n);d===void 0&&r.remove(),l(d),F(n).then(e=>{c===o&&l(e)})}let c=_.subscribe(s);ce=()=>{o++,c()},s()}function Ge(e,t){z&&(z[e]=t)}let Ke=async(e,t)=>{let r=(await i.get(n).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:t,groups:r})};function Q(){let e=k?O[k].content.offsetHeight:0;N.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){b.position(k?O[k].tool:null)}function Je(){for(let[e,t]of[[v,y],[S,C]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=k?O[k]:null,n=e?O[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(O)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&j?.unobserve(t.content),n&&j?.observe(n.content),s.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Q(),qe(),e===`topo`&&V===null&&gt()}let Xe=!1;function Ze(){oe=!0,Be(),Ve()}function Qe(e){if(B===null)return;let t=U(B.map,V??void 0,e);B.map=t.map,t.topology&&(V=t.topology),z?.update(B.map),V&&z?.setTopology(V),Ze()}function $e(e){if(B===null)return;let t=it(),n=B.map,r=V??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=U(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(B.map=n,r&&(V=r),z?.update(B.map),V&&z?.setTopology(V),Ze())}function it(){let e=B?_e(B.map):null;return e?e.centroid:[0,0,0]}function at(){if(B===null)return;let e=be(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),z?.update(B.map),V&&z?.setTopology(V),Ze(),E(`Centered on origin`)}function ot(){if(B===null)return;let e=ve(B.map,V??void 0);B.map=e.map,e.topology&&(V=e.topology),z?.update(B.map),V&&z?.setTopology(V),Ze(),E(`Scaled to unit box`)}async function st(){let e=await i.get(n);e&&(B=e,V=e.topology&&e.topology.segments.length>0?e.topology:null,z?.update(B.map),z?.setTopology(V),oe=!1,Be(),Ve(),E(`Reverted edits`))}async function ct(){B===null||!oe||(await i.setMap(n,B.map,V??void 0),oe=!1,Ve(),De=Z(V),Be(),E(`Transform saved`))}function lt(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=d({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Qe({translate:e})),n=e(`Rotate`,0,e=>$e(e)),r=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));Oe=X(`save`,`Save`,()=>void ct());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,at),X(`autoscale`,`Autoscale`,ot),X(`reset`,`Reset`,()=>void st()),Oe),O.xform.content.append(t,n,r,i),Ve()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=Y;$.textContent=Ce(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${Se(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=O.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,ut);let n=te({label:`Cleanup`,min:0,max:1,step:.02,value:K,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{K=e,gt()}});e.append(n.el),ke=n.el,Ae=n.input;let r=Re(`Fine-tune`,G),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=G?``:`none`;let a=()=>{ke?.classList.toggle(`k-slider--disabled`,G),Ae&&(Ae.disabled=G)};a(),r.addEventListener(`click`,()=>{G=!G,i.style.display=G?``:`none`,r.classList.toggle(`topo-disclosure--open`,G),r.setAttribute(`aria-expanded`,String(G)),a()});let o=(e,t,n,r,a)=>{i.append(te({label:t,min:n,max:r,step:a,value:Te[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Te[e]=t,gt(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,dt);let s=Re(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let f=(e,t)=>Pe(e,!1,e=>{je[t]=e,z?.setDebugOverlay(Y,je)});u.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=te({label:`Stage`,min:0,max:p.length,step:1,value:Me,format:m,onInput:e=>{Me=e,Ne()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Pe(`Diagnostics`,J,e=>{J=e,g(),e?gt():(Y=null,Me=0,h.input.value=`0`,h.setValueText(m(0)),z?.setStage(null),z?.setDebugOverlay(null,je),mt())});l.append(_,u,h.el,$,ft,pt),e.append(s,l),mt(),Ee=d({label:`Save`,icon:`save`,onClick:()=>void _t()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(Ee),e.append(v),Be()}async function gt(e=!1){if(B===null||z===null)return;let t=B.map,n=e||G?{...Te}:nt(K,Te);J&&(n.debug=!0),W?.abort();let r=new AbortController;W=r;let i=window.setTimeout(()=>{W===r&&(dt.style.display=``)},300);try{let e=await p(t,n,{signal:r.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,V=x(e),z.setTopology(V),Y=J?e.debug??null:null,z.setDebugOverlay(Y,je),Ne(),mt(),Be();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||E(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{W===r&&(W=null,clearTimeout(i),dt.style.display=`none`)}}async function _t(){if(V===null||V.segments.length===0){E(`No topology to save`,{error:!0});return}await i.setTopology(n,V),B&&(B.topology=V),De=Z(V),Be(),E(`Topology saved`)}async function vt(){if(!B)return;let e=await i.getObservations(n);if(!e){E(`This map kept no capture data`,{error:!0});return}let t=me({name:B.name,map:B.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:h.version??null,gitCommit:h.gitCommit,gitDirty:h.gitDirty},solver:{version:null,wasmSha256:null},device:pe()}),r=await fe.save(t);E(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}function yt(){if(se)return;let e=r.preview||B===null?null:H.get(n);if(I.hidden=e===null,L.disabled=R,e===null)return;let t=R?`Sending the map to the lamp…`:`${ge} ${e.reason}`;re.textContent!==t&&(re.textContent=t);let i=_.client;!e.maybeThere||R||!i?.isConnected||ae===i.welcome||(ae=i.welcome,le.probe(i).then(e=>{!se&&`info`in e&&e.info.mapId===B?.map.mapId&&H.clear(n)}))}async function bt(){if(R)return;let t=_.client;if(t===null||!t.isConnected){E(`No device connected`,{error:!0}),xe();return}if(B!==null){if(ne(B.map)){E(e,{error:!0,ms:9e3});return}R=!0,yt();try{let e=await H.trySend(t,B.map,H.get(n)?.maybeThere);if(H.record(n,e),e!==null)return;V&&V.segments.length>0&&await t.submitTopology(V);let r=(await i.get(n))?.groups??null,a=ye();r&&r.groups.length>0&&a.supported(t)?(await a.send(t,{...r,mapId:B.map.mapId},B.map.ledCount),E(`Sent to device with ${r.groups.length} LED group${r.groups.length===1?``:`s`}`)):E(`Sent to device`)}catch(e){E(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{R=!1,yt()}}}return{el:s,title:a,details:P,onMount:()=>{j=new ResizeObserver(()=>{Je(),k&&(Q(),qe())}),j.observe(v),j.observe(y),r.preview||(j.observe(S),j.observe(C)),r.preview||(ie=[H.subscribe(yt),_.subscribe(yt)]),He()},onUnmount:()=>{se=!0;for(let e of ie)e();j?.disconnect(),ce?.(),W?.abort(),q?.dispose(),z?.stop(),z=null}}}export{it as MapDetailScreen};