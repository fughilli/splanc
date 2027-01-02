import{An as e,Bl as t,Bn as n,En as r,Fn as i,Gi as a,Hl as o,In as s,It as c,J as l,Jl as u,Ki as d,Kl as f,Ln as p,Lt as m,Mn as h,Mr as g,Nn as _,On as v,Pn as y,Qi as b,Qn as x,Rn as S,Tf as C,Ui as w,Vl as T,Vn as E,Xi as D,Xo as O,Zi as k,Zl as ee,ea as A,eu as te,hr as j,jn as M,kn as N,q as P,qi as F,ru as I,su as L,zn as R}from"./app-startup-uhvXWOy1.js";import{a as z,c as B,i as ne,l as re,n as ie,o as ae,r as V,s as oe,t as H}from"./ledGroups-DAPETH7V.js";import{o as se,r as ce,s as le}from"./deviceMapCard-MM9Co4tA.js";import{a as ue,m as de,p as fe,t as pe}from"./debugMode-CfC2-3p_.js";import{t as U}from"./saveFile-CHdo0iew.js";import{n as W,t as me}from"./mapNotOnLamp-Bm9d2I6D.js";import{a as he,i as ge,n as _e,o as ve,s as ye}from"./groupDevice-BNZxiHnC.js";import{r as be}from"./deviceSheet-Cst1wBqR.js";function xe(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function Se(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function Ce(e){let t=e.coincident.length,n=Se(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${xe(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function we(e,n,i){let a=n?structuredClone(n):null,o=document.createElement(`div`);o.className=`mesh-panel`;let s=document.createElement(`div`);s.className=`topo-head`,s.textContent=`Digital twin · mesh overlay`;let c=document.createElement(`p`);c.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let l=document.createElement(`input`);l.type=`file`,l.accept=`.obj,.stl`,l.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let u=document.createElement(`div`),d=document.createElement(`p`);d.setAttribute(`role`,`status`),o.append(s,c,l,u,d);let f=()=>{i(a),d.textContent=`Unsaved mesh alignment`};function p(){if(u.replaceChildren(),!a){d.textContent=`No mesh attached`;return}d.textContent=`${a.name} · ${a.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?a.scale:a[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!a||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?a.scale=t:a[e][n]=t,f())}),t.append(r),u.append(t)}}let n=document.createElement(`label`),o=document.createElement(`input`);o.type=`checkbox`,o.checked=a.visible,n.append(o,` Show mesh`),o.addEventListener(`change`,()=>{a&&(a.visible=o.checked,f())}),n.className=`mesh-visible`;let s=document.createElement(`div`);s.className=`topo-btns mesh-btns`,u.append(n,s),s.append(t({label:`Reset alignment`,onClick:()=>{a&&(a.translation=[0,0,0],a.rotation=[0,0,0],a.scale=1,p(),f())}}),t({label:`Save mesh`,onClick:()=>{r.setMesh(e,a).then(()=>{d.textContent=`Mesh saved`}).catch(e=>I(String(e),{error:!0}))}}),t({label:`Remove mesh`,variant:`danger`,onClick:()=>{r.setMesh(e,null).then(()=>{a=null,i(null),p()}).catch(e=>I(String(e),{error:!0}))}}))}return l.addEventListener(`change`,()=>{let e=l.files?.[0];if(e){if(e.size>20*1024*1024){I(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),l.value=``;return}e.arrayBuffer().then(t=>{a=j(new Uint8Array(t),e.name),p(),f()}).catch(e=>I(String(e),{error:!0})).finally(()=>{l.value=``})}}),p(),o}var G=!1;function K(){if(G||typeof document>`u`)return;G=!0;let e=document.createElement(`style`);e.textContent=Te,document.head.appendChild(e)}var Te=`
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
`;function q(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Ee=Array.from({length:12},(e,t)=>H(t));function De(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(i(n,r))return`A group can't go inside itself.`;if(R(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let a=R(e.groups,r,n);return Oe({...e,groups:a},t,n)}return N(e.groups).includes(n)?`There's already a group called '${n}'.`:Oe({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function Oe(e,t,n){let r=re(e,Math.max(1,t)).filter(e=>(e.path===void 0||i(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function ke(e){K();let n=!1,r=u(e.title,{onClose:()=>{n||e.onClose?.()}}),a=document.createElement(`div`);if(a.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,a.append(t)}let o=document.createElement(`label`);o.className=`gsheet-field`;let s=document.createElement(`span`);s.textContent=`Name`;let c=document.createElement(`input`);c.type=`text`,c.autocomplete=`off`,c.spellcheck=!1,c.placeholder=`e.g. Tip 3`,c.value=e.initialName??``;let d=document.createElement(`div`);d.className=`gsheet-slug`;let f=document.createElement(`div`);f.className=`gsheet-err`,f.setAttribute(`role`,`alert`),o.append(s,c,d,f);let p=document.createElement(`label`);p.className=`gsheet-field`;let m=document.createElement(`span`);m.textContent=`Inside`;let h=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,h.append(g);for(let t of N(e.doc.groups)){if(e.moving!==void 0&&i(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,h.append(n)}h.value=e.initialParent??``,p.append(m,h),a.append(o,p);let _=e.initialColor??Ee[0],v=null;e.showColor!==!1&&(v=Ae(_,e=>_=e).el,a.append(v));let y=t({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(t({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{n=!0,r.close(),e.onBack?.()}})),a.append(b),r.body.append(a);let x=()=>{let e=B(c.value);return h.value?e?`${h.value}.${e}`:`${h.value}.`:e},S=()=>{let t=x(),n=c.value.trim()!==``;d.textContent=n?`Saved as ${t}`:``;let r=n?De(e.doc,e.ledCount,t,e.moving):null;f.textContent=r??``,c.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return c.addEventListener(`input`,S),h.addEventListener(`change`,S),c.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let t=x();De(e.doc,e.ledCount,t,e.moving)===null&&(n=!0,r.close(),e.onConfirm(t,_))}),S(),l()||requestAnimationFrame(()=>c.focus()),{close:r.close}}function Ae(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Ee){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,q(e)),n.dataset.c=String(e),n.style.background=q(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=P({value:l(a),title:`Group colour`,display:x,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function J(e,n,r){K();let i=u(e),a=document.createElement(`div`);a.className=`gsheet`;let o=n;a.append(Ae(n,e=>o=e).el);let s=document.createElement(`div`);s.className=`gsheet-btns`,s.append(t({label:`Use this colour`,block:!0,onClick:()=>{i.close(),r(o)}})),a.append(s),i.body.append(a)}function je(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,n,r,i,a=je(e,n,r)){K();let o=u(`Delete group`),s=document.createElement(`div`);s.className=`gsheet gsheet--delete`;let c=document.createElement(`p`);c.className=`gsheet-msg`,c.style.margin=`0`,c.textContent=a;let l=document.createElement(`p`);l.className=`gsheet-note`,l.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(t({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{o.close(),i()}}),t({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>o.close()})),s.append(c,l,d),o.body.append(s)}function Me(e,n,r){K();let i=u(n?`Remove a range`:`Add a range`),a=document.createElement(`div`);a.className=`gsheet`;let o=document.createElement(`p`);o.className=`gsheet-note`,o.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let s=document.createElement(`div`);s.className=`gsheet-range`;let c=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),s.append(r),a},l=c(`From LED`,0),d=c(`To LED`,Math.max(0,e-1)),f=document.createElement(`div`);f.className=`gsheet-btns`,f.append(t({label:n?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{i.close(),r(Number(l.value),Number(d.value))}})),a.append(o,s,f),i.body.append(a)}function Ne(e,t,n){K();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(L(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(l()){let n=u(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let s=n.getBoundingClientRect(),c=i.offsetWidth,d=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(s.right-c,innerWidth-c-8))}px`,i.style.top=`${s.bottom+d+8>innerHeight?Math.max(8,s.top-d-4):s.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Pe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Fe(e){K();let n=u(`Send groups to device`),r=document.createElement(`div`);r.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=_(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Pe(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],d=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[d++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=t({label:`Send`,icon:`map-to-device`,block:!0}),h=t({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>n.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),r.append(i,o,f,p,g),n.body.append(r)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ie(t){K();let r=t.map.leds.map(e=>e.id),i=new Set(t.initial??[]),a=new Set(t.locked??[]),o=`lasso`,s=!1,c=!0,l=t.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(L(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let g=document.createElement(`span`);g.className=`gsel-count`,g.setAttribute(`aria-live`,`polite`),m.append(h,g),d.append(f,m);let _=document.createElement(`div`);_.className=`gsel-bar`,_.setAttribute(`role`,`toolbar`),_.setAttribute(`aria-label`,`Select LEDs`);let v=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(L(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},b=document.createElement(`div`);b.className=`gsel-row gsel-tools`;let x=new Map;for(let e of X){let t=v(e.label,e.icon,()=>P(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),b.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,R()}),n},D=T(`Add`,!1),O=T(`Remove`,!0);w.append(D,O);let k=v(`Invert`,`invert`,()=>{i=y(i,r),R()});k.title=`Invert (I)`;let ee=v(`Clear`,`eraser`,()=>{i=new Set,R()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=t.nextLabel,A.title=`${t.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let e=[...i].sort((e,t)=>e-t);ne(),t.onNext(e)}),C.append(w,k,ee,A);let te=document.createElement(`div`);te.className=`gsel-opts`;let j=document.createElement(`button`);j.type=`button`,j.className=`gsel-near`,j.setAttribute(`role`,`switch`);let M=document.createElement(`span`);M.textContent=`Nearest side only`,j.append(L(`eye`),M),j.title=`Lasso and box take only the LEDs facing you`,j.addEventListener(`click`,()=>{c=!c,R()});let N=document.createElement(`span`);N.className=`gsel-hint`,N.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,te.append(j,N),_.append(b,C,te),u.append(d,_);function P(n){if(n===`segment`&&l.length===0){I(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(n===`range`){Me(t.map.ledCount,s,(n,r)=>{i=e(i,S(n,r,t.map.ledCount),s?`remove`:`add`),R()});return}o=n,R()}let F=(t,n)=>{if(o===`segment`){let n=t[0];if(n===void 0)return;i=e(i,E(l,n),s?`remove`:`add`)}else i=n===`toggle`?e(i,t,`toggle`):e(i,t,s||n===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of x){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),O.setAttribute(`aria-checked`,String(s)),j.setAttribute(`aria-pressed`,String(c)),j.setAttribute(`aria-checked`,String(c));let e=o===`lasso`||o===`box`?o:`tap`;t.view.setSelectionTool(e,F),t.view.selectionNearestSide=c,t.view.setSelectedLeds(i),t.view.setLockedLeds(a.size?a:null);let r=i.size,l=n(i);g.textContent=`${r} LED${r===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),A.disabled=(t.requireSome??!0)&&r===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),re();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)k.click();else{let e=X.find(e=>e.key===n);e&&P(e.id)}},B=!0;function ne(){B&&(B=!1,document.removeEventListener(`keydown`,z),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),u.remove())}function re(){ne(),t.onCancel()}return f.addEventListener(`click`,re),t.screenEl.classList.add(`detail--selecting`),t.stage.append(u),document.addEventListener(`keydown`,z),R(),{close:ne,ids:()=>[...i].sort((e,t)=>e-t),el:u}}function Le(e,t,n=N(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return H(i<0?0:i)}function Re(e,t,n,r){let i=N(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=q(Le(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=V(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=q(Le(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(z(e).groups);function ze(e){K();let i=()=>e.map().ledCount,a=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},o=a,c=Z(a),l=oe(a,i()),u=null,d=!1,m=null,_=null,v=document.createElement(`div`);v.className=`grp-panel`;let y=document.createElement(`div`);y.className=`grp-head`;let b=document.createElement(`div`),x=document.createElement(`div`);x.className=`grp-head-title`,x.textContent=`Groups`;let S=document.createElement(`div`);S.className=`grp-head-meta`,b.append(x,S);let C=f(`more`,{title:`More`,onClick:()=>Ne(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=re();if(a.groups.length===0)return;let t=N(a.groups).length;Y(``,0,e,()=>F({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],C)});y.append(b,C);let w=document.createElement(`div`);w.className=`grp-banner`,w.style.display=`none`;let T=document.createElement(`ul`);T.className=`grp-tree`,T.setAttribute(`aria-label`,`LED groups`);let E=document.createElement(`div`);E.className=`grp-empty`;let k=document.createElement(`div`);k.className=`grp-footer`;let ee=t({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>le()}),te=t({label:`Save`,icon:`save`,onClick:()=>void me()});k.append(ee,te);let j=t({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});j.classList.add(`grp-send`),j.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,v.append(y,w,T,E,k,j,P);function F(e,t=!0){a=e,l=oe(a,i()),(!t||u!==null&&!l.byPath.has(u))&&(u=null),B()}function L(){let t=e.view();if(t){if(!d){t.setGroupColors(null);return}t.setGroupColors(Re(a,l,e.map(),u))}}function B(){let t=N(a.groups);S.textContent=a.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${re()} of ${i()} LEDs grouped`,T.innerHTML=``;for(let e of t)T.append(V(e,t));if(T.style.display=t.length?``:`none`,E.style.display=t.length?`none`:``,!t.length){E.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,E.append(e)}te.disabled=Z(a)===c,L(),e.onLayout()}function re(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function V(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(u===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(h(e))),r.dataset.path=e;let i=a.groups.find(t=>t.path===e),o=l.byPath.get(e),c=o?o.members.length:0,d=i?ae(i.ranges):[],p=o?o.children.length:0,m=document.createElement(`button`);m.type=`button`,m.className=`grp-swatch`,m.title=`Colour of ${e}`,m.setAttribute(`aria-label`,`Colour of ${e}`);let g=document.createElement(`span`);g.className=`grp-swatch-dot`,g.style.background=q(Le(a,e,t)),m.append(g),m.addEventListener(`click`,()=>pe(e));let _=document.createElement(`button`);_.type=`button`,_.className=`grp-main`,_.setAttribute(`aria-pressed`,String(u===e));let v=document.createElement(`span`);v.className=`grp-name`+(i?``:` grp-name--implicit`),v.textContent=s(e);let y=document.createElement(`span`);y.className=`grp-count`;let b=n(d);y.textContent=`${c} LED${c===1?``:`s`}`+(p?` · ${p} subgroup${p===1?``:`s`}`:``)+(b>1?` · ${b} runs`:``),_.append(v,y),_.addEventListener(`click`,()=>{u=u===e?null:e,B()});let x=f(`more`,{title:`Options for ${e}`,className:`grp-more`});return x.addEventListener(`click`,()=>Ne(e,se(e),x)),r.append(m,_,x),r}function se(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>de(e)},{label:`Rename`,icon:`tag`,onClick:()=>fe(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>le(e)},{label:`Move under…`,icon:`folder`,onClick:()=>fe(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>pe(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>U(e)}]}function ce(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function le(e=``){W({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ue(t,e)})}function ue(e,t){let n=N(a.groups);ke({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:i(),initialParent:t,initialColor:H(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>W({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ue(e,t)}),onConfirm:(t,n)=>{let r=ne({...a,groups:[...a.groups,{path:t,ranges:ie(e),color:n}]});u=t,F(r),I(`Group '${t}' created: ${e.length} LEDs`)}})}function de(e){let t=a.groups.find(t=>t.path===e),n=t?ae(t.ranges):[],r=new Set(n),i=l.byPath.get(e)?.members??new Uint32Array;W({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{F({...a,groups:ce(e,{ranges:ie(t)})}),u=e,B()}})}function fe(e,t){ke({title:t,doc:a,ledCount:i(),initialName:s(e),initialParent:p(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=R(a.groups,e,t);n!==null&&(u!==null&&(u===e||u.startsWith(e+`.`))&&(u=t+u.slice(e.length)),F({...a,groups:n}))}})}function pe(e){J(`Colour of ${e}`,Le(a,e),t=>F({...a,groups:ce(e,{color:t})}))}function U(e){let t=N(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,l.byPath.get(e)?.members.length??0,()=>{F({...a,groups:M(a.groups,e)},!1),I(`Deleted '${e}'`)})}function W(t){let n=e.view();if(!n)return;m?.close();let r=u;u=null,L(),m=Ie({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{m=null,t.onNext(e)},onCancel:()=>{m=null,u=r,B()}})}async function me(){let t=z({...a,mapId:e.map().mapId});await r.setGroups(e.mapId,t.groups.length?t:null),o=t,c=Z(a),B(),I(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let he=_e();function ge(){let t=g.client;if(!t?.isConnected){I(`No device connected`,{error:!0});return}if(A(e.map())){I(D,{error:!0});return}let n=z({...a,mapId:e.map().mapId});if(_&&_.mapId!==n.mapId){I(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Fe({deviceName:t.welcome?.deviceName||`the device`,before:_?.groups?.groups??(_&&_.groupsHash===0?[]:null),deviceHasGroups:(_?.groupsHash??0)!==0,next:n,send:async()=>{Z(a)!==c&&await me();let e=await he.send(t,n,i());return _=await he.read(t).catch(()=>_),ye(),e}})}function ve(){let t=g.client;if(j.style.display=`none`,P.style.display=`none`,!t?.isConnected){_=null,ye();return}if(!he.supported(t)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}j.style.display=``,he.read(t).then(e=>{_=e,ye()}).catch(()=>{_=null,ye()}),e.onLayout()}function ye(){w.innerHTML=``;let n=z({...o,mapId:e.map().mapId}),r=n.groups.length?O(n):0,i=_!==null&&_.mapId===n.mapId&&_.groupsHash!==r;if(w.style.display=i?``:`none`,i&&_){let r=_,i=r.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,i===void 0?r.groupsHash===0?`The fixture has no groups; this map has ${n.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${n.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(t({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=g.client;t?.isConnected&&he.pull(t).then(async t=>{_=t,F({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await me(),ye()}).catch(e=>I(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),t({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),w.append(a,s)}e.onLayout()}return B(),{el:v,activate:()=>{d=!0,L(),ve()},deactivate:()=>{d=!1,u=null,m?.close(),m=null,B()},newGroup:()=>le(),dirty:()=>Z(a)!==c,dispose:()=>{m?.close(),m=null}}}var Be=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ve(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function He(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Ue(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function We(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Ge(e,t={}){let n=Ve(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=He(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Ue(s[p-1],s[p])),f.push({index:p,xyz:We(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=oe(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Be.join(`,`)];for(let r of Ge(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Ge(e,{...t,up:`y`}),r=He(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=g.client;if(!t?.isConnected)return null;try{return He(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(e){Qe();let{name:n,map:r,topology:i}=e,a=u(`Export map`,{desktop:`details`}),s=Ve(r),c=null,l=`y`,d=()=>{let e=Ge(r,{channels:c}).filter(e=>!e.mapped).length,t=c?`${c.length} channel${c.length===1?``:`s`} (${c.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${s} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};d();let f=document.createElement(`div`);f.className=`mapexport-row`;let p=document.createElement(`span`);p.className=`mapexport-label`,p.textContent=`CSV up axis`;let m=o({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>g(`y`)}),h=o({label:`Z up (Blender)`,onClick:()=>g(`z`)}),g=e=>{l=e,m.classList.toggle(`k-chip--on`,e===`y`),h.classList.toggle(`k-chip--on`,e===`z`)};f.append(p,m,h);let _=(e,t,r)=>{try{U(r(),Xe(n,e),t)}catch(e){I(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},v=document.createElement(`div`);v.className=`mapexport-actions`,v.append(t({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>_(`csv`,`text/csv`,()=>qe(r,{topology:i,channels:c,up:l,groups:e.groups??null}))}),t({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>_(`lxf`,`application/json`,()=>Ye(r,{name:n,topology:i,channels:c}))})),a.body.append(f,v),$e(s).then(e=>{e&&(c=e,d())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(e,n,i={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let s=document.createElement(`div`);s.className=`screen screen--detail`;let l=document.createElement(`canvas`);l.className=`detail-canvas`,l.width=640,l.height=420;let u=document.createElement(`div`);u.className=`detail-meta metric`;let f=document.createElement(`div`);f.className=`detail-viewtoggles`;let p=document.createElement(`div`);p.className=`detail-stage`,p.append(l,f,u);let h=document.createElement(`div`);h.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Je,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let x=te();i.preview||y.append(x.el),_.append(y);let S=document.createElement(`div`);S.className=`detail-toolrow detail-actionrow`,S.addEventListener(`scroll`,Je,{passive:!0});let E=i.preview?y:document.createElement(`div`);i.preview||(E.className=`detail-tools detail-actions`,E.setAttribute(`role`,`group`),E.setAttribute(`aria-label`,`Map actions`),S.append(E));let D={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},O=null,j=null,M=document.createElement(`div`);M.className=`detail-panelregion`,M.append(D.xform.el,D.topo.el,D.groups.el,D.mesh.el),i.preview||h.append(M),h.append(_),i.preview||h.append(S);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(h);let P=document.createElement(`div`);P.className=`detail-unsent`,P.setAttribute(`role`,`status`),P.hidden=!0;let R=document.createElement(`p`),z=t({label:`Send again`,onClick:()=>void bt()});P.append(R,z),s.append(p,P,N);let B=!1,ne=[],re=null,ie=!1,ae=!1,V=null,oe,H=null,U=null,Se=null,G=!1,K=.5,Te={...tt},q=null,Ee=null,De=``,Oe=null,ke=null,Ae=null,J=!1,je={coincident:!1,edges:!1,chords:!1},Y=null,Me=0,Ne=()=>{let e=Y?.stages??[];V?.setStage(Me>0?e[Me-1]??null:null)},Pe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Fe=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(L(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},X=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(L(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ie=(e,t,n)=>{let r=D[e],i=X(t,n,t=>{let n=O===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Le=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),I(t)},{capture:!0}),e),Re=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(L(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Z=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Be=()=>{if(!Ee)return;let e=Z(U);Ee.disabled=e===`none`||e===De},Ve=()=>{Oe&&(Oe.disabled=!ie)};async function He(){if(i.preview)return Ue();let t=await r.get(n);if(ae)return;if(!t){N.hidden=!0,s.replaceChildren(T(`Map not found.`));return}H=t,yt(),o.textContent=H.name||`Map`,o.title=o.textContent,g.setSelectedMap(n);let a=H.map;V=new v(l,a),V.hintRightInset=()=>f.offsetWidth?f.offsetWidth+8:0,V.setTrajectory(a.trajectory??null),V.setMesh(H.mesh??null),V.start(),u.textContent=`${a.ledCount} LEDs · rms ${(H.rmsReprojPx||0).toFixed(1)} px · ${new Date(H.updatedAt).toLocaleDateString()}`+(A(a)?` · ${b}`:``),f.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e)),Fe(`camera-path`,`Camera path`,!1,e=>{V&&(V.showTrajectory=e)})),D.mesh.content.append(we(n,H.mesh??null,e=>V?.setMesh(e))),q=ze({mapId:n,map:()=>H.map,topology:()=>U??H?.topology??null,view:()=>V,screenEl:s,stage:p,initial:H.groups??null,onLayout:()=>Q()}),D.groups.content.append(q.el),y.append(Ie(`xform`,`move`,`Transform`),Ie(`topo`,`tree`,`Topology`),Ie(`groups`,`groups`,`Groups`),Ie(`mesh`,`cube`,`Digital twin`)),E.append(X(`download`,`Export`,()=>{H&&Ke(H,U??H.topology??null)}),X(`map-to-device`,`Push`,()=>void bt()));let c=H.map.leds.length===0;E.append(Le(X(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),c?`This map has no solved LEDs to register a new scan to.`:null)),pe()&&E.append(Le(X(`alert`,`Bundle`,()=>void vt()),H.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),We(E,H.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(w(n))),H.topology&&H.topology.segments.length>0&&(U=m(H.topology),V.setTopology(U)),De=Z(H.topology??null),ht(),i.topologyOpen?Ye(`topo`):i.groupsOpen&&Ye(`groups`)}function Ue(){if(H=le(),H===null){N.hidden=!0,s.replaceChildren(T(`Nothing to preview. Open the Maps tab with the device connected.`));return}let n=H.map;V=new v(l,n),V.hintRightInset=()=>f.offsetWidth?f.offsetWidth+8:0,V.setTrajectory(n.trajectory??null),V.start();let r=se.lastPulled()?.info;u.textContent=`${n.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),f.append(Fe(`grid`,`Grid`,V.showGrid,e=>Ge(`showGrid`,e)),Fe(`triad`,`World triad`,V.showTriad,e=>Ge(`showTriad`,e))),H.topology&&H.topology.segments.length>0&&(U=m(H.topology),V.setTopology(U));let i=document.createElement(`p`);i.className=`detail-preview-note`;let a=A(n);i.textContent=a?b:`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=t({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let t=g.client;if(!t?.isConnected){I(`No device connected`,{error:!0}),o.disabled=!1;return}se.save(t).then(t=>{I(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{o.disabled=!1,I(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(y.append(X(`download`,`Export`,()=>{H&&Ke(H,U??null)})),a){N.prepend(T(i));return}We(y,`Calibrate`,()=>void ce(t=>e.navigate(t))),N.prepend(T(i,o))}function We(e,t,n){if(ae)return;let r=X(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,o,s=0;function c(){let t=g.client,n=t?.isConnected&&d(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===o)return;i=n,o=c;let l=++s,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let f=F(n);f===void 0&&r.remove(),u(f),a(n).then(e=>{l===s&&u(e)})}let l=g.subscribe(c);oe=()=>{s++,l()},c()}function Ge(e,t){V&&(V[e]=t)}let Ke=async(e,t)=>{let i=(await r.get(n).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:t,groups:i})};function Q(){let e=O?D[O].content.offsetHeight:0;M.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){x.position(O?D[O].tool:null)}function Je(){for(let[e,t]of[[_,y],[S,E]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=O?D[O]:null,n=e?D[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(D)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&j?.unobserve(t.content),n&&j?.observe(n.content),s.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Q(),qe(),e===`topo`&&U===null&&gt()}let Xe=!1;function Ze(){ie=!0,Be(),Ve()}function Qe(e){if(H===null)return;let t=ye(H.map,U??void 0,e);H.map=t.map,t.topology&&(U=t.topology),V?.update(H.map),U&&V?.setTopology(U),Ze()}function $e(e){if(H===null)return;let t=it(),n=H.map,r=U??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=ye(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(H.map=n,r&&(U=r),V?.update(H.map),U&&V?.setTopology(U),Ze())}function it(){let e=H?he(H.map):null;return e?e.centroid:[0,0,0]}function at(){if(H===null)return;let e=ve(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),I(`Centered on origin`)}function ot(){if(H===null)return;let e=ge(H.map,U??void 0);H.map=e.map,e.topology&&(U=e.topology),V?.update(H.map),U&&V?.setTopology(U),Ze(),I(`Scaled to unit box`)}async function st(){let e=await r.get(n);e&&(H=e,U=e.topology&&e.topology.segments.length>0?e.topology:null,V?.update(H.map),V?.setTopology(U),ie=!1,Be(),Ve(),I(`Reverted edits`))}async function ct(){H===null||!ie||(await r.setMap(n,H.map,U??void 0),ie=!1,Ve(),De=Z(U),Be(),I(`Transform saved`))}function lt(){let e=(e,n,r)=>{let i=document.createElement(`div`);i.className=`xform-row`;let a=document.createElement(`span`);a.className=`xform-label`,a.textContent=e;let o=document.createElement(`div`);o.className=`xform-fields`;let s=[];for(let e of[`X`,`Y`,`Z`]){let t=document.createElement(`label`);t.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(n),t.append(r,i),o.append(t),s.push(i)}let c=t({label:`Apply`,onClick:()=>{r(s.map(e=>parseFloat(e.value)||n)),s.forEach(e=>e.value=String(n))}});return i.append(a,o,c),i},n=e(`Move`,0,e=>Qe({translate:e})),r=e(`Rotate`,0,e=>$e(e)),i=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));Oe=X(`save`,`Save`,()=>void ct());let a=document.createElement(`div`);a.className=`xform-tools`,a.append(X(`center`,`Center`,at),X(`autoscale`,`Autoscale`,ot),X(`reset`,`Reset`,()=>void st()),Oe),D.xform.content.append(n,r,i,a),Ve()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!J){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(Y===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=Y;$.textContent=Ce(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${xe(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=D.topo.content,n=document.createElement(`div`);n.className=`topo-head`,n.textContent=`Topology`,e.append(n,ut);let r=ee({label:`Cleanup`,min:0,max:1,step:.02,value:K,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{K=e,gt()}});e.append(r.el),ke=r.el,Ae=r.input;let i=Re(`Fine-tune`,G),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=G?``:`none`;let o=()=>{ke?.classList.toggle(`k-slider--disabled`,G),Ae&&(Ae.disabled=G)};o(),i.addEventListener(`click`,()=>{G=!G,a.style.display=G?``:`none`,i.classList.toggle(`topo-disclosure--open`,G),i.setAttribute(`aria-expanded`,String(G)),o()});let s=(e,t,n,r,i)=>{a.append(ee({label:t,min:n,max:r,step:i,value:Te[e],format:e=>i>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Te[e]=t,gt(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(i,a,dt);let c=Re(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Pe(e,!1,e=>{je[t]=e,V?.setDebugOverlay(Y,je)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:Y?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=ee({label:`Stage`,min:0,max:p.length,step:1,value:Me,format:m,onInput:e=>{Me=e,Ne()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!J),h.el.classList.toggle(`topo-debug-layers--off`,!J)};g();let _=Pe(`Diagnostics`,J,e=>{J=e,g(),e?gt():(Y=null,Me=0,h.input.value=`0`,h.setValueText(m(0)),V?.setStage(null),V?.setDebugOverlay(null,je),mt())});u.append(_,d,h.el,$,ft,pt),e.append(c,u),mt(),Ee=t({label:`Save`,icon:`save`,onClick:()=>void _t()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(Ee),e.append(v),Be()}async function gt(e=!1){if(H===null||V===null)return;let t=H.map,n=e||G?{...Te}:nt(K,Te);J&&(n.debug=!0),Se?.abort();let r=new AbortController;Se=r;let i=window.setTimeout(()=>{Se===r&&(dt.style.display=``)},300);try{let e=await c(t,n,{signal:r.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,U=m(e),V.setTopology(U),Y=J?e.debug??null:null,V.setDebugOverlay(Y,je),Ne(),mt(),Be();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||I(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{Se===r&&(Se=null,clearTimeout(i),dt.style.display=`none`)}}async function _t(){if(U===null||U.segments.length===0){I(`No topology to save`,{error:!0});return}await r.setTopology(n,U),H&&(H.topology=U),De=Z(U),Be(),I(`Topology saved`)}async function vt(){if(!H)return;let e=await r.getObservations(n);if(!e){I(`This map kept no capture data`,{error:!0});return}let t=fe({name:H.name,map:H.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:C.version??null,gitCommit:C.gitCommit,gitDirty:C.gitDirty},solver:{version:null,wasmSha256:null},device:de()}),i=await ue.save(t);I(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}function yt(){if(ae)return;let e=i.preview||H===null?null:W.get(n);if(P.hidden=e===null,z.disabled=B,e===null)return;let t=B?`Sending the map to the lamp…`:`${me} ${e.reason}`;R.textContent!==t&&(R.textContent=t);let r=g.client;!e.maybeThere||B||!r?.isConnected||re===r.welcome||(re=r.welcome,se.probe(r).then(e=>{!ae&&`info`in e&&e.info.mapId===H?.map.mapId&&W.clear(n)}))}async function bt(){if(B)return;let e=g.client;if(e===null||!e.isConnected){I(`No device connected`,{error:!0}),be();return}if(H!==null){if(A(H.map)){I(k,{error:!0,ms:9e3});return}B=!0,yt();try{let t=await W.trySend(e,H.map,W.get(n)?.maybeThere);if(W.record(n,t),t!==null)return;U&&U.segments.length>0&&await e.submitTopology(U);let i=(await r.get(n))?.groups??null,a=_e();i&&i.groups.length>0&&a.supported(e)?(await a.send(e,{...i,mapId:H.map.mapId},H.map.ledCount),I(`Sent to device with ${i.groups.length} LED group${i.groups.length===1?``:`s`}`)):I(`Sent to device`)}catch(e){I(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{B=!1,yt()}}}return{el:s,title:o,details:N,onMount:()=>{j=new ResizeObserver(()=>{Je(),O&&(Q(),qe())}),j.observe(_),j.observe(y),i.preview||(j.observe(S),j.observe(E)),i.preview||(ne=[W.subscribe(yt),g.subscribe(yt)]),He()},onUnmount:()=>{ae=!0;for(let e of ne)e();j?.disconnect(),oe?.(),Se?.abort(),q?.dispose(),V?.stop(),V=null}}}export{it as MapDetailScreen};