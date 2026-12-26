import{$ as e,$s as t,Bn as n,Fn as r,Gn as i,Hn as a,Hs as o,In as s,Is as c,J as l,Jn as u,Kn as d,Ln as f,Ls as p,Nn as m,Rn as h,Rs as g,Un as _,Vn as v,W as y,Wn as b,Ws as x,Xs as S,Xt as C,Yt as w,_u as T,ci as E,ii as D,lr as O,oi as k,q as A,qn as ee,qs as j,rc as M,si as N,sr as P,zn as F}from"./app-startup-CkR2Qd9q.js";import{a as I,c as L,i as te,l as R,n as z,o as B,r as V,s as H,t as U}from"./ledGroups-DAPETH7V.js";import{o as ne,r as re,s as ie}from"./deviceMapCard-C4QodjRK.js";import{m as ae,o as oe,p as se,r as ce}from"./captureBundleStore-CRLyihLq.js";import{a as le,i as ue,n as de,o as fe,s as pe}from"./groupDevice-BdzWEcnE.js";import{t as W}from"./saveFile-CHdo0iew.js";import{r as me}from"./deviceSheet-BnSSPUYB.js";function he(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ge(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function _e(e){let t=e.coincident.length,n=ge(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${he(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function ve(e,n,r){let i=n?structuredClone(n):null,a=document.createElement(`div`);a.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let l=document.createElement(`input`);l.type=`file`,l.accept=`.obj,.stl`,l.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),a.append(o,s,l,u,d);let f=()=>{r(i),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!i){d.textContent=`No mesh attached`;return}d.textContent=`${i.name} · ${i.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?i.scale:i[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!i||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?i.scale=t:i[e][n]=t,f())}),t.append(r),u.append(t)}}let n=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=i.visible,n.append(a,` Show mesh`),a.addEventListener(`change`,()=>{i&&(i.visible=a.checked,f())}),n.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,u.append(n,o),o.append(c({label:`Reset alignment`,onClick:()=>{i&&(i.translation=[0,0,0],i.rotation=[0,0,0],i.scale=1,p(),f())}}),c({label:`Save mesh`,onClick:()=>{m.setMesh(e,i).then(()=>{d.textContent=`Mesh saved`}).catch(e=>t(String(e),{error:!0}))}}),c({label:`Remove mesh`,variant:`danger`,onClick:()=>{m.setMesh(e,null).then(()=>{i=null,r(null),p()}).catch(e=>t(String(e),{error:!0}))}}))}return l.addEventListener(`change`,()=>{let e=l.files?.[0];if(e){if(e.size>20*1024*1024){t(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),l.value=``;return}e.arrayBuffer().then(t=>{i=P(new Uint8Array(t),e.name),p(),f()}).catch(e=>t(String(e),{error:!0})).finally(()=>{l.value=``})}}),p(),a}var ye=!1;function G(){if(ye||typeof document>`u`)return;ye=!0;let e=document.createElement(`style`);e.textContent=be,document.head.appendChild(e)}var be=`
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
.gsel-seg button[aria-checked="true"] { background: var(--accent); color: #fff; }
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
`;function K(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var q=Array.from({length:12},(e,t)=>U(t));function xe(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(a(n,r))return`A group can't go inside itself.`;if(d(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=d(e.groups,r,n);return J({...e,groups:i},t,n)}return s(e.groups).includes(n)?`There's already a group called '${n}'.`:J({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function J(e,t,n){let r=R(e,Math.max(1,t)).filter(e=>(e.path===void 0||a(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Y(e){G();let t=!1,n=x(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let u=document.createElement(`input`);u.type=`text`,u.autocomplete=`off`,u.spellcheck=!1,u.placeholder=`e.g. Tip 3`,u.value=e.initialName??``;let d=document.createElement(`div`);d.className=`gsheet-slug`;let f=document.createElement(`div`);f.className=`gsheet-err`,f.setAttribute(`role`,`alert`),i.append(o,u,d,f);let p=document.createElement(`label`);p.className=`gsheet-field`;let m=document.createElement(`span`);m.textContent=`Inside`;let h=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,h.append(g);for(let t of s(e.doc.groups)){if(e.moving!==void 0&&a(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,h.append(n)}h.value=e.initialParent??``,p.append(m,h),r.append(i,p);let _=e.initialColor??q[0],v=null;e.showColor!==!1&&(v=Se(_,e=>_=e).el,r.append(v));let y=c({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(c({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(b),n.body.append(r);let S=()=>{let e=L(u.value);return h.value?e?`${h.value}.${e}`:`${h.value}.`:e},C=()=>{let t=S(),n=u.value.trim()!==``;d.textContent=n?`Saved as ${t}`:``;let r=n?xe(e.doc,e.ledCount,t,e.moving):null;f.textContent=r??``,u.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return u.addEventListener(`input`,C),h.addEventListener(`change`,C),u.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let r=S();xe(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,_))}),C(),l()||requestAnimationFrame(()=>u.focus()),{close:n.close}}function Se(t,n){let r=document.createElement(`div`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=`Colour`;let a=document.createElement(`div`);a.className=`gsheet-swatches`,a.setAttribute(`role`,`radiogroup`),a.setAttribute(`aria-label`,`Colour`);let o=t,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===o))};for(let e of q){let t=document.createElement(`button`);t.type=`button`,t.className=`gsheet-swatch`,t.setAttribute(`role`,`radio`),t.setAttribute(`aria-label`,K(e)),t.dataset.c=String(e),t.style.background=K(e),t.addEventListener(`click`,()=>{o=e,c(),n(e)}),s.push(t),a.append(t)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=A({value:u(o),title:`Group colour`,display:e,onInput:e=>{o=d(e),c(),n(o)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,l.append(f.el,p),c(),r.append(i,a,l),{el:r}}function Ce(e,t,n){G();let r=x(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Se(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(c({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function we(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(e,t,n,r,i=we(e,t,n)){G();let a=x(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let l=document.createElement(`p`);l.className=`gsheet-note`,l.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(c({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,l,u),a.body.append(o)}function Te(e,t,n){G();let r=x(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},l=s(`From LED`,0),u=s(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(c({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(l.value),Number(u.value))}})),i.append(a,o,d),r.body.append(i)}function Ee(e,t,n){G();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(M(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(l()){let n=x(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+u+8>innerHeight?Math.max(8,s.top-u-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function De(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Oe(e){G();let t=x(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=n(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=De(a),l=[`add`,`rem`,`chg`],u=[a.added.length,a.removed.length,a.changed.length],d=0;if(u.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=l[t],n.textContent=s[d++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=c({label:`Send`,icon:`map-to-device`,block:!0}),h=c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),r.append(i,o,f,p,g),t.body.append(r)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function ke(e){G();let n=e.map.leds.map(e=>e.id),r=new Set(e.initial??[]),a=new Set(e.locked??[]),o=`lasso`,s=!1,c=!0,l=e.topology?.associations??[],d=document.createElement(`div`);d.className=`gsel`;let p=document.createElement(`div`);p.className=`gsel-top`;let m=document.createElement(`button`);m.type=`button`,m.className=`k-btn k-btn--quiet gsel-cancel`,m.append(M(`close`));let h=document.createElement(`span`);h.textContent=`Cancel`,m.append(h);let g=document.createElement(`div`);g.className=`gsel-title`;let _=document.createElement(`b`);_.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let y=document.createElement(`span`);y.className=`gsel-count`,y.setAttribute(`aria-live`,`polite`),g.append(_,y),p.append(m,g);let b=document.createElement(`div`);b.className=`gsel-bar`,b.setAttribute(`role`,`toolbar`),b.setAttribute(`aria-label`,`Select LEDs`);let x=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(M(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},S=document.createElement(`div`);S.className=`gsel-row gsel-tools`;let C=new Map;for(let e of Z){let t=x(e.label,e.icon,()=>L(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),C.set(e.id,t),S.append(t)}let w=document.createElement(`div`);w.className=`gsel-row gsel-actions`;let T=document.createElement(`div`);T.className=`gsel-seg`,T.setAttribute(`role`,`radiogroup`),T.setAttribute(`aria-label`,`Add or remove`),T.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,R()}),n},D=E(`Add`,!1),O=E(`Remove`,!0);T.append(D,O);let k=x(`Invert`,`invert`,()=>{r=v(r,n),R()});k.title=`Invert (I)`;let A=x(`Clear`,`eraser`,()=>{r=new Set,R()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=e.nextLabel,j.title=`${e.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let t=[...r].sort((e,t)=>e-t);V(),e.onNext(t)}),w.append(T,k,A,j);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(M(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{c=!c,R()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),b.append(S,w,N),d.append(p,b);function L(n){if(n===`segment`&&l.length===0){t(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(n===`range`){Te(e.map.ledCount,s,(t,n)=>{r=f(r,i(t,n,e.map.ledCount),s?`remove`:`add`),R()});return}o=n,R()}let te=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;r=f(r,u(l,t),s?`remove`:`add`)}else r=t===`toggle`?f(r,e,`toggle`):f(r,e,s||t===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of C){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),O.setAttribute(`aria-checked`,String(s)),P.setAttribute(`aria-pressed`,String(c)),P.setAttribute(`aria-checked`,String(c));let t=o===`lasso`||o===`box`?o:`tap`;e.view.setSelectionTool(t,te),e.view.selectionNearestSide=c,e.view.setSelectedLeds(r),e.view.setLockedLeds(a.size?a:null);let n=r.size,i=ee(r);y.textContent=`${n} LED${n===1?``:`s`}`+(i>1?` · ${i} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),j.disabled=(e.requireSome??!0)&&n===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),H();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)k.click();else{let e=Z.find(e=>e.key===n);e&&L(e.id)}},B=!0;function V(){B&&(B=!1,document.removeEventListener(`keydown`,z),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),d.remove())}function H(){V(),e.onCancel()}return m.addEventListener(`click`,H),e.screenEl.classList.add(`detail--selecting`),e.stage.append(d),document.addEventListener(`keydown`,z),R(),{close:V,ids:()=>[...r].sort((e,t)=>e-t),el:d}}function Ae(e,t,n=s(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return U(i<0?0:i)}function je(e,t,n,r){let i=s(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=K(Ae(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=V(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=K(Ae(e,r,i)),a.set(r,o)),o})}var Me=e=>JSON.stringify(I(e).groups);function Ne(e){G();let n=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},i=r,a=Me(r),l=H(r,n()),u=null,f=!1,p=null,g=null,v=document.createElement(`div`);v.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let S=document.createElement(`div`),C=document.createElement(`div`);C.className=`grp-head-title`,C.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,S.append(C,w);let T=o(`more`,{title:`More`,onClick:()=>Ee(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ne();if(r.groups.length===0)return;let t=s(r.groups).length;X(``,0,e,()=>L({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],T)});x.append(S,T);let E=document.createElement(`div`);E.className=`grp-banner`,E.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let k=document.createElement(`div`);k.className=`grp-empty`;let A=document.createElement(`div`);A.className=`grp-footer`;let j=c({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),M=c({label:`Save`,icon:`save`,onClick:()=>void W()});A.append(j,M);let N=c({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});N.classList.add(`grp-send`),N.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,v.append(x,E,D,k,A,N,P);function L(e,t=!0){r=e,l=H(r,n()),(!t||u!==null&&!l.byPath.has(u))&&(u=null),V()}function R(){let t=e.view();if(t){if(!f){t.setGroupColors(null);return}t.setGroupColors(je(r,l,e.map(),u))}}function V(){let t=s(r.groups);w.textContent=r.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${ne()} of ${n()} LEDs grouped`,D.innerHTML=``;for(let e of t)D.append(re(e,t));if(D.style.display=t.length?``:`none`,k.style.display=t.length?`none`:``,!t.length){k.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,k.append(e)}M.disabled=Me(r)===a,R(),e.onLayout()}function ne(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function re(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(u===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(F(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=l.byPath.get(e),s=a?a.members.length:0,c=i?B(i.ranges):[],d=a?a.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${e}`,f.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=K(Ae(r,e,t)),f.append(p),f.addEventListener(`click`,()=>ue(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(u===e));let h=document.createElement(`span`);h.className=`grp-name`+(i?``:` grp-name--implicit`),h.textContent=_(e);let g=document.createElement(`span`);g.className=`grp-count`;let v=ee(c);g.textContent=`${s} LED${s===1?``:`s`}`+(d?` · ${d} subgroup${d===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),m.append(h,g),m.addEventListener(`click`,()=>{u=u===e?null:e,V()});let y=o(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Ee(e,ie(e),y)),n.append(f,m,y),n}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>fe(e)}]}function ae(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function oe(e=``){pe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,i){let a=s(r.groups);Y({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:n(),initialParent:i,initialColor:U(a.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>pe({title:`New group`,subtitle:i?`in ${i}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,i)}),onConfirm:(n,i)=>{let a=te({...r,groups:[...r.groups,{path:n,ranges:z(e),color:i}]});u=n,L(a),t(`Group '${n}' created: ${e.length} LEDs`)}})}function ce(e){let t=r.groups.find(t=>t.path===e),n=t?B(t.ranges):[],i=new Set(n),a=l.byPath.get(e)?.members??new Uint32Array;pe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{L({...r,groups:ae(e,{ranges:z(t)})}),u=e,V()}})}function le(e,t){Y({title:t,doc:r,ledCount:n(),initialName:_(e),initialParent:b(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=d(r.groups,e,t);n!==null&&(u!==null&&(u===e||u.startsWith(e+`.`))&&(u=t+u.slice(e.length)),L({...r,groups:n}))}})}function ue(e){Ce(`Colour of ${e}`,Ae(r,e),t=>L({...r,groups:ae(e,{color:t})}))}function fe(e){let n=s(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,n,l.byPath.get(e)?.members.length??0,()=>{L({...r,groups:h(r.groups,e)},!1),t(`Deleted '${e}'`)})}function pe(t){let n=e.view();if(!n)return;p?.close();let r=u;u=null,R(),p=ke({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{p=null,t.onNext(e)},onCancel:()=>{p=null,u=r,V()}})}async function W(){let n=I({...r,mapId:e.map().mapId});await m.setGroups(e.mapId,n.groups.length?n:null),i=n,a=Me(r),V(),t(n.groups.length?`Saved ${n.groups.length} group${n.groups.length===1?``:`s`}`:`Groups cleared`)}let me=de();function he(){let i=O.client;if(!i?.isConnected){t(`No device connected`,{error:!0});return}let o=I({...r,mapId:e.map().mapId});if(g&&g.mapId!==o.mapId){t(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Oe({deviceName:i.welcome?.deviceName||`the device`,before:g?.groups?.groups??(g&&g.groupsHash===0?[]:null),deviceHasGroups:(g?.groupsHash??0)!==0,next:o,send:async()=>{Me(r)!==a&&await W();let e=await me.send(i,o,n());return g=await me.read(i).catch(()=>g),_e(),e}})}function ge(){let t=O.client;if(N.style.display=`none`,P.style.display=`none`,!t?.isConnected){g=null,_e();return}if(!me.supported(t)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}N.style.display=``,me.read(t).then(e=>{g=e,_e()}).catch(()=>{g=null,_e()}),e.onLayout()}function _e(){E.innerHTML=``;let n=I({...i,mapId:e.map().mapId}),r=n.groups.length?y(n):0,a=g!==null&&g.mapId===n.mapId&&g.groupsHash!==r;if(E.style.display=a?``:`none`,a&&g){let r=g,i=r.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,i===void 0?r.groupsHash===0?`The fixture has no groups; this map has ${n.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${n.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(c({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let n=O.client;n?.isConnected&&me.pull(n).then(async t=>{g=t,L({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await W(),_e()}).catch(e=>t(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),c({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),E.append(a,s)}e.onLayout()}return V(),{el:v,activate:()=>{f=!0,R(),ge()},deactivate:()=>{f=!1,u=null,p?.close(),p=null,V()},newGroup:()=>oe(),dirty:()=>Me(r)!==a,dispose:()=>{p?.close(),p=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=H(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=O.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:n,map:r,topology:i}=e,a=x(`Export map`,{desktop:`details`}),o=Fe(r),s=null,l=`y`,u=()=>{let e=ze(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=g({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=g({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{l=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let _=(e,r,i)=>{try{W(i(),We(n,e),r)}catch(e){t(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},v=document.createElement(`div`);v.className=`mapexport-actions`,v.append(c({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>_(`csv`,`text/csv`,()=>Ve(r,{topology:i,channels:s,up:l,groups:e.groups??null}))}),c({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>_(`lxf`,`application/json`,()=>Ue(r,{name:n,topology:i,channels:s}))})),a.body.append(d,v),qe(o).then(e=>{e&&(s=e,u())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,n,i={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let o=document.createElement(`div`);o.className=`screen screen--detail`;let s=document.createElement(`canvas`);s.className=`detail-canvas`,s.width=640,s.height=420;let l=document.createElement(`div`);l.className=`detail-meta metric`;let u=document.createElement(`div`);u.className=`detail-viewtoggles`;let d=document.createElement(`div`);d.className=`detail-stage`,d.append(s,u,l);let f=document.createElement(`div`);f.className=`detail-dock`;let h=document.createElement(`div`);h.className=`detail-toolrow`,h.addEventListener(`scroll`,Re,{passive:!0});let g=document.createElement(`div`);g.className=`detail-tools`,g.setAttribute(`role`,`group`),g.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let _=S();i.preview||g.append(_.el),h.append(g);let v=document.createElement(`div`);v.className=`detail-toolrow detail-actionrow`,v.addEventListener(`scroll`,Re,{passive:!0});let y=i.preview?g:document.createElement(`div`);i.preview||(y.className=`detail-tools detail-actions`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,`Map actions`),v.append(y));let b={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},x=null,A=null,ee=document.createElement(`div`);ee.className=`detail-panelregion`,ee.append(b.xform.el,b.topo.el,b.groups.el,b.mesh.el),i.preview||f.append(ee),f.append(h),i.preview||f.append(v);let P=document.createElement(`div`);P.className=`detail-controls`,P.append(f),o.append(d,P);let F=!1,I=!1,L=null,te,R=null,z=null,B=null,V=!1,H=.5,U={...Ye},W=null,ge=null,ye=``,G=null,be=null,K=null,q=!1,xe={coincident:!1,edges:!1,chords:!1},J=null,Y=0,Se=()=>{let e=J?.stages??[];L?.setStage(Y>0?e[Y-1]??null:null)},Ce=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},we=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(M(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(M(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Te=(e,t,n)=>{let r=b[e],i=X(t,n,t=>{let n=x===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ee=(e,n)=>n===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=n,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),t(n)},{capture:!0}),e),De=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(M(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Oe=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Z=()=>{if(!ge)return;let e=Oe(z);ge.disabled=e===`none`||e===ye},ke=()=>{G&&(G.disabled=!F)};async function Ae(){if(i.preview)return je();let t=await m.get(n);if(I)return;if(!t){P.hidden=!0,o.replaceChildren(p(`Map not found.`));return}R=t,a.textContent=R.name||`Map`,a.title=a.textContent,O.setSelectedMap(n);let c=R.map;L=new r(s,c),L.hintRightInset=()=>u.offsetWidth?u.offsetWidth+8:0,L.setTrajectory(c.trajectory??null),L.setMesh(R.mesh??null),L.start(),l.textContent=`${c.ledCount} LEDs · rms ${(R.rmsReprojPx||0).toFixed(1)} px · ${new Date(R.updatedAt).toLocaleDateString()}`,u.append(we(`grid`,`Grid`,L.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,L.showTriad,e=>Pe(`showTriad`,e)),we(`camera-path`,`Camera path`,!1,e=>{L&&(L.showTrajectory=e)})),b.mesh.content.append(ve(n,R.mesh??null,e=>L?.setMesh(e))),W=Ne({mapId:n,map:()=>R.map,topology:()=>z??R?.topology??null,view:()=>L,screenEl:o,stage:d,initial:R.groups??null,onLayout:()=>Ie()}),b.groups.content.append(W.el),g.append(Te(`xform`,`move`,`Transform`),Te(`topo`,`tree`,`Topology`),Te(`groups`,`groups`,`Groups`),Te(`mesh`,`cube`,`Digital twin`)),y.append(X(`download`,`Export`,()=>{R&&Fe(R,z??R.topology??null)}),X(`map-to-device`,`Push`,()=>void ct()));let f=R.map.leds.length===0;y.append(Ee(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),f?`This map has no solved LEDs to register a new scan to.`:null)),oe()&&y.append(Ee(X(`alert`,`Bundle`,()=>void st()),R.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Me(y,R.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(D(n))),R.topology&&R.topology.segments.length>0&&(z=C(R.topology),L.setTopology(z)),ye=Oe(R.topology??null),it(),i.topologyOpen?ze(`topo`):i.groupsOpen&&ze(`groups`)}function je(){if(R=ie(),R===null){P.hidden=!0,o.replaceChildren(p(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=R.map;L=new r(s,n),L.hintRightInset=()=>u.offsetWidth?u.offsetWidth+8:0,L.setTrajectory(n.trajectory??null),L.start();let i=ne.lastPulled()?.info;l.textContent=`${n.ledCount} LEDs`+(i?.mapped===void 0?``:` · ${i.mapped} mapped · ${i.interpolated??0} interpolated`),u.append(we(`grid`,`Grid`,L.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,L.showTriad,e=>Pe(`showTriad`,e))),R.topology&&R.topology.segments.length>0&&(z=C(R.topology),L.setTopology(z));let a=document.createElement(`p`);a.className=`detail-preview-note`,a.textContent=`Preview of the map on ${i?.deviceName??`the device`}. It hasn't been saved to your library.`;let d=c({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{d.disabled=!0;let n=O.client;if(!n?.isConnected){t(`No device connected`,{error:!0}),d.disabled=!1;return}ne.save(n).then(n=>{t(`Map saved to library`),e.navigate(`/map/${n}`)}).catch(e=>{d.disabled=!1,t(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});g.append(X(`download`,`Export`,()=>{R&&Fe(R,z??null)})),Me(g,`Calibrate`,()=>void re(t=>e.navigate(t))),P.prepend(p(a,d))}function Me(e,t,n){if(I)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=O.client,n=t?.isConnected&&N(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=E(n);u===void 0&&r.remove(),l(u),k(n).then(e=>{c===o&&l(e)})}let c=O.subscribe(s);te=()=>{o++,c()},s()}function Pe(e,t){L&&(L[e]=t)}let Fe=async(e,t)=>{let r=(await m.get(n).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:t,groups:r})};function Ie(){let e=x?b[x].content.offsetHeight:0;ee.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){_.position(x?b[x].tool:null)}function Re(){for(let[e,t]of[[h,g],[v,y]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=x?b[x]:null,n=e?b[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),x=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(b)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),o.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?W?.activate():W?.deactivate(),Ie(),Le(),e===`topo`&&z===null&&at()}let Be=!1;function Q(){F=!0,Z(),ke()}function Ve(e){if(R===null)return;let t=pe(R.map,z??void 0,e);R.map=t.map,t.topology&&(z=t.topology),L?.update(R.map),z&&L?.setTopology(z),Q()}function He(e){if(R===null)return;let t=Ue(),n=R.map,r=z??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=pe(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(R.map=n,r&&(z=r),L?.update(R.map),z&&L?.setTopology(z),Q())}function Ue(){let e=R?le(R.map):null;return e?e.centroid:[0,0,0]}function We(){if(R===null)return;let e=fe(R.map,z??void 0);R.map=e.map,e.topology&&(z=e.topology),L?.update(R.map),z&&L?.setTopology(z),Q(),t(`Centered on origin`)}function Ge(){if(R===null)return;let e=ue(R.map,z??void 0);R.map=e.map,e.topology&&(z=e.topology),L?.update(R.map),z&&L?.setTopology(z),Q(),t(`Scaled to unit box`)}async function Ke(){let e=await m.get(n);e&&(R=e,z=e.topology&&e.topology.segments.length>0?e.topology:null,L?.update(R.map),L?.setTopology(z),F=!1,Z(),ke(),t(`Reverted edits`))}async function qe(){R===null||!F||(await m.setMap(n,R.map,z??void 0),F=!1,ke(),ye=Oe(z),Z(),t(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=c({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));G=X(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,We),X(`autoscale`,`Autoscale`,Ge),X(`reset`,`Reset`,()=>void Ke()),G),b.xform.content.append(t,n,r,i),ke()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!q){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(J===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=J;$.textContent=_e(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${he(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=b.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=j({label:`Cleanup`,min:0,max:1,step:.02,value:H,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{H=e,at()}});e.append(n.el),be=n.el,K=n.input;let r=De(`Fine-tune`,V),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=V?``:`none`;let a=()=>{be?.classList.toggle(`k-slider--disabled`,V),K&&(K.disabled=V)};a(),r.addEventListener(`click`,()=>{V=!V,i.style.display=V?``:`none`,r.classList.toggle(`topo-disclosure--open`,V),r.setAttribute(`aria-expanded`,String(V)),a()});let o=(e,t,n,r,a)=>{i.append(j({label:t,min:n,max:r,step:a,value:U[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{U[e]=t,at(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,et);let s=De(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,s.classList.toggle(`topo-disclosure--open`,l),s.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ce(e,!1,e=>{xe[t]=e,L?.setDebugOverlay(J,xe)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:J?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=j({label:`Stage`,min:0,max:p.length,step:1,value:Y,format:m,onInput:e=>{Y=e,Se()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!q),h.el.classList.toggle(`topo-debug-layers--off`,!q)};g();let _=Ce(`Diagnostics`,q,e=>{q=e,g(),e?at():(J=null,Y=0,h.input.value=`0`,h.setValueText(m(0)),L?.setStage(null),L?.setDebugOverlay(null,xe),rt())});u.append(_,d,h.el,$,tt,nt),e.append(s,u),rt(),ge=c({label:`Save`,icon:`save`,onClick:()=>void ot()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(ge),e.append(v),Z()}async function at(e=!1){if(R===null||L===null)return;let n=R.map,r=e||V?{...U}:Xe(H,U);q&&(r.debug=!0),B?.abort();let i=new AbortController;B=i;let a=window.setTimeout(()=>{B===i&&(et.style.display=``)},300);try{let e=await w(n,r,{signal:i.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(i.signal.aborted)return;e.mapId=n.mapId,z=C(e),L.setTopology(z),J=q?e.debug??null:null,L.setDebugOverlay(J,xe),Se(),rt(),Z();let t=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${t} verts · ${a.toFixed(2)} m · ${e.associations.length}/${n.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||t(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{B===i&&(B=null,clearTimeout(a),et.style.display=`none`)}}async function ot(){if(z===null||z.segments.length===0){t(`No topology to save`,{error:!0});return}await m.setTopology(n,z),R&&(R.topology=z),ye=Oe(z),Z(),t(`Topology saved`)}async function st(){if(!R)return;let e=await m.getObservations(n);if(!e){t(`This map kept no capture data`,{error:!0});return}let r=se({name:R.name,map:R.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:T.version??null,gitCommit:T.gitCommit,gitDirty:T.gitDirty},solver:{version:null,wasmSha256:null},device:ae()}),i=await ce.save(r);t(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}async function ct(){let e=O.client;if(e===null||!e.isConnected){t(`No device connected`,{error:!0}),me();return}if(R!==null)try{await e.submitMap(R.map),z&&z.segments.length>0&&await e.submitTopology(z);let r=(await m.get(n))?.groups??null,i=de();r&&r.groups.length>0&&i.supported(e)?(await i.send(e,{...r,mapId:R.map.mapId},R.map.ledCount),t(`Sent to device with ${r.groups.length} LED group${r.groups.length===1?``:`s`}`)):t(`Sent to device`)}catch(e){t(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:o,title:a,details:P,onMount:()=>{A=new ResizeObserver(()=>{Re(),x&&(Ie(),Le())}),A.observe(h),A.observe(g),i.preview||(A.observe(v),A.observe(y)),Ae()},onUnmount:()=>{I=!0,A?.disconnect(),te?.(),B?.abort(),W?.dispose(),L?.stop(),L=null}}}export{Qe as MapDetailScreen};