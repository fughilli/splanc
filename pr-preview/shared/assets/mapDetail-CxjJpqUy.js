import{An as e,Bl as t,Bn as n,En as r,Fn as i,Gi as a,Hl as o,In as s,It as c,J as l,Ji as u,Jl as d,Kl as f,Ln as p,Lt as m,Mn as h,Mr as g,Nn as _,On as v,Pn as y,Qi as b,Qn as x,Rn as S,Tf as C,Ui as w,Vi as ee,Vl as T,Vn as E,Wi as D,Xi as O,Xo as k,Yi as A,Zl as j,eu as M,hr as N,jn as P,kn as F,q as I,ru as L,su as R,zn as z}from"./app-startup-kl6g09Ht.js";import{a as B,c as V,i as te,l as ne,n as re,o as ie,r as H,s as ae,t as U}from"./ledGroups-DAPETH7V.js";import{o as oe,r as se,s as ce}from"./deviceMapCard-Cvm-HyNx.js";import{a as le,m as ue,p as de,t as fe}from"./debugMode-CLjjgpB3.js";import{t as W}from"./saveFile-CHdo0iew.js";import{n as G,t as pe}from"./mapNotOnLamp-Rbaye2od.js";import{a as me,i as he,n as ge,o as _e,s as ve}from"./groupDevice-D7OXyTCR.js";import{r as ye}from"./deviceSheet-DbxoGSin.js";function be(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function xe(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Se(e){let t=e.coincident.length,n=xe(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${be(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function Ce(e,n,i){let a=n?structuredClone(n):null,o=document.createElement(`div`);o.className=`mesh-panel`;let s=document.createElement(`div`);s.className=`topo-head`,s.textContent=`Digital twin · mesh overlay`;let c=document.createElement(`p`);c.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let l=document.createElement(`input`);l.type=`file`,l.accept=`.obj,.stl`,l.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),o.append(s,c,l,u,d);let f=()=>{i(a),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!a){d.textContent=`No mesh attached`;return}d.textContent=`${a.name} · ${a.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?a.scale:a[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!a||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?a.scale=t:a[e][n]=t,f())}),t.append(r),u.append(t)}}let n=document.createElement(`label`),o=document.createElement(`input`);o.type=`checkbox`,o.checked=a.visible,n.append(o,` Show mesh`),o.addEventListener(`change`,()=>{a&&(a.visible=o.checked,f())}),n.className=`mesh-visible`;let s=document.createElement(`div`);s.className=`topo-btns mesh-btns`,u.append(n,s),s.append(t({label:`Reset alignment`,onClick:()=>{a&&(a.translation=[0,0,0],a.rotation=[0,0,0],a.scale=1,p(),f())}}),t({label:`Save mesh`,onClick:()=>{r.setMesh(e,a).then(()=>{d.textContent=`Mesh saved`}).catch(e=>L(String(e),{error:!0}))}}),t({label:`Remove mesh`,variant:`danger`,onClick:()=>{r.setMesh(e,null).then(()=>{a=null,i(null),p()}).catch(e=>L(String(e),{error:!0}))}}))}return l.addEventListener(`change`,()=>{let e=l.files?.[0];if(e){if(e.size>20*1024*1024){L(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),l.value=``;return}e.arrayBuffer().then(t=>{a=N(new Uint8Array(t),e.name),p(),f()}).catch(e=>L(String(e),{error:!0})).finally(()=>{l.value=``})}}),p(),o}var K=!1;function q(){if(K||typeof document>`u`)return;K=!0;let e=document.createElement(`style`);e.textContent=we,document.head.appendChild(e)}var we=`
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
`;function J(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Te=Array.from({length:12},(e,t)=>U(t));function Ee(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(i(n,r))return`A group can't go inside itself.`;if(z(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let a=z(e.groups,r,n);return De({...e,groups:a},t,n)}return F(e.groups).includes(n)?`There's already a group called '${n}'.`:De({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function De(e,t,n){let r=ne(e,Math.max(1,t)).filter(e=>(e.path===void 0||i(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Oe(e){q();let n=!1,r=d(e.title,{onClose:()=>{n||e.onClose?.()}}),a=document.createElement(`div`);if(a.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,a.append(t)}let o=document.createElement(`label`);o.className=`gsheet-field`;let s=document.createElement(`span`);s.textContent=`Name`;let c=document.createElement(`input`);c.type=`text`,c.autocomplete=`off`,c.spellcheck=!1,c.placeholder=`e.g. Tip 3`,c.value=e.initialName??``;let u=document.createElement(`div`);u.className=`gsheet-slug`;let f=document.createElement(`div`);f.className=`gsheet-err`,f.setAttribute(`role`,`alert`),o.append(s,c,u,f);let p=document.createElement(`label`);p.className=`gsheet-field`;let m=document.createElement(`span`);m.textContent=`Inside`;let h=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,h.append(g);for(let t of F(e.doc.groups)){if(e.moving!==void 0&&i(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,h.append(n)}h.value=e.initialParent??``,p.append(m,h),a.append(o,p);let _=e.initialColor??Te[0],v=null;e.showColor!==!1&&(v=ke(_,e=>_=e).el,a.append(v));let y=t({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(t({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,r.close(),e.onBack?.()}})),a.append(b),r.body.append(a);let x=()=>{let e=V(c.value);return h.value?e?`${h.value}.${e}`:`${h.value}.`:e},S=()=>{let t=x(),n=c.value.trim()!==``;u.textContent=n?`Saved as ${t}`:``;let r=n?Ee(e.doc,e.ledCount,t,e.moving):null;f.textContent=r??``,c.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return c.addEventListener(`input`,S),h.addEventListener(`change`,S),c.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let t=x();Ee(e.doc,e.ledCount,t,e.moving)===null&&(n=!0,r.close(),e.onConfirm(t,_))}),S(),l()||requestAnimationFrame(()=>c.focus()),{close:r.close}}function ke(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Te){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,J(e)),n.dataset.c=String(e),n.style.background=J(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=I({value:l(a),title:`Group colour`,display:x,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function Y(e,n,r){q();let i=d(e),a=document.createElement(`div`);a.className=`gsheet`;let o=n;a.append(ke(n,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(t({label:`Use this colour`,block:!0,onClick:()=>{i.close(),r(o)}})),a.append(s),i.body.append(a)}function Ae(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(e,n,r,i,a=Ae(e,n,r)){q();let o=d(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let c=document.createElement(`p`);c.className=`gsheet-msg`,c.style.margin=`0`,c.textContent=a;let l=document.createElement(`p`);l.className=`gsheet-note`,l.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(t({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),t({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(c,l,u),o.body.append(s)}function je(e,n,r){q();let i=d(n?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let c=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),s.append(r),a},l=c(`From LED`,0),u=c(`To LED`,Math.max(0,e-1)),f=document.createElement(`div`);f.className=`gsheet-btns`,f.append(t({label:n?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),r(Number(l.value),Number(u.value))}})),a.append(o,s,f),i.body.append(a)}function Me(e,t,n){q();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(R(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(l()){let n=d(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+u+8>innerHeight?Math.max(8,s.top-u-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Ne(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Pe(e){q();let n=d(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=_(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Ne(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=t({label:`Send`,icon:`map-to-device`,block:!0}),h=t({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),r.append(i,o,f,p,g),n.body.append(r)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Fe(t){q();let r=t.map.leds.map(e=>e.id),i=new Set(t.initial??[]),a=new Set(t.locked??[]),o=`lasso`,s=!1,c=!0,l=t.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(R(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(R(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of Z){let t=v(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let ee=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,z()}),n},T=ee(`Add`,!1),D=ee(`Remove`,!0);w.append(T,D);let O=v(`Invert`,`invert`,()=>{i=y(i,r),z()});O.title=`Invert (I)`;let k=v(`Clear`,`eraser`,()=>{i=new Set,z()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=t.nextLabel,A.title=`${t.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let e=[...i].sort((e,t)=>e-t);te(),t.onNext(e)}),C.append(w,O,k,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(R(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,z()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),_.append(b,C,j),u.append(d,_);function F(n){if(n===`segment`&&l.length===0){L(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(n===`range`){je(t.map.ledCount,s,(n,r)=>{i=e(i,S(n,r,t.map.ledCount),s?`remove`:`add`),z()});return}o=n,z()}let I=(t,n)=>{if(o===`segment`){let n=t[0];if(n===void 0)return;i=e(i,E(l,n),s?`remove`:`add`)}else i=n===`toggle`?e(i,t,`toggle`):e(i,t,s||n===`remove`?`remove`:`add`);z()};function z(){for(let[e,t]of x){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}T.setAttribute(`aria-checked`,String(!s)),D.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let e=o===`lasso`||o===`box`?o:`tap`;t.view.setSelectionTool(e,I),t.view.selectionNearestSide=c,t.view.setSelectedLeds(i),t.view.setLockedLeds(a.size?a:null);let r=i.size,l=n(i);g.textContent=`${r} LED${r===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),A.disabled=(t.requireSome??!0)&&r===0}let B=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ne();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)O.click();else{let e=Z.find(e=>e.key===n);e&&F(e.id)}},V=!0;function te(){V&&(V=!1,document.removeEventListener(`keydown`,B),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),u.remove())}function ne(){te(),t.onCancel()}return f.addEventListener(`click`,ne),t.screenEl.classList.add(`detail--selecting`),t.stage.append(u),document.addEventListener(`keydown`,B),z(),{close:te,ids:()=>[...i].sort((e,t)=>e-t),el:u}}function Ie(e,t,n=F(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return U(i<0?0:i)}function Le(e,t,n,r){let i=F(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=J(Ie(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=H(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=J(Ie(e,r,i)),a.set(r,o)),o})}var Q=e=>JSON.stringify(B(e).groups);function Re(e){q();let i=()=>e.map().ledCount,a=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},o=a,c=Q(a),l=ae(a,i()),d=null,m=!1,_=null,v=null,y=document.createElement(`div`);y.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let S=document.createElement(`div`),C=document.createElement(`div`);C.className=`grp-head-title`,C.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,S.append(C,w);let ee=f(`more`,{title:`More`,onClick:()=>Me(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ne();if(a.groups.length===0)return;let t=F(a.groups).length;X(``,0,e,()=>I({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],ee)});x.append(S,ee);let T=document.createElement(`div`);T.className=`grp-banner`,T.style.display=`none`;let E=document.createElement(`ul`);E.className=`grp-tree`,E.setAttribute(`aria-label`,`LED groups`);let D=document.createElement(`div`);D.className=`grp-empty`;let O=document.createElement(`div`);O.className=`grp-footer`;let A=t({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ce()}),j=t({label:`Save`,icon:`save`,onClick:()=>void pe()});O.append(A,j);let M=t({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});M.classList.add(`grp-send`),M.style.display=`none`;let N=document.createElement(`p`);N.className=`gsheet-note`,N.style.display=`none`,y.append(x,T,E,D,O,M,N);function I(e,t=!0){a=e,l=ae(a,i()),(!t||d!==null&&!l.byPath.has(d))&&(d=null),V()}function R(){let t=e.view();if(t){if(!m){t.setGroupColors(null);return}t.setGroupColors(Le(a,l,e.map(),d))}}function V(){let t=F(a.groups);w.textContent=a.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${ne()} of ${i()} LEDs grouped`,E.innerHTML=``;for(let e of t)E.append(H(e,t));if(E.style.display=t.length?``:`none`,D.style.display=t.length?`none`:``,!t.length){D.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,D.append(e)}j.disabled=Q(a)===c,R(),e.onLayout()}function ne(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function H(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(d===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(h(e))),r.dataset.path=e;let i=a.groups.find(t=>t.path===e),o=l.byPath.get(e),c=o?o.members.length:0,u=i?ie(i.ranges):[],p=o?o.children.length:0,m=document.createElement(`button`);m.type=`button`,m.className=`grp-swatch`,m.title=`Colour of ${e}`,m.setAttribute(`aria-label`,`Colour of ${e}`);let g=document.createElement(`span`);g.className=`grp-swatch-dot`,g.style.background=J(Ie(a,e,t)),m.append(g),m.addEventListener(`click`,()=>fe(e));let _=document.createElement(`button`);_.type=`button`,_.className=`grp-main`,_.setAttribute(`aria-pressed`,String(d===e));let v=document.createElement(`span`);v.className=`grp-name`+(i?``:` grp-name--implicit`),v.textContent=s(e);let y=document.createElement(`span`);y.className=`grp-count`;let b=n(u);y.textContent=`${c} LED${c===1?``:`s`}`+(p?` · ${p} subgroup${p===1?``:`s`}`:``)+(b>1?` · ${b} runs`:``),_.append(v,y),_.addEventListener(`click`,()=>{d=d===e?null:e,V()});let x=f(`more`,{title:`Options for ${e}`,className:`grp-more`});return x.addEventListener(`click`,()=>Me(e,oe(e),x)),r.append(m,_,x),r}function oe(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ue(e)},{label:`Rename`,icon:`tag`,onClick:()=>de(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ce(e)},{label:`Move under…`,icon:`folder`,onClick:()=>de(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>fe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>W(e)}]}function se(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function ce(e=``){G({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>le(t,e)})}function le(e,t){let n=F(a.groups);Oe({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:i(),initialParent:t,initialColor:U(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>G({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>le(e,t)}),onConfirm:(t,n)=>{let r=te({...a,groups:[...a.groups,{path:t,ranges:re(e),color:n}]});d=t,I(r),L(`Group '${t}' created: ${e.length} LEDs`)}})}function ue(e){let t=a.groups.find(t=>t.path===e),n=t?ie(t.ranges):[],r=new Set(n),i=l.byPath.get(e)?.members??new Uint32Array;G({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{I({...a,groups:se(e,{ranges:re(t)})}),d=e,V()}})}function de(e,t){Oe({title:t,doc:a,ledCount:i(),initialName:s(e),initialParent:p(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=z(a.groups,e,t);n!==null&&(d!==null&&(d===e||d.startsWith(e+`.`))&&(d=t+d.slice(e.length)),I({...a,groups:n}))}})}function fe(e){Y(`Colour of ${e}`,Ie(a,e),t=>I({...a,groups:se(e,{color:t})}))}function W(e){let t=F(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,t,l.byPath.get(e)?.members.length??0,()=>{I({...a,groups:P(a.groups,e)},!1),L(`Deleted '${e}'`)})}function G(t){let n=e.view();if(!n)return;_?.close();let r=d;d=null,R(),_=Fe({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{_=null,t.onNext(e)},onCancel:()=>{_=null,d=r,V()}})}async function pe(){let t=B({...a,mapId:e.map().mapId});await r.setGroups(e.mapId,t.groups.length?t:null),o=t,c=Q(a),V(),L(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let me=ge();function he(){let t=g.client;if(!t?.isConnected){L(`No device connected`,{error:!0});return}if(b(e.map())){L(u,{error:!0});return}let n=B({...a,mapId:e.map().mapId});if(v&&v.mapId!==n.mapId){L(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Pe({deviceName:t.welcome?.deviceName||`the device`,before:v?.groups?.groups??(v&&v.groupsHash===0?[]:null),deviceHasGroups:(v?.groupsHash??0)!==0,next:n,send:async()=>{Q(a)!==c&&await pe();let e=await me.send(t,n,i());return v=await me.read(t).catch(()=>v),ve(),e}})}function _e(){let t=g.client;if(M.style.display=`none`,N.style.display=`none`,!t?.isConnected){v=null,ve();return}if(!me.supported(t)){N.style.display=``,N.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}M.style.display=``,me.read(t).then(e=>{v=e,ve()}).catch(()=>{v=null,ve()}),e.onLayout()}function ve(){T.innerHTML=``;let n=B({...o,mapId:e.map().mapId}),r=n.groups.length?k(n):0,i=v!==null&&v.mapId===n.mapId&&v.groupsHash!==r;if(T.style.display=i?``:`none`,i&&v){let r=v,i=r.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,i===void 0?r.groupsHash===0?`The fixture has no groups; this map has ${n.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${n.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(t({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=g.client;t?.isConnected&&me.pull(t).then(async t=>{v=t,I({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await pe(),ve()}).catch(e=>L(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),t({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),T.append(a,s)}e.onLayout()}return V(),{el:y,activate:()=>{m=!0,R(),_e()},deactivate:()=>{m=!1,d=null,_?.close(),_=null,V()},newGroup:()=>ce(),dirty:()=>Q(a)!==c,dispose:()=>{_?.close(),_=null}}}var ze=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Be(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ve(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function He(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Ue(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function We(e,t={}){let n=Be(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ge(t.groups??null,n),d=Ve(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=He(s[p-1],s[p])),f.push({index:p,xyz:Ue(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ge(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=ae(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function $(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ke(e,t={}){let n=[ze.join(`,`)];for(let r of We(e,t))n.push([r.index,$(r.xyz[0],5),$(r.xyz[1],5),$(r.xyz[2],5),+!!r.mapped,$(r.confidence,3),r.channel,r.channelIndex,r.segment,$(r.arclength,5),$(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function qe(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Je(e,t={}){let n=We(e,{...t,up:`y`}),r=Ve(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number($(e.xyz[0],5)),y:Number($(e.xyz[1],5)),z:Number($(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:qe(o)}};return JSON.stringify(c,null,2)}function Ye(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Xe=!1;function Ze(){if(Xe||typeof document>`u`)return;Xe=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Qe(e){let t=g.client;if(!t?.isConnected)return null;try{return Ve(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function $e(e){Ze();let{name:n,map:r,topology:i}=e,a=d(`Export map`,{desktop:`details`}),s=Be(r),c=null,l=`y`,u=()=>{let e=We(r,{channels:c}).filter(e=>!e.mapped).length,t=c?`${c.length} channel${c.length===1?``:`s`} (${c.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${s} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let f=document.createElement(`div`);f.className=`mapexport-row`;let p=document.createElement(`span`);p.className=`mapexport-label`,p.textContent=`CSV up axis`;let m=o({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>g(`y`)}),h=o({label:`Z up (Blender)`,onClick:()=>g(`z`)}),g=e=>{l=e,m.classList.toggle(`k-chip--on`,e===`y`),h.classList.toggle(`k-chip--on`,e===`z`)};f.append(p,m,h);let _=(e,t,r)=>{try{W(r(),Ye(n,e),t)}catch(e){L(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},v=document.createElement(`div`);v.className=`mapexport-actions`,v.append(t({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>_(`csv`,`text/csv`,()=>Ke(r,{topology:i,channels:c,up:l,groups:e.groups??null}))}),t({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>_(`lxf`,`application/json`,()=>Je(r,{name:n,topology:i,channels:c}))})),a.body.append(f,v),Qe(s).then(e=>{e&&(c=e,u())})}var et={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function tt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function nt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function rt(e,n,i={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let s=document.createElement(`div`);s.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let u=document.createElement(`div`);u.className=`detail-meta metric`;let d=document.createElement(`div`);d.className=`detail-viewtoggles`;let f=document.createElement(`div`);f.className=`detail-stage`,f.append(l,d,u);let p=document.createElement(`div`);p.className=`detail-dock`;let h=document.createElement(`div`);h.className=`detail-toolrow`,h.addEventListener(`scroll`,qe,{passive:!0});let _=document.createElement(`div`);_.className=`detail-tools`,_.setAttribute(`role`,`group`),_.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let y=M();i.preview||_.append(y.el),h.append(_);let x=document.createElement(`div`);x.className=`detail-toolrow detail-actionrow`,x.addEventListener(`scroll`,qe,{passive:!0});let S=i.preview?_:document.createElement(`div`);i.preview||(S.className=`detail-tools detail-actions`,S.setAttribute(`role`,`group`),S.setAttribute(`aria-label`,`Map actions`),x.append(S));let E={xform:nt(`xform`,`detail-xform`),topo:nt(`topo`),groups:nt(`groups`,`detail-groups`),mesh:nt(`mesh`)},k=null,N=null,P=document.createElement(`div`);P.className=`detail-panelregion`,P.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),i.preview||p.append(P),p.append(h),i.preview||p.append(x);let F=document.createElement(`div`);F.className=`detail-controls`,F.append(p);let I=document.createElement(`div`);I.className=`detail-unsent`,I.setAttribute(`role`,`status`),I.hidden=!0;let z=document.createElement(`p`),B=t({label:`Send again`,onClick:()=>void bt()});I.append(z,B),s.append(f,I,F);let V=!1,te=[],ne=null,re=!1,ie=!1,H=null,ae,U=null,W=null,xe=null,K=!1,q=.5,we={...et},J=null,Te=null,Ee=``,De=null,Oe=null,ke=null,Y=!1,Ae={coincident:!1,edges:!1,chords:!1},X=null,je=0,Me=()=>{let e=X?.stages??[];H?.setStage(je>0?e[je-1]??null:null)},Ne=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Pe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(R(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},Z=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(R(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Fe=(e,t,n)=>{let r=E[e],i=Z(t,n,t=>{let n=k===e?null:e;Je(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ie=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),L(t)},{capture:!0}),e),Le=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(R(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Q=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},ze=()=>{if(!Te)return;let e=Q(W);Te.disabled=e===`none`||e===Ee},Be=()=>{De&&(De.disabled=!re)};async function Ve(){if(i.preview)return He();let t=await r.get(n);if(ie)return;if(!t){F.hidden=!0,s.replaceChildren(T(`Map not found.`));return}U=t,yt(),o.textContent=U.name||`Map`,o.title=o.textContent,g.setSelectedMap(n);let a=U.map;H=new v(l,a),H.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,H.setTrajectory(a.trajectory??null),H.setMesh(U.mesh??null),H.start(),u.textContent=`${a.ledCount} LEDs · rms ${(U.rmsReprojPx||0).toFixed(1)} px · ${new Date(U.updatedAt).toLocaleDateString()}`+(b(a)?` · ${O}`:``),d.append(Pe(`grid`,`Grid`,H.showGrid,e=>We(`showGrid`,e)),Pe(`triad`,`World triad`,H.showTriad,e=>We(`showTriad`,e)),Pe(`camera-path`,`Camera path`,!1,e=>{H&&(H.showTrajectory=e)})),E.mesh.content.append(Ce(n,U.mesh??null,e=>H?.setMesh(e))),J=Re({mapId:n,map:()=>U.map,topology:()=>W??U?.topology??null,view:()=>H,screenEl:s,stage:f,initial:U.groups??null,onLayout:()=>$()}),E.groups.content.append(J.el),_.append(Fe(`xform`,`move`,`Transform`),Fe(`topo`,`tree`,`Topology`),Fe(`groups`,`groups`,`Groups`),Fe(`mesh`,`cube`,`Digital twin`)),S.append(Z(`download`,`Export`,()=>{U&&Ge(U,W??U.topology??null)}),Z(`map-to-device`,`Push`,()=>void bt()));let c=U.map.leds.length===0;S.append(Ie(Z(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),c?`This map has no solved LEDs to register a new scan to.`:null)),fe()&&S.append(Ie(Z(`alert`,`Bundle`,()=>void vt()),U.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ue(S,U.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(ee(n))),U.topology&&U.topology.segments.length>0&&(W=m(U.topology),H.setTopology(W)),Ee=Q(U.topology??null),ht(),i.topologyOpen?Je(`topo`):i.groupsOpen&&Je(`groups`)}function He(){if(U=ce(),U===null){F.hidden=!0,s.replaceChildren(T(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=U.map;H=new v(l,n),H.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,H.setTrajectory(n.trajectory??null),H.start();let r=oe.lastPulled()?.info;u.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),d.append(Pe(`grid`,`Grid`,H.showGrid,e=>We(`showGrid`,e)),Pe(`triad`,`World triad`,H.showTriad,e=>We(`showTriad`,e))),U.topology&&U.topology.segments.length>0&&(W=m(U.topology),H.setTopology(W));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=b(n);i.textContent=a?O:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=t({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let t=g.client;if(!t?.isConnected){L(`No device connected`,{error:!0}),o.disabled=!1;return}oe.save(t).then(t=>{L(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{o.disabled=!1,L(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(_.append(Z(`download`,`Export`,()=>{U&&Ge(U,W??null)})),a){F.prepend(T(i));return}Ue(_,`Calibrate`,()=>void se(t=>e.navigate(t))),F.prepend(T(i,o))}function Ue(e,t,n){if(ie)return;let r=Z(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,o,s=0;function c(){let t=g.client,n=t?.isConnected&&D(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===o)return;i=n,o=c;let l=++s,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=a(n);d===void 0&&r.remove(),u(d),w(n).then(e=>{l===s&&u(e)})}let l=g.subscribe(c);ae=()=>{s++,l()},c()}function We(e,t){H&&(H[e]=t)}let Ge=async(e,t)=>{let i=(await r.get(n).catch(()=>void 0))?.groups??e.groups??null;$e({name:e.name,map:e.map,topology:t,groups:i})};function $(){let e=k?E[k].content.offsetHeight:0;P.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Ke(){y.position(k?E[k].tool:null)}function qe(){for(let[e,t]of[[h,_],[x,S]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Je(e){let t=k?E[k]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!Ye&&(ct(),Ye=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&N?.unobserve(t.content),n&&N?.observe(n.content),s.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?J?.activate():J?.deactivate(),$(),Ke(),e===`topo`&&W===null&&gt()}let Ye=!1;function Xe(){re=!0,ze(),Be()}function Ze(e){if(U===null)return;let t=ve(U.map,W??void 0,e);U.map=t.map,t.topology&&(W=t.topology),H?.update(U.map),W&&H?.setTopology(W),Xe()}function Qe(e){if(U===null)return;let t=rt(),n=U.map,r=W??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ve(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(U.map=n,r&&(W=r),H?.update(U.map),W&&H?.setTopology(W),Xe())}function rt(){let e=U?me(U.map):null;return e?e.centroid:[0,0,0]}function it(){if(U===null)return;let e=_e(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),H?.update(U.map),W&&H?.setTopology(W),Xe(),L(`Centered on origin`)}function at(){if(U===null)return;let e=he(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),H?.update(U.map),W&&H?.setTopology(W),Xe(),L(`Scaled to unit box`)}async function ot(){let e=await r.get(n);e&&(U=e,W=e.topology&&e.topology.segments.length>0?e.topology:null,H?.update(U.map),H?.setTopology(W),re=!1,ze(),Be(),L(`Reverted edits`))}async function st(){U===null||!re||(await r.setMap(n,U.map,W??void 0),re=!1,Be(),Ee=Q(W),ze(),L(`Transform saved`))}function ct(){let e=(e,n,r)=>{let i=document.createElement(`div`);i.className=`xform-row`;let a=document.createElement(`span`);a.className=`xform-label`,a.textContent=e;let o=document.createElement(`div`);o.className=`xform-fields`;let s=[];for(let e of[`X`,`Y`,`Z`]){let t=document.createElement(`label`);t.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(n),t.append(r,i),o.append(t),s.push(i)}let c=t({label:`Apply`,onClick:()=>{r(s.map(e=>parseFloat(e.value)||n)),s.forEach(e=>e.value=String(n))}});return i.append(a,o,c),i},n=e(`Move`,0,e=>Ze({translate:e})),r=e(`Rotate`,0,e=>Qe(e)),i=e(`Scale`,1,e=>Ze({scale:e,pivot:rt()}));De=Z(`save`,`Save`,()=>void st());let a=document.createElement(`div`);a.className=`xform-tools`,a.append(Z(`center`,`Center`,it),Z(`autoscale`,`Autoscale`,at),Z(`reset`,`Reset`,()=>void ot()),De),E.xform.content.append(n,r,i,a),Be()}let lt=document.createElement(`div`);lt.className=`topo-summary metric`;let ut=document.createElement(`div`);ut.className=`topo-progress`,ut.style.display=`none`;let dt=document.createElement(`div`);dt.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!Y){dt.textContent=``,dt.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(X===null){dt.textContent=`Diagnostics on — extracting…`,dt.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=X;dt.textContent=Se(e),dt.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${be(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=E.topo.content,n=document.createElement(`div`);n.className=`topo-head`,n.textContent=`Topology`,e.append(n,lt);let r=j({label:`Cleanup`,min:0,max:1,step:.02,value:q,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{q=e,gt()}});e.append(r.el),Oe=r.el,ke=r.input;let i=Le(`Fine-tune`,K),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=K?``:`none`;let o=()=>{Oe?.classList.toggle(`k-slider--disabled`,K),ke&&(ke.disabled=K)};o(),i.addEventListener(`click`,()=>{K=!K,a.style.display=K?``:`none`,i.classList.toggle(`topo-disclosure--open`,K),i.setAttribute(`aria-expanded`,String(K)),o()});let s=(e,t,n,r,i)=>{a.append(j({label:t,min:n,max:r,step:i,value:we[e],format:e=>i>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{we[e]=t,gt(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(i,a,ut);let c=Le(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ne(e,!1,e=>{Ae[t]=e,H?.setDebugOverlay(X,Ae)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:X?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=j({label:`Stage`,min:0,max:p.length,step:1,value:je,format:m,onInput:e=>{je=e,Me()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!Y),h.el.classList.toggle(`topo-debug-layers--off`,!Y)};g();let _=Ne(`Diagnostics`,Y,e=>{Y=e,g(),e?gt():(X=null,je=0,h.input.value=`0`,h.setValueText(m(0)),H?.setStage(null),H?.setDebugOverlay(null,Ae),mt())});u.append(_,d,h.el,dt,ft,pt),e.append(c,u),mt(),Te=t({label:`Save`,icon:`save`,onClick:()=>void _t()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(Te),e.append(v),ze()}async function gt(e=!1){if(U===null||H===null)return;let t=U.map,n=e||K?{...we}:tt(q,we);Y&&(n.debug=!0),xe?.abort();let r=new AbortController;xe=r;let i=window.setTimeout(()=>{xe===r&&(ut.style.display=``)},300);try{let e=await c(t,n,{signal:r.signal,onProgress:e=>ut.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,W=m(e),H.setTopology(W),X=Y?e.debug??null:null,H.setDebugOverlay(X,Ae),Me(),mt(),ze();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);lt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||L(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{xe===r&&(xe=null,clearTimeout(i),ut.style.display=`none`)}}async function _t(){if(W===null||W.segments.length===0){L(`No topology to save`,{error:!0});return}await r.setTopology(n,W),U&&(U.topology=W),Ee=Q(W),ze(),L(`Topology saved`)}async function vt(){if(!U)return;let e=await r.getObservations(n);if(!e){L(`This map kept no capture data`,{error:!0});return}let t=de({name:U.name,map:U.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:C.version??null,gitCommit:C.gitCommit,gitDirty:C.gitDirty},solver:{version:null,wasmSha256:null},device:ue()}),i=await le.save(t);L(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}function yt(){if(ie)return;let e=i.preview||U===null?null:G.get(n);if(I.hidden=e===null,B.disabled=V,e===null)return;let t=V?`Sending the map to the lamp…`:`${pe} ${e.reason}`;z.textContent!==t&&(z.textContent=t);let r=g.client;!e.maybeThere||V||!r?.isConnected||ne===r.welcome||(ne=r.welcome,oe.probe(r).then(e=>{!ie&&`info`in e&&e.info.mapId===U?.map.mapId&&G.clear(n)}))}async function bt(){if(V)return;let e=g.client;if(e===null||!e.isConnected){L(`No device connected`,{error:!0}),ye();return}if(U!==null){if(b(U.map)){L(A,{error:!0,ms:9e3});return}V=!0,yt();try{let t=await G.trySend(e,U.map,G.get(n)?.maybeThere);if(G.record(n,t),t!==null)return;W&&W.segments.length>0&&await e.submitTopology(W);let i=(await r.get(n))?.groups??null,a=ge();i&&i.groups.length>0&&a.supported(e)?(await a.send(e,{...i,mapId:U.map.mapId},U.map.ledCount),L(`Sent to device with ${i.groups.length} LED group${i.groups.length===1?``:`s`}`)):L(`Sent to device`)}catch(e){L(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{V=!1,yt()}}}return{el:s,title:o,details:F,onMount:()=>{N=new ResizeObserver(()=>{qe(),k&&($(),Ke())}),N.observe(h),N.observe(_),i.preview||(N.observe(x),N.observe(S)),i.preview||(te=[G.subscribe(yt),g.subscribe(yt)]),Ve()},onUnmount:()=>{ie=!0;for(let e of te)e();N?.disconnect(),ae?.(),xe?.abort(),J?.dispose(),H?.stop(),H=null}}}export{rt as MapDetailScreen};