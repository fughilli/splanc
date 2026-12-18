import{$ as e,$o as t,An as n,Cn as r,Dn as i,En as a,Fr as o,Ft as s,Gn as c,Go as l,Ir as u,It as d,J as f,Jc as p,Ko as m,Mr as h,On as g,Pr as _,Sn as v,Tn as y,Un as b,W as x,Zo as S,as as ee,bn as C,cs as w,fs as T,gn as E,jn as D,kn as O,ns as k,q as A,qo as j,vn as M,wn as N,xn as P,yn as F}from"./app-startup-ZBImwRWb.js";import{a as I,c as L,i as te,l as R,n as z,o as B,r as V,s as H,t as U}from"./ledGroups-DAPETH7V.js";import{o as ne,r as re,s as ie}from"./deviceMapCard-DkdwM8yf.js";import{m as ae,o as oe,p as se,r as ce}from"./captureBundleStore-CHYR9nJQ.js";import{a as le,i as ue,n as de,o as fe,s as pe}from"./groupDevice-D9kFhijZ.js";import{r as me}from"./deviceSheet-DImmq1uA.js";import{t as W}from"./saveFile-CHdo0iew.js";function he(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ge(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function _e(e){let t=e.coincident.length,n=ge(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${he(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function ve(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),i.append(a,o,s,c,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(c.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(l({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),l({label:`Save mesh`,onClick:()=>{E.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>w(String(e),{error:!0}))}}),l({label:`Remove mesh`,variant:`danger`,onClick:()=>{E.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>w(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){w(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=b(new Uint8Array(t),e.name),f(),d()}).catch(e=>w(String(e),{error:!0})).finally(()=>{s.value=``})}}),f(),i}var ye=!1;function G(){if(ye||typeof document>`u`)return;ye=!0;let e=document.createElement(`style`);e.textContent=be,document.head.appendChild(e)}var be=`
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
  left: var(--sp-2);
  right: var(--sp-2);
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
`;function K(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var q=Array.from({length:12},(e,t)=>U(t));function xe(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(y(n,r))return`A group can't go inside itself.`;if(O(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=O(e.groups,r,n);return J({...e,groups:i},t,n)}return F(e.groups).includes(n)?`There's already a group called '${n}'.`:J({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function J(e,t,n){let r=R(e,Math.max(1,t)).filter(e=>(e.path===void 0||y(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Y(e){G();let n=!1,r=t(e.title,{onClose:()=>{n||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let u=document.createElement(`div`);u.className=`gsheet-err`,u.setAttribute(`role`,`alert`),a.append(o,s,c,u);let d=document.createElement(`label`);d.className=`gsheet-field`;let p=document.createElement(`span`);p.textContent=`Inside`;let m=document.createElement(`select`),h=document.createElement(`option`);h.value=``,h.textContent=`Top level`,m.append(h);for(let t of F(e.doc.groups)){if(e.moving!==void 0&&y(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,m.append(n)}m.value=e.initialParent??``,d.append(p,m),i.append(a,d);let g=e.initialColor??q[0],_=null;e.showColor!==!1&&(_=Se(g,e=>g=e).el,i.append(_));let v=l({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(v),e.onBack&&b.append(l({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,r.close(),e.onBack?.()}})),i.append(b),r.body.append(i);let x=()=>{let e=L(s.value);return m.value?e?`${m.value}.${e}`:`${m.value}.`:e},S=()=>{let t=x(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?xe(e.doc,e.ledCount,t,e.moving):null;u.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),v.disabled=!n||r!==null};return s.addEventListener(`input`,S),m.addEventListener(`change`,S),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!v.disabled&&v.click()}),v.addEventListener(`click`,()=>{let t=x();xe(e.doc,e.ledCount,t,e.moving)===null&&(n=!0,r.close(),e.onConfirm(t,g))}),S(),f()||requestAnimationFrame(()=>s.focus()),{close:r.close}}function Se(t,n){let r=document.createElement(`div`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=`Colour`;let a=document.createElement(`div`);a.className=`gsheet-swatches`,a.setAttribute(`role`,`radiogroup`),a.setAttribute(`aria-label`,`Colour`);let o=t,s=[],c=()=>{for(let e of s)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===o))};for(let e of q){let t=document.createElement(`button`);t.type=`button`,t.className=`gsheet-swatch`,t.setAttribute(`role`,`radio`),t.setAttribute(`aria-label`,K(e)),t.dataset.c=String(e),t.style.background=K(e),t.addEventListener(`click`,()=>{o=e,c(),n(e)}),s.push(t),a.append(t)}let l=document.createElement(`div`);l.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=A({value:u(o),title:`Group colour`,display:e,onInput:e=>{o=d(e),c(),n(o)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,l.append(f.el,p),c(),r.append(i,a,l),{el:r}}function Ce(e,n,r){G();let i=t(e),a=document.createElement(`div`);a.className=`gsheet`;let o=n;a.append(Se(n,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(l({label:`Use this colour`,block:!0,onClick:()=>{i.close(),r(o)}})),a.append(s),i.body.append(a)}function we(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function X(e,n,r,i,a=we(e,n,r)){G();let o=t(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let c=document.createElement(`p`);c.className=`gsheet-msg`,c.style.margin=`0`,c.textContent=a;let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(l({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),l({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(c,u,d),o.body.append(s)}function Te(e,n,r){G();let i=t(n?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let c=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),s.append(r),a},u=c(`From LED`,0),d=c(`To LED`,Math.max(0,e-1)),f=document.createElement(`div`);f.className=`gsheet-btns`,f.append(l({label:n?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),r(Number(u.value),Number(d.value))}})),a.append(o,s,f),i.body.append(a)}function Ee(e,n,r){G();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(T(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(f()){let r=t(e),a=document.createElement(`div`);a.className=`gsheet gmenu-list`,a.style.gap=`var(--sp-2)`;for(let e of n){let t=i(e,r.close);t.style.minHeight=`48px`,a.append(t)}r.body.append(a);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,e);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of n)a.append(i(e,s));document.body.append(a);let c=r.getBoundingClientRect(),l=a.offsetWidth,u=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,a.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function De(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Oe(e){G();let n=t(`Send groups to device`),i=document.createElement(`div`);i.className=`gsheet gsheet--send`;let a=document.createElement(`p`);a.className=`gsheet-msg`,a.style.margin=`0`,a.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let o=r(e.before??[],e.next.groups),s=document.createElement(`ul`);s.className=`gsheet-diff`;let c=De(o),u=[`add`,`rem`,`chg`],d=[o.added.length,o.removed.length,o.changed.length],f=0;if(d.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=u[t],n.textContent=c[f++],s.append(n)}),e.before===null&&e.deviceHasGroups){s.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,s.append(e)}else if(c.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,s.append(e)}let p=document.createElement(`p`);p.className=`gsheet-note`,p.textContent=`A running effect that uses groups switches to the new ones between frames.`;let m=document.createElement(`pre`);m.className=`gsheet-report`,m.style.display=`none`;let h=l({label:`Send`,icon:`map-to-device`,block:!0}),g=l({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});h.addEventListener(`click`,()=>{h.disabled=!0,h.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{m.style.display=``,m.textContent=e.join(`
`)||`Sent.`,h.style.display=`none`,g.querySelector(`span`).textContent=`Done`}).catch(e=>{m.style.display=``,m.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,h.disabled=!1,h.querySelector(`span`).textContent=`Try again`})});let _=document.createElement(`div`);_.className=`gsheet-btns`,_.append(h,g),i.append(a,s,p,m,_),n.body.append(i)}var Z=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function ke(e){G();let t=e.map.leds.map(e=>e.id),r=new Set(e.initial??[]),i=new Set(e.locked??[]),a=`lasso`,o=!1,s=!0,c=e.topology?.associations??[],l=document.createElement(`div`);l.className=`gsel`;let u=document.createElement(`div`);u.className=`gsel-top`;let d=document.createElement(`button`);d.type=`button`,d.className=`k-btn k-btn--quiet gsel-cancel`,d.append(T(`close`));let f=document.createElement(`span`);f.textContent=`Cancel`,d.append(f);let p=document.createElement(`div`);p.className=`gsel-title`;let m=document.createElement(`b`);m.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let h=document.createElement(`span`);h.className=`gsel-count`,h.setAttribute(`aria-live`,`polite`),p.append(m,h),u.append(d,p);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(T(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},y=document.createElement(`div`);y.className=`gsel-row gsel-tools`;let b=new Map;for(let e of Z){let t=v(e.label,e.icon,()=>L(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&c.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),b.set(e.id,t),y.append(t)}let x=document.createElement(`div`);x.className=`gsel-row gsel-actions`;let S=document.createElement(`div`);S.className=`gsel-seg`,S.setAttribute(`role`,`radiogroup`),S.setAttribute(`aria-label`,`Add or remove`),S.setAttribute(`data-layout-joined`,``);let ee=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{o=t,R()}),n},E=ee(`Add`,!1),O=ee(`Remove`,!0);S.append(E,O);let k=v(`Invert`,`invert`,()=>{r=N(r,t),R()});k.title=`Invert (I)`;let A=v(`Clear`,`eraser`,()=>{r=new Set,R()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=e.nextLabel,j.title=`${e.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let t=[...r].sort((e,t)=>e-t);V(),e.onNext(t)}),x.append(S,k,A,j);let M=document.createElement(`div`);M.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(T(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{s=!s,R()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,M.append(P,I),_.append(y,x,M),l.append(u,_);function L(t){if(t===`segment`&&c.length===0){w(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Te(e.map.ledCount,o,(t,n)=>{r=C(r,g(t,n,e.map.ledCount),o?`remove`:`add`),R()});return}a=t,R()}let te=(e,t)=>{if(a===`segment`){let t=e[0];if(t===void 0)return;r=C(r,D(c,t),o?`remove`:`add`)}else r=t===`toggle`?C(r,e,`toggle`):C(r,e,o||t===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of b){let n=e===a;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!o)),O.setAttribute(`aria-checked`,String(o)),P.setAttribute(`aria-pressed`,String(s)),P.setAttribute(`aria-checked`,String(s));let t=a===`lasso`||a===`box`?a:`tap`;e.view.setSelectionTool(t,te),e.view.selectionNearestSide=s,e.view.setSelectedLeds(r),e.view.setLockedLeds(i.size?i:null);let c=r.size,l=n(r);h.textContent=`${c} LED${c===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),j.disabled=(e.requireSome??!0)&&c===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),H();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)k.click();else{let e=Z.find(e=>e.key===n);e&&L(e.id)}},B=!0;function V(){B&&(B=!1,document.removeEventListener(`keydown`,z),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),l.remove())}function H(){V(),e.onCancel()}return d.addEventListener(`click`,H),e.screenEl.classList.add(`detail--selecting`),e.stage.append(l),document.addEventListener(`keydown`,z),R(),{close:V,ids:()=>[...r].sort((e,t)=>e-t),el:l}}function Ae(e,t,n=F(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return U(i<0?0:i)}function je(e,t,n,r){let i=F(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=K(Ae(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=V(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=K(Ae(e,r,i)),a.set(r,o)),o})}var Me=e=>JSON.stringify(I(e).groups);function Ne(e){G();let t=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},o=r,s=Me(r),u=H(r,t()),d=null,f=!1,p=null,m=null,h=document.createElement(`div`);h.className=`grp-panel`;let g=document.createElement(`div`);g.className=`grp-head`;let _=document.createElement(`div`),y=document.createElement(`div`);y.className=`grp-head-title`,y.textContent=`Groups`;let b=document.createElement(`div`);b.className=`grp-head-meta`,_.append(y,b);let ee=S(`more`,{title:`More`,onClick:()=>Ee(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ne();if(r.groups.length===0)return;let t=F(r.groups).length;X(``,0,e,()=>L({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],ee)});g.append(_,ee);let C=document.createElement(`div`);C.className=`grp-banner`,C.style.display=`none`;let T=document.createElement(`ul`);T.className=`grp-tree`,T.setAttribute(`aria-label`,`LED groups`);let D=document.createElement(`div`);D.className=`grp-empty`;let k=document.createElement(`div`);k.className=`grp-footer`;let A=l({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),j=l({label:`Save`,icon:`save`,onClick:()=>void me()});k.append(A,j);let M=l({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>he()});M.classList.add(`grp-send`),M.style.display=`none`;let N=document.createElement(`p`);N.className=`gsheet-note`,N.style.display=`none`,h.append(g,C,T,D,k,M,N);function L(e,n=!0){r=e,u=H(r,t()),(!n||d!==null&&!u.byPath.has(d))&&(d=null),V()}function R(){let t=e.view();if(t){if(!f){t.setGroupColors(null);return}t.setGroupColors(je(r,u,e.map(),d))}}function V(){let n=F(r.groups);b.textContent=r.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${ne()} of ${t()} LEDs grouped`,T.innerHTML=``;for(let e of n)T.append(re(e,n));if(T.style.display=n.length?``:`none`,D.style.display=n.length?`none`:``,!n.length){D.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,D.append(e)}j.disabled=Me(r)===s,R(),e.onLayout()}function ne(){let e=new Set;for(let t of u.byPath.values())for(let n of t.members)e.add(n);return e.size}function re(e,t){let i=document.createElement(`li`);i.className=`grp-row`+(d===e?` grp-row--focus`:``),i.style.setProperty(`--grp-depth`,String(v(e))),i.dataset.path=e;let o=r.groups.find(t=>t.path===e),s=u.byPath.get(e),c=s?s.members.length:0,l=o?B(o.ranges):[],f=s?s.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=K(Ae(r,e,t)),p.append(m),p.addEventListener(`click`,()=>ue(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(d===e));let g=document.createElement(`span`);g.className=`grp-name`+(o?``:` grp-name--implicit`),g.textContent=a(e);let _=document.createElement(`span`);_.className=`grp-count`;let y=n(l);_.textContent=`${c} LED${c===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(y>1?` · ${y} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{d=d===e?null:e,V()});let b=S(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>Ee(e,ie(e),b)),i.append(p,h,b),i}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>fe(e)}]}function ae(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function oe(e=``){pe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,n){let i=F(r.groups);Y({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:t(),initialParent:n,initialColor:U(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>pe({title:`New group`,subtitle:n?`in ${n}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,n)}),onConfirm:(t,n)=>{let i=te({...r,groups:[...r.groups,{path:t,ranges:z(e),color:n}]});d=t,L(i),w(`Group '${t}' created: ${e.length} LEDs`)}})}function ce(e){let t=r.groups.find(t=>t.path===e),n=t?B(t.ranges):[],i=new Set(n),a=u.byPath.get(e)?.members??new Uint32Array;pe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{L({...r,groups:ae(e,{ranges:z(t)})}),d=e,V()}})}function le(e,n){Y({title:n,doc:r,ledCount:t(),initialName:a(e),initialParent:i(e),moving:e,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=O(r.groups,e,t);n!==null&&(d!==null&&(d===e||d.startsWith(e+`.`))&&(d=t+d.slice(e.length)),L({...r,groups:n}))}})}function ue(e){Ce(`Colour of ${e}`,Ae(r,e),t=>L({...r,groups:ae(e,{color:t})}))}function fe(e){let t=F(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;X(e,t,u.byPath.get(e)?.members.length??0,()=>{L({...r,groups:P(r.groups,e)},!1),w(`Deleted '${e}'`)})}function pe(t){let n=e.view();if(!n)return;p?.close();let r=d;d=null,R(),p=ke({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{p=null,t.onNext(e)},onCancel:()=>{p=null,d=r,V()}})}async function me(){let t=I({...r,mapId:e.map().mapId});await E.setGroups(e.mapId,t.groups.length?t:null),o=t,s=Me(r),V(),w(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let W=de();function he(){let n=c.client;if(!n?.isConnected){w(`No device connected`,{error:!0});return}let i=I({...r,mapId:e.map().mapId});if(m&&m.mapId!==i.mapId){w(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Oe({deviceName:n.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:i,send:async()=>{Me(r)!==s&&await me();let e=await W.send(n,i,t());return m=await W.read(n).catch(()=>m),_e(),e}})}function ge(){let t=c.client;if(M.style.display=`none`,N.style.display=`none`,!t?.isConnected){m=null,_e();return}if(!W.supported(t)){N.style.display=``,N.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}M.style.display=``,W.read(t).then(e=>{m=e,_e()}).catch(()=>{m=null,_e()}),e.onLayout()}function _e(){C.innerHTML=``;let t=I({...o,mapId:e.map().mapId}),n=t.groups.length?x(t):0,r=m!==null&&m.mapId===t.mapId&&m.groupsHash!==n;if(C.style.display=r?``:`none`,r&&m){let n=m,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(l({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=c.client;t?.isConnected&&W.pull(t).then(async t=>{m=t,L({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),_e()}).catch(e=>w(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),l({label:`Send mine`,icon:`map-to-device`,onClick:()=>he()})),C.append(i,o)}e.onLayout()}return V(),{el:h,activate:()=>{f=!0,R(),ge()},deactivate:()=>{f=!1,d=null,p?.close(),p=null,V()},newGroup:()=>oe(),dirty:()=>Me(r)!==s,dispose:()=>{p?.close(),p=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=H(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=c.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:n,map:r,topology:i}=e,a=t(`Export map`,{desktop:`details`}),o=Fe(r),s=null,c=`y`,u=()=>{let e=ze(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=j({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=j({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{c=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let g=(e,t,r)=>{try{W(r(),We(n,e),t)}catch(e){w(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(l({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>g(`csv`,`text/csv`,()=>Ve(r,{topology:i,channels:s,up:c,groups:e.groups??null}))}),l({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>g(`lxf`,`application/json`,()=>Ue(r,{name:n,topology:i,channels:s}))})),a.body.append(d,_),qe(o).then(e=>{e&&(s=e,u())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,t,n={}){let r=document.createElement(`span`);r.className=`detail-title`,r.textContent=n.preview?`Device map`:n.topologyOpen?`Topology`:n.groupsOpen?`Groups`:`Map`;let i=document.createElement(`div`);i.className=`screen screen--detail`;let a=document.createElement(`canvas`);a.className=`detail-canvas`,a.width=640,a.height=420;let f=document.createElement(`div`);f.className=`detail-meta metric`;let g=document.createElement(`div`);g.className=`detail-viewtoggles`;let v=document.createElement(`div`);v.className=`detail-stage`,v.append(a,g,f);let y=document.createElement(`div`);y.className=`detail-dock`;let b=document.createElement(`div`);b.className=`detail-toolrow`,b.addEventListener(`scroll`,Re,{passive:!0});let x=document.createElement(`div`);x.className=`detail-tools`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,n.preview?`Map actions`:`Map editor tools`);let S=ee();n.preview||x.append(S.el),b.append(x);let C=document.createElement(`div`);C.className=`detail-toolrow detail-actionrow`,C.addEventListener(`scroll`,Re,{passive:!0});let D=n.preview?x:document.createElement(`div`);n.preview||(D.className=`detail-tools detail-actions`,D.setAttribute(`role`,`group`),D.setAttribute(`aria-label`,`Map actions`),C.append(D));let O={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},A=null,j=null,N=document.createElement(`div`);N.className=`detail-panelregion`,N.append(O.xform.el,O.topo.el,O.groups.el,O.mesh.el),n.preview||y.append(N),y.append(b),n.preview||y.append(C);let P=document.createElement(`div`);P.className=`detail-controls`,P.append(y),i.append(v,P);let F=!1,I=!1,L=null,te,R=null,z=null,B=null,V=!1,H=.5,U={...Ye},W=null,ge=null,ye=``,G=null,be=null,K=null,q=!1,xe={coincident:!1,edges:!1,chords:!1},J=null,Y=0,Se=()=>{let e=J?.stages??[];L?.setStage(Y>0?e[Y-1]??null:null)},Ce=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},we=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(T(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(T(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Te=(e,t,n)=>{let r=O[e],i=X(t,n,t=>{let n=A===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Ee=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),w(t)},{capture:!0}),e),De=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(T(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Oe=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Z=()=>{if(!ge)return;let e=Oe(z);ge.disabled=e===`none`||e===ye},ke=()=>{G&&(G.disabled=!F)};async function Ae(){if(n.preview)return je();let o=await E.get(t);if(I)return;if(!o){P.hidden=!0,i.replaceChildren(m(`Map not found.`));return}R=o,r.textContent=R.name||`Map`,r.title=r.textContent,c.setSelectedMap(t);let s=R.map;L=new M(a,s),L.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,L.setTrajectory(s.trajectory??null),L.setMesh(R.mesh??null),L.start(),f.textContent=`${s.ledCount} LEDs · rms ${(R.rmsReprojPx||0).toFixed(1)} px · ${new Date(R.updatedAt).toLocaleDateString()}`,g.append(we(`grid`,`Grid`,L.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,L.showTriad,e=>Pe(`showTriad`,e)),we(`camera-path`,`Camera path`,!1,e=>{L&&(L.showTrajectory=e)})),O.mesh.content.append(ve(t,R.mesh??null,e=>L?.setMesh(e))),W=Ne({mapId:t,map:()=>R.map,topology:()=>z??R?.topology??null,view:()=>L,screenEl:i,stage:v,initial:R.groups??null,onLayout:()=>Ie()}),O.groups.content.append(W.el),x.append(Te(`xform`,`move`,`Transform`),Te(`topo`,`tree`,`Topology`),Te(`groups`,`groups`,`Groups`),Te(`mesh`,`cube`,`Digital twin`)),D.append(X(`download`,`Export`,()=>{R&&Fe(R,z??R.topology??null)}),X(`map-to-device`,`Push`,()=>void ct()));let l=R.map.leds.length===0;D.append(Ee(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),l?`This map has no solved LEDs to register a new scan to.`:null)),oe()&&D.append(Ee(X(`alert`,`Bundle`,()=>void st()),R.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Me(D,R.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(h(t))),R.topology&&R.topology.segments.length>0&&(z=d(R.topology),L.setTopology(z)),ye=Oe(R.topology??null),it(),n.topologyOpen?ze(`topo`):n.groupsOpen&&ze(`groups`)}function je(){if(R=ie(),R===null){P.hidden=!0,i.replaceChildren(m(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=R.map;L=new M(a,t),L.hintRightInset=()=>g.offsetWidth?g.offsetWidth+8:0,L.setTrajectory(t.trajectory??null),L.start();let n=ne.lastPulled()?.info;f.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),g.append(we(`grid`,`Grid`,L.showGrid,e=>Pe(`showGrid`,e)),we(`triad`,`World triad`,L.showTriad,e=>Pe(`showTriad`,e))),R.topology&&R.topology.segments.length>0&&(z=d(R.topology),L.setTopology(z));let r=document.createElement(`p`);r.className=`detail-preview-note`,r.textContent=`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=l({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let t=c.client;if(!t?.isConnected){w(`No device connected`,{error:!0}),o.disabled=!1;return}ne.save(t).then(t=>{w(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{o.disabled=!1,w(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});x.append(X(`download`,`Export`,()=>{R&&Fe(R,z??null)})),Me(x,`Calibrate`,()=>void re(t=>e.navigate(t))),P.prepend(m(r,o))}function Me(e,t,n){if(I)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,s=0;function l(){let t=c.client,n=t?.isConnected&&o(t.welcome)?t:null,l=n?.welcome?.sessionId;if(n===i&&l===a)return;i=n,a=l;let d=++s,f=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let p=u(n);p===void 0&&r.remove(),f(p),_(n).then(e=>{d===s&&f(e)})}let d=c.subscribe(l);te=()=>{s++,d()},l()}function Pe(e,t){L&&(L[e]=t)}let Fe=async(e,n)=>{let r=(await E.get(t).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:n,groups:r})};function Ie(){let e=A?O[A].content.offsetHeight:0;N.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){S.position(A?O[A].tool:null)}function Re(){for(let[e,t]of[[b,x],[C,D]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=A?O[A]:null,n=e?O[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),A=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(O)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&j?.unobserve(t.content),n&&j?.observe(n.content),i.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?W?.activate():W?.deactivate(),Ie(),Le(),e===`topo`&&z===null&&at()}let Be=!1;function Q(){F=!0,Z(),ke()}function Ve(e){if(R===null)return;let t=pe(R.map,z??void 0,e);R.map=t.map,t.topology&&(z=t.topology),L?.update(R.map),z&&L?.setTopology(z),Q()}function He(e){if(R===null)return;let t=Ue(),n=R.map,r=z??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=pe(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(R.map=n,r&&(z=r),L?.update(R.map),z&&L?.setTopology(z),Q())}function Ue(){let e=R?le(R.map):null;return e?e.centroid:[0,0,0]}function We(){if(R===null)return;let e=fe(R.map,z??void 0);R.map=e.map,e.topology&&(z=e.topology),L?.update(R.map),z&&L?.setTopology(z),Q(),w(`Centered on origin`)}function Ge(){if(R===null)return;let e=ue(R.map,z??void 0);R.map=e.map,e.topology&&(z=e.topology),L?.update(R.map),z&&L?.setTopology(z),Q(),w(`Scaled to unit box`)}async function Ke(){let e=await E.get(t);e&&(R=e,z=e.topology&&e.topology.segments.length>0?e.topology:null,L?.update(R.map),L?.setTopology(z),F=!1,Z(),ke(),w(`Reverted edits`))}async function qe(){R===null||!F||(await E.setMap(t,R.map,z??void 0),F=!1,ke(),ye=Oe(z),Z(),w(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=l({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));G=X(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,We),X(`autoscale`,`Autoscale`,Ge),X(`reset`,`Reset`,()=>void Ke()),G),O.xform.content.append(t,n,r,i),ke()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!q){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(J===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=J;$.textContent=_e(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${he(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=O.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=k({label:`Cleanup`,min:0,max:1,step:.02,value:H,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{H=e,at()}});e.append(n.el),be=n.el,K=n.input;let r=De(`Fine-tune`,V),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=V?``:`none`;let a=()=>{be?.classList.toggle(`k-slider--disabled`,V),K&&(K.disabled=V)};a(),r.addEventListener(`click`,()=>{V=!V,i.style.display=V?``:`none`,r.classList.toggle(`topo-disclosure--open`,V),r.setAttribute(`aria-expanded`,String(V)),a()});let o=(e,t,n,r,a)=>{i.append(k({label:t,min:n,max:r,step:a,value:U[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{U[e]=t,at(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,et);let s=De(`Debug`,!1),c=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,u.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Ce(e,!1,e=>{xe[t]=e,L?.setDebugOverlay(J,xe)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:J?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=k({label:`Stage`,min:0,max:p.length,step:1,value:Y,format:m,onInput:e=>{Y=e,Se()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!q),h.el.classList.toggle(`topo-debug-layers--off`,!q)};g();let _=Ce(`Diagnostics`,q,e=>{q=e,g(),e?at():(J=null,Y=0,h.input.value=`0`,h.setValueText(m(0)),L?.setStage(null),L?.setDebugOverlay(null,xe),rt())});u.append(_,d,h.el,$,tt,nt),e.append(s,u),rt(),ge=l({label:`Save`,icon:`save`,onClick:()=>void ot()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(ge),e.append(v),Z()}async function at(e=!1){if(R===null||L===null)return;let t=R.map,n=e||V?{...U}:Xe(H,U);q&&(n.debug=!0),B?.abort();let r=new AbortController;B=r;let i=window.setTimeout(()=>{B===r&&(et.style.display=``)},300);try{let e=await s(t,n,{signal:r.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,z=d(e),L.setTopology(z),J=q?e.debug??null:null,L.setDebugOverlay(J,xe),Se(),rt(),Z();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||w(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{B===r&&(B=null,clearTimeout(i),et.style.display=`none`)}}async function ot(){if(z===null||z.segments.length===0){w(`No topology to save`,{error:!0});return}await E.setTopology(t,z),R&&(R.topology=z),ye=Oe(z),Z(),w(`Topology saved`)}async function st(){if(!R)return;let e=await E.getObservations(t);if(!e){w(`This map kept no capture data`,{error:!0});return}let n=se({name:R.name,map:R.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:p.version??null,gitCommit:p.gitCommit,gitDirty:p.gitDirty},solver:{version:null,wasmSha256:null},device:ae()}),r=await ce.save(n);w(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function ct(){let e=c.client;if(e===null||!e.isConnected){w(`No device connected`,{error:!0}),me();return}if(R!==null)try{await e.submitMap(R.map),z&&z.segments.length>0&&await e.submitTopology(z);let n=(await E.get(t))?.groups??null,r=de();n&&n.groups.length>0&&r.supported(e)?(await r.send(e,{...n,mapId:R.map.mapId},R.map.ledCount),w(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):w(`Sent to device`)}catch(e){w(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:i,title:r,details:P,onMount:()=>{j=new ResizeObserver(()=>{Re(),A&&(Ie(),Le())}),j.observe(b),j.observe(x),n.preview||(j.observe(C),j.observe(D)),Ae()},onUnmount:()=>{I=!0,j?.disconnect(),te?.(),B?.abort(),W?.dispose(),L?.stop(),L=null}}}export{Qe as MapDetailScreen};