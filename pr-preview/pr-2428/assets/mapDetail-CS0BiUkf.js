import{Al as e,An as t,Bi as n,Cn as r,Dl as i,Dn as a,En as o,Fi as s,Fn as c,Ii as l,In as u,Ln as d,Mi as f,Mn as p,Nn as m,No as h,On as g,Pi as _,Pl as v,Pn as y,Qd as b,Rn as x,Rt as ee,Tn as S,Ui as te,Vi as C,X as w,Y as T,Yn as E,fr as D,hl as O,jn as k,kn as ne,kr as A,ml as j,pl as M,wl as N,xl as P,yl as F,zi as re,zt as I}from"./app-startup-CM0NYBQ7.js";import{a as L,c as R,i as ie,l as ae,n as z,o as B,r as V,s as oe,t as H}from"./ledGroups-DAPETH7V.js";import{o as se,r as ce,s as le}from"./deviceMapCard-65zVvyQ6.js";import{a as ue,m as de,p as fe,t as pe}from"./debugMode-8F1JECOZ.js";import{t as U}from"./saveFile-CHdo0iew.js";import{n as W,t as me}from"./mapNotOnLamp-GdhzOM-0.js";import{a as he,i as ge,n as _e,o as ve,s as ye}from"./groupDevice-BzNZJ6JS.js";import{r as be}from"./deviceSheet-MbKMr2TU.js";function xe(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function Se(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Ce(e){let t=e.coincident.length,n=Se(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${xe(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function we(t,n,i){let a=n?structuredClone(n):null,o=document.createElement(`div`);o.className=`mesh-panel`;let s=document.createElement(`div`);s.className=`topo-head`,s.textContent=`Digital twin · mesh overlay`;let c=document.createElement(`p`);c.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let l=document.createElement(`input`);l.type=`file`,l.accept=`.obj,.stl`,l.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),o.append(s,c,l,u,d);let f=()=>{i(a),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!a){d.textContent=`No mesh attached`;return}d.textContent=`${a.name} · ${a.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?a.scale:a[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!a||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?a.scale=t:a[e][n]=t,f())}),t.append(r),u.append(t)}}let n=document.createElement(`label`),o=document.createElement(`input`);o.type=`checkbox`,o.checked=a.visible,n.append(o,` Show mesh`),o.addEventListener(`change`,()=>{a&&(a.visible=o.checked,f())}),n.className=`mesh-visible`;let s=document.createElement(`div`);s.className=`topo-btns mesh-btns`,u.append(n,s),s.append(M({label:`Reset alignment`,onClick:()=>{a&&(a.translation=[0,0,0],a.rotation=[0,0,0],a.scale=1,p(),f())}}),M({label:`Save mesh`,onClick:()=>{r.setMesh(t,a).then(()=>{d.textContent=`Mesh saved`}).catch(t=>e(String(t),{error:!0}))}}),M({label:`Remove mesh`,variant:`danger`,onClick:()=>{r.setMesh(t,null).then(()=>{a=null,i(null),p()}).catch(t=>e(String(t),{error:!0}))}}))}return l.addEventListener(`change`,()=>{let t=l.files?.[0];if(t){if(t.size>20*1024*1024){e(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),l.value=``;return}t.arrayBuffer().then(e=>{a=D(new Uint8Array(e),t.name),p(),f()}).catch(t=>e(String(t),{error:!0})).finally(()=>{l.value=``})}}),p(),o}var G=!1;function K(){if(G||typeof document>`u`)return;G=!0;let e=document.createElement(`style`);e.textContent=Te,document.head.appendChild(e)}var Te=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ee=Array.from({length:12},(e,t)=>H(t));function De(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(p(n,r))return`A group can't go inside itself.`;if(u(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=u(e.groups,r,n);return Oe({...e,groups:i},t,n)}return o(e.groups).includes(n)?`There's already a group called '${n}'.`:Oe({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Oe(e,t,n){let r=ae(e,Math.max(1,t)).filter(e=>(e.path===void 0||p(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function ke(e){K();let t=!1,n=P(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),i.append(a,s,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let d=document.createElement(`span`);d.textContent=`Inside`;let f=document.createElement(`select`),m=document.createElement(`option`);m.value=``,m.textContent=`Top level`,f.append(m);for(let t of o(e.doc.groups)){if(e.moving!==void 0&&p(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,f.append(n)}f.value=e.initialParent??``,u.append(d,f),r.append(i,u);let h=e.initialColor??Ee[0],g=null;e.showColor!==!1&&(g=Ae(h,e=>h=e).el,r.append(g));let _=M({label:e.confirmLabel,variant:`primary`,block:!0}),v=document.createElement(`div`);v.className=`gsheet-btns`,v.append(_),e.onBack&&v.append(M({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(v),n.body.append(r);let y=()=>{let e=R(s.value);return f.value?e?`${f.value}.${e}`:`${f.value}.`:e},b=()=>{let t=y(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?De(e.doc,e.ledCount,t,e.moving):null;l.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),_.disabled=!n||r!==null};return s.addEventListener(`input`,b),f.addEventListener(`change`,b),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!_.disabled&&_.click()}),_.addEventListener(`click`,()=>{let r=y();De(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,h))}),b(),w()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Ae(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ee){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=T({value:l(a),title:`Group colour`,display:E,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function J(e,t,n){K();let r=P(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ae(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(M({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function je(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=je(e,t,n)){K();let a=P(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(M({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),M({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Me(e,t,n){K();let r=P(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(M({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Ne(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(v(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(w()){let n=P(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,l=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+l+8>innerHeight?Math.max(8,s.top-l-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Pe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Fe(e){K();let n=P(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=t(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Pe(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=M({label:`Send`,icon:`map-to-device`,block:!0}),m=M({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),r.append(i,o,d,f,h),n.body.append(r)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ie(t){K();let n=t.map.leds.map(e=>e.id),r=new Set(t.initial??[]),i=new Set(t.locked??[]),o=`lasso`,s=!1,l=!0,u=t.topology?.associations??[],f=document.createElement(`div`);f.className=`gsel`;let p=document.createElement(`div`);p.className=`gsel-top`;let m=document.createElement(`button`);m.type=`button`,m.className=`k-btn k-btn--quiet gsel-cancel`,m.append(v(`close`));let h=document.createElement(`span`);h.textContent=`Cancel`,m.append(h);let g=document.createElement(`div`);g.className=`gsel-title`;let _=document.createElement(`b`);_.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let y=document.createElement(`span`);y.className=`gsel-count`,y.setAttribute(`aria-live`,`polite`),g.append(_,y),p.append(m,g);let b=document.createElement(`div`);b.className=`gsel-bar`,b.setAttribute(`role`,`toolbar`),b.setAttribute(`aria-label`,`Select LEDs`);let ee=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(v(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},S=document.createElement(`div`);S.className=`gsel-row gsel-tools`;let te=new Map;for(let e of X){let t=ee(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&u.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),te.set(e.id,t),S.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,I()}),n},E=T(`Add`,!1),D=T(`Remove`,!0);w.append(E,D);let O=ee(`Invert`,`invert`,()=>{r=k(r,n),I()});O.title=`Invert (I)`;let ne=ee(`Clear`,`eraser`,()=>{r=new Set,I()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=t.nextLabel,A.title=`${t.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let e=[...r].sort((e,t)=>e-t);ie(),t.onNext(e)}),C.append(w,O,ne,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(v(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{l=!l,I()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),b.append(S,C,j),f.append(p,b);function F(n){if(n===`segment`&&u.length===0){e(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(n===`range`){Me(t.map.ledCount,s,(e,n)=>{r=a(r,c(e,n,t.map.ledCount),s?`remove`:`add`),I()});return}o=n,I()}let re=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;r=a(r,x(u,t),s?`remove`:`add`)}else r=t===`toggle`?a(r,e,`toggle`):a(r,e,s||t===`remove`?`remove`:`add`);I()};function I(){for(let[e,t]of te){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!s)),D.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(l)),M.setAttribute(`aria-checked`,String(l));let e=o===`lasso`||o===`box`?o:`tap`;t.view.setSelectionTool(e,re),t.view.selectionNearestSide=l,t.view.setSelectedLeds(r),t.view.setLockedLeds(i.size?i:null);let n=r.size,a=d(r);y.textContent=`${n} LED${n===1?``:`s`}`+(a>1?` · ${a} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),A.disabled=(t.requireSome??!0)&&n===0}let L=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ae();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)O.click();else{let e=X.find(e=>e.key===n);e&&F(e.id)}},R=!0;function ie(){R&&(R=!1,document.removeEventListener(`keydown`,L),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),f.remove())}function ae(){ie(),t.onCancel()}return m.addEventListener(`click`,ae),t.screenEl.classList.add(`detail--selecting`),t.stage.append(f),document.addEventListener(`keydown`,L),I(),{close:ie,ids:()=>[...r].sort((e,t)=>e-t),el:f}}function Le(e,t,n=o(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return H(i<0?0:i)}function Re(e,t,n,r){let i=o(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Le(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=V(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Le(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(L(e).groups);function ze(t){K();let n=()=>t.map().ledCount,i=t.initial?{mapId:t.map().mapId,groups:t.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:t.map().mapId,groups:[]},a=i,s=Z(i),c=oe(i,n()),l=null,f=!1,p=null,_=null,v=document.createElement(`div`);v.className=`grp-panel`;let b=document.createElement(`div`);b.className=`grp-head`;let x=document.createElement(`div`),ee=document.createElement(`div`);ee.className=`grp-head-title`,ee.textContent=`Groups`;let S=document.createElement(`div`);S.className=`grp-head-meta`,x.append(ee,S);let C=F(`more`,{title:`More`,onClick:()=>Ne(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ae();if(i.groups.length===0)return;let t=o(i.groups).length;Y(``,0,e,()=>P({...i,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],C)});b.append(x,C);let w=document.createElement(`div`);w.className=`grp-banner`,w.style.display=`none`;let T=document.createElement(`ul`);T.className=`grp-tree`,T.setAttribute(`aria-label`,`LED groups`);let E=document.createElement(`div`);E.className=`grp-empty`;let D=document.createElement(`div`);D.className=`grp-footer`;let O=M({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>le()}),k=M({label:`Save`,icon:`save`,onClick:()=>void me()});D.append(O,k);let j=M({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});j.classList.add(`grp-send`),j.style.display=`none`;let N=document.createElement(`p`);N.className=`gsheet-note`,N.style.display=`none`,v.append(b,w,T,E,D,j,N);function P(e,t=!0){i=e,c=oe(i,n()),(!t||l!==null&&!c.byPath.has(l))&&(l=null),R()}function I(){let e=t.view();if(e){if(!f){e.setGroupColors(null);return}e.setGroupColors(Re(i,c,t.map(),l))}}function R(){let e=o(i.groups);S.textContent=i.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${ae()} of ${n()} LEDs grouped`,T.innerHTML=``;for(let t of e)T.append(V(t,e));if(T.style.display=e.length?``:`none`,E.style.display=e.length?`none`:``,!e.length){E.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,E.append(e)}k.disabled=Z(i)===s,I(),t.onLayout()}function ae(){let e=new Set;for(let t of c.byPath.values())for(let n of t.members)e.add(n);return e.size}function V(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(l===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(ne(e))),n.dataset.path=e;let r=i.groups.find(t=>t.path===e),a=c.byPath.get(e),o=a?a.members.length:0,s=r?B(r.ranges):[],u=a?a.children.length:0,f=document.createElement(`button`);f.type=`button`,f.className=`grp-swatch`,f.title=`Colour of ${e}`,f.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=q(Le(i,e,t)),f.append(p),f.addEventListener(`click`,()=>pe(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(l===e));let g=document.createElement(`span`);g.className=`grp-name`+(r?``:` grp-name--implicit`),g.textContent=m(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=d(s);_.textContent=`${o} LED${o===1?``:`s`}`+(u?` · ${u} subgroup${u===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{l=l===e?null:e,R()});let y=F(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>Ne(e,se(e),y)),n.append(f,h,y),n}function se(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>de(e)},{label:`Rename`,icon:`tag`,onClick:()=>fe(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>le(e)},{label:`Move under…`,icon:`folder`,onClick:()=>fe(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>pe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>U(e)}]}function ce(e,t){let n=i.groups.findIndex(t=>t.path===e);if(n>=0)return i.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;i.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let a=i.groups.slice();return a.splice(r+1,0,{path:e,ranges:[],...t}),a}function le(e=``){W({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ue(t,e)})}function ue(t,r){let a=o(i.groups);ke({title:`Name the group`,step:`Step 2 of 2 · ${t.length} LED${t.length===1?``:`s`}`,doc:i,ledCount:n(),initialParent:r,initialColor:H(a.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>W({title:`New group`,subtitle:r?`in ${r}`:void 0,initial:t,requireSome:!0,nextLabel:`Next`,onNext:e=>ue(e,r)}),onConfirm:(n,r)=>{let a=ie({...i,groups:[...i.groups,{path:n,ranges:z(t),color:r}]});l=n,P(a),e(`Group '${n}' created: ${t.length} LEDs`)}})}function de(e){let t=i.groups.find(t=>t.path===e),n=t?B(t.ranges):[],r=new Set(n),a=c.byPath.get(e)?.members??new Uint32Array;W({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{P({...i,groups:ce(e,{ranges:z(t)})}),l=e,R()}})}function fe(e,t){ke({title:t,doc:i,ledCount:n(),initialName:m(e),initialParent:y(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=u(i.groups,e,t);n!==null&&(l!==null&&(l===e||l.startsWith(e+`.`))&&(l=t+l.slice(e.length)),P({...i,groups:n}))}})}function pe(e){J(`Colour of ${e}`,Le(i,e),t=>P({...i,groups:ce(e,{color:t})}))}function U(t){let n=o(i.groups).filter(e=>e!==t&&e.startsWith(t+`.`)).length;Y(t,n,c.byPath.get(t)?.members.length??0,()=>{P({...i,groups:g(i.groups,t)},!1),e(`Deleted '${t}'`)})}function W(e){let n=t.view();if(!n)return;p?.close();let r=l;l=null,I(),p=Ie({screenEl:t.screenEl,stage:t.stage,view:n,map:t.map(),topology:t.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{p=null,e.onNext(t)},onCancel:()=>{p=null,l=r,R()}})}async function me(){let n=L({...i,mapId:t.map().mapId});await r.setGroups(t.mapId,n.groups.length?n:null),a=n,s=Z(i),R(),e(n.groups.length?`Saved ${n.groups.length} group${n.groups.length===1?``:`s`}`:`Groups cleared`)}let he=_e();function ge(){let r=A.client;if(!r?.isConnected){e(`No device connected`,{error:!0});return}if(te(t.map())){e(re,{error:!0});return}let a=L({...i,mapId:t.map().mapId});if(_&&_.mapId!==a.mapId){e(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Fe({deviceName:r.welcome?.deviceName||`the device`,before:_?.groups?.groups??(_&&_.groupsHash===0?[]:null),deviceHasGroups:(_?.groupsHash??0)!==0,next:a,send:async()=>{Z(i)!==s&&await me();let e=await he.send(r,a,n());return _=await he.read(r).catch(()=>_),ye(),e}})}function ve(){let e=A.client;if(j.style.display=`none`,N.style.display=`none`,!e?.isConnected){_=null,ye();return}if(!he.supported(e)){N.style.display=``,N.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,t.onLayout();return}j.style.display=``,he.read(e).then(e=>{_=e,ye()}).catch(()=>{_=null,ye()}),t.onLayout()}function ye(){w.innerHTML=``;let n=L({...a,mapId:t.map().mapId}),r=n.groups.length?h(n):0,i=_!==null&&_.mapId===n.mapId&&_.groupsHash!==r;if(w.style.display=i?``:`none`,i&&_){let r=_,i=r.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,i===void 0?r.groupsHash===0?`The fixture has no groups; this map has ${n.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${n.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(M({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let n=A.client;n?.isConnected&&he.pull(n).then(async e=>{_=e,P({mapId:t.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await me(),ye()}).catch(t=>e(`Couldn't read the device's groups: ${t instanceof Error?t.message:t}`,{error:!0}))}}),M({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),w.append(a,s)}t.onLayout()}return R(),{el:v,activate:()=>{f=!0,I(),ve()},deactivate:()=>{f=!1,l=null,p?.close(),p=null,R()},newGroup:()=>le(),dirty:()=>Z(i)!==s,dispose:()=>{p?.close(),p=null}}}var Be=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ve(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function He(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ue(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function We(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ge(e,t={}){let n=Ve(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=He(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ue(s[p-1],s[p])),f.push({index:p,xyz:We(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=oe(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Be.join(`,`)];for(let r of Ge(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Ge(e,{...t,up:`y`}),r=He(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=A.client;if(!t?.isConnected)return null;try{return He(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(t){Qe();let{name:n,map:r,topology:i}=t,a=P(`Export map`,{desktop:`details`}),o=Ve(r),s=null,c=`y`,l=()=>{let e=Ge(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=O({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=O({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(t,r,i)=>{try{U(i(),Xe(n,t),r)}catch(t){e(`Export failed: ${t instanceof Error?t.message:t}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(M({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>qe(r,{topology:i,channels:s,up:c,groups:t.groups??null}))}),M({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Ye(r,{name:n,topology:i,channels:s}))})),a.body.append(u,g),$e(o).then(e=>{e&&(s=e,l())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(t,a,o={}){let c=document.createElement(`span`);c.className=`detail-title`,c.textContent=o.preview?`Device map`:o.topologyOpen?`Topology`:o.groupsOpen?`Groups`:`Map`;let u=document.createElement(`div`);u.className=`screen screen--detail`;let d=document.createElement(`canvas`);d.className=`detail-canvas`,d.width=640,d.height=420;let p=document.createElement(`div`);p.className=`detail-meta metric`;let m=document.createElement(`div`);m.className=`detail-viewtoggles`;let h=document.createElement(`div`);h.className=`detail-stage`,h.append(d,m,p);let g=document.createElement(`div`);g.className=`detail-dock`;let y=document.createElement(`div`);y.className=`detail-toolrow`,y.addEventListener(`scroll`,Je,{passive:!0});let x=document.createElement(`div`);x.className=`detail-tools`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,o.preview?`Map actions`:`Map editor tools`);let w=i();o.preview||x.append(w.el),y.append(x);let T=document.createElement(`div`);T.className=`detail-toolrow detail-actionrow`,T.addEventListener(`scroll`,Je,{passive:!0});let E=o.preview?x:document.createElement(`div`);o.preview||(E.className=`detail-tools detail-actions`,E.setAttribute(`role`,`group`),E.setAttribute(`aria-label`,`Map actions`),T.append(E));let D={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},O=null,k=null,ne=document.createElement(`div`);ne.className=`detail-panelregion`,ne.append(D.xform.el,D.topo.el,D.groups.el,D.mesh.el),o.preview||g.append(ne),g.append(y),o.preview||g.append(T);let P=document.createElement(`div`);P.className=`detail-controls`,P.append(g);let F=document.createElement(`div`);F.className=`detail-unsent`,F.setAttribute(`role`,`status`),F.hidden=!0;let re=document.createElement(`p`),L=M({label:`Send again`,onClick:()=>void bt()});F.append(re,L),u.append(h,F,P);let R=!1,ie=[],ae=null,z=!1,B=!1,V=null,oe,H=null,U=null,Se=null,G=!1,K=.5,Te={...tt},q=null,Ee=null,De=``,Oe=null,ke=null,Ae=null,J=!1,je={coincident:!1,edges:!1,chords:!1},Y=null,Me=0,Ne=()=>{let e=Y?.stages??[];V?.setStage(Me>0?e[Me-1]??null:null)},Pe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Fe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(v(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(v(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ie=(e,t,n)=>{let r=D[e],i=X(t,n,t=>{let n=O===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Le=(t,n)=>n===null?t:(t.classList.add(`k-actiontile--unavailable`),t.title=n,t.setAttribute(`aria-disabled`,`true`),t.addEventListener(`click`,t=>{t.stopImmediatePropagation(),e(n)},{capture:!0}),t),Re=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(v(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Z=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Be=()=>{if(!Ee)return;let e=Z(U);Ee.disabled=e===`none`||e===De},Ve=()=>{Oe&&(Oe.disabled=!z)};async function He(){if(o.preview)return Ue();let e=await r.get(a);if(B)return;if(!e){P.hidden=!0,u.replaceChildren(j(`Map not found.`));return}H=e,yt(),c.textContent=H.name||`Map`,c.title=c.textContent,A.setSelectedMap(a);let n=H.map;V=new S(d,n),V.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,V.setTrajectory(n.trajectory??null),V.setMesh(H.mesh??null),V.start(),p.textContent=`${n.ledCount} LEDs · rms ${(H.rmsReprojPx||0).toFixed(1)} px · ${new Date(H.updatedAt).toLocaleDateString()}`+(te(n)?` · ${C}`:``),m.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e)),Fe(`camera-path`,`Camera path`,!1,e=>{V&&(V.showTrajectory=e)})),D.mesh.content.append(we(a,H.mesh??null,e=>V?.setMesh(e))),q=ze({mapId:a,map:()=>H.map,topology:()=>U??H?.topology??null,view:()=>V,screenEl:u,stage:h,initial:H.groups??null,onLayout:()=>Q()}),D.groups.content.append(q.el),x.append(Ie(`xform`,`move`,`Transform`),Ie(`topo`,`tree`,`Topology`),Ie(`groups`,`groups`,`Groups`),Ie(`mesh`,`cube`,`Digital twin`)),E.append(X(`download`,`Export`,()=>{H&&Ke(H,U??H.topology??null)}),X(`map-to-device`,`Push`,()=>void bt()));let i=H.map.leds.length===0;E.append(Le(X(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(a)}`)),i?`This map has no solved LEDs to register a new scan to.`:null)),pe()&&E.append(Le(X(`alert`,`Bundle`,()=>void vt()),H.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),We(E,H.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(f(a))),H.topology&&H.topology.segments.length>0&&(U=I(H.topology),V.setTopology(U)),De=Z(H.topology??null),ht(),o.topologyOpen?Ye(`topo`):o.groupsOpen&&Ye(`groups`)}function Ue(){if(H=le(),H===null){P.hidden=!0,u.replaceChildren(j(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=H.map;V=new S(d,n),V.hintRightInset=()=>m.offsetWidth?m.offsetWidth+8:0,V.setTrajectory(n.trajectory??null),V.start();let r=se.lastPulled()?.info;p.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),m.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e))),H.topology&&H.topology.segments.length>0&&(U=I(H.topology),V.setTopology(U));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=te(n);i.textContent=a?C:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=M({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let n=A.client;if(!n?.isConnected){e(`No device connected`,{error:!0}),o.disabled=!1;return}se.save(n).then(n=>{e(`Map saved to library`),t.navigate(`/map/${n}`)}).catch(t=>{o.disabled=!1,e(`Couldn't save the map: ${t instanceof Error?t.message:t}`,{error:!0})})}});if(x.append(X(`download`,`Export`,()=>{H&&Ke(H,U??null)})),a){P.prepend(j(i));return}We(x,`Calibrate`,()=>void ce(e=>t.navigate(e))),P.prepend(j(i,o))}function We(e,t,n){if(B)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function c(){let t=A.client,n=t?.isConnected&&s(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===a)return;i=n,a=c;let u=++o,d=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let f=l(n);f===void 0&&r.remove(),d(f),_(n).then(e=>{u===o&&d(e)})}let u=A.subscribe(c);oe=()=>{o++,u()},c()}function Ge(e,t){V&&(V[e]=t)}let Ke=async(e,t)=>{let n=(await r.get(a).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:t,groups:n})};function Q(){let e=O?D[O].content.offsetHeight:0;ne.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){w.position(O?D[O].tool:null)}function Je(){for(let[e,t]of[[y,x],[T,E]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=O?D[O]:null,n=e?D[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(D)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),u.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Q(),qe(),e===`topo`&&U===null&&gt()}let Xe=!1;function Ze(){z=!0,Be(),Ve()}function Qe(e){if(H===null)return;let t=ye(H.map,U??void 0,e);H.map=t.map,t.topology&&(U=t.topology),V?.update(H.map),U&&V?.setTopology(U),Ze()}function $e(e){if(H===null)return;let t=it(),n=H.map,r=U??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ye(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(H.map=n,r&&(U=r),V?.update(H.map),U&&V?.setTopology(U),Ze())}function it(){let e=H?he(H.map):null;return e?e.centroid:[0,0,0]}function at(){if(H===null)return;let t=ve(H.map,U??void 0);H.map=t.map,t.topology&&(U=t.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),e(`Centered on origin`)}function ot(){if(H===null)return;let t=ge(H.map,U??void 0);H.map=t.map,t.topology&&(U=t.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),e(`Scaled to unit box`)}async function st(){let t=await r.get(a);t&&(H=t,U=t.topology&&t.topology.segments.length>0?t.topology:null,V?.update(H.map),V?.setTopology(U),z=!1,Be(),Ve(),e(`Reverted edits`))}async function ct(){H===null||!z||(await r.setMap(a,H.map,U??void 0),z=!1,Ve(),De=Z(U),Be(),e(`Transform saved`))}function lt(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=M({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Qe({translate:e})),n=e(`Rotate`,0,e=>$e(e)),r=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));Oe=X(`save`,`Save`,()=>void ct());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(X(`center`,`Center`,at),X(`autoscale`,`Autoscale`,ot),X(`reset`,`Reset`,()=>void st()),Oe),D.xform.content.append(t,n,r,i),Ve()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=Y;$.textContent=Ce(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${xe(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=D.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,ut);let n=N({label:`Cleanup`,min:0,max:1,step:.02,value:K,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{K=e,gt()}});e.append(n.el),ke=n.el,Ae=n.input;let r=Re(`Fine-tune`,G),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=G?``:`none`;let a=()=>{ke?.classList.toggle(`k-slider--disabled`,G),Ae&&(Ae.disabled=G)};a(),r.addEventListener(`click`,()=>{G=!G,i.style.display=G?``:`none`,r.classList.toggle(`topo-disclosure--open`,G),r.setAttribute(`aria-expanded`,String(G)),a()});let o=(e,t,n,r,a)=>{i.append(N({label:t,min:n,max:r,step:a,value:Te[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Te[e]=t,gt(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,dt);let s=Re(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Pe(e,!1,e=>{je[t]=e,V?.setDebugOverlay(Y,je)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:Y?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=N({label:`Stage`,min:0,max:f.length,step:1,value:Me,format:p,onInput:e=>{Me=e,Ne()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!J),m.el.classList.toggle(`topo-debug-layers--off`,!J)};h();let g=Pe(`Diagnostics`,J,e=>{J=e,h(),e?gt():(Y=null,Me=0,m.input.value=`0`,m.setValueText(p(0)),V?.setStage(null),V?.setDebugOverlay(null,je),mt())});l.append(g,u,m.el,$,ft,pt),e.append(s,l),mt(),Ee=M({label:`Save`,icon:`save`,onClick:()=>void _t()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(Ee),e.append(_),Be()}async function gt(t=!1){if(H===null||V===null)return;let n=H.map,r=t||G?{...Te}:nt(K,Te);J&&(r.debug=!0),Se?.abort();let i=new AbortController;Se=i;let a=window.setTimeout(()=>{Se===i&&(dt.style.display=``)},300);try{let e=await ee(n,r,{signal:i.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(i.signal.aborted)return;e.mapId=n.mapId,U=I(e),V.setTopology(U),Y=J?e.debug??null:null,V.setDebugOverlay(Y,je),Ne(),mt(),Be();let t=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${t} verts · ${a.toFixed(2)} m · ${e.associations.length}/${n.leds.length} LEDs`}catch(t){t instanceof DOMException&&t.name===`AbortError`||e(`Topology failed: ${t instanceof Error?t.message:t}`,{error:!0})}finally{Se===i&&(Se=null,clearTimeout(a),dt.style.display=`none`)}}async function _t(){if(U===null||U.segments.length===0){e(`No topology to save`,{error:!0});return}await r.setTopology(a,U),H&&(H.topology=U),De=Z(U),Be(),e(`Topology saved`)}async function vt(){if(!H)return;let t=await r.getObservations(a);if(!t){e(`This map kept no capture data`,{error:!0});return}let n=fe({name:H.name,map:H.map},t,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:b.version??null,gitCommit:b.gitCommit,gitDirty:b.gitDirty},solver:{version:null,wasmSha256:null},device:de()}),i=await ue.save(n);e(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}function yt(){if(B)return;let e=o.preview||H===null?null:W.get(a);if(F.hidden=e===null,L.disabled=R,e===null)return;let t=R?`Sending the map to the lamp…`:`${me} ${e.reason}`;re.textContent!==t&&(re.textContent=t);let n=A.client;!e.maybeThere||R||!n?.isConnected||ae===n.welcome||(ae=n.welcome,se.probe(n).then(e=>{!B&&`info`in e&&e.info.mapId===H?.map.mapId&&W.clear(a)}))}async function bt(){if(R)return;let t=A.client;if(t===null||!t.isConnected){e(`No device connected`,{error:!0}),be();return}if(H!==null){if(te(H.map)){e(n,{error:!0,ms:9e3});return}R=!0,yt();try{let n=await W.trySend(t,H.map,W.get(a)?.maybeThere);if(W.record(a,n),n!==null)return;U&&U.segments.length>0&&await t.submitTopology(U);let i=(await r.get(a))?.groups??null,o=_e();i&&i.groups.length>0&&o.supported(t)?(await o.send(t,{...i,mapId:H.map.mapId},H.map.ledCount),e(`Sent to device with ${i.groups.length} LED group${i.groups.length===1?``:`s`}`)):e(`Sent to device`)}catch(t){e(`Send failed: ${t instanceof Error?t.message:t}`,{error:!0})}finally{R=!1,yt()}}}return{el:u,title:c,details:P,onMount:()=>{k=new ResizeObserver(()=>{Je(),O&&(Q(),qe())}),k.observe(y),k.observe(x),o.preview||(k.observe(T),k.observe(E)),o.preview||(ie=[W.subscribe(yt),A.subscribe(yt)]),He()},onUnmount:()=>{B=!0;for(let e of ie)e();k?.disconnect(),oe?.(),Se?.abort(),q?.dispose(),V?.stop(),V=null}}}export{it as MapDetailScreen};