import{An as e,Bi as t,Cl as n,Dl as r,Dn as i,En as a,Eo as o,Fi as s,Fn as c,Gd as l,Hi as u,In as d,J as f,Jn as p,Ln as m,Lt as h,Mn as g,Ni as _,Nn as v,On as y,Or as b,Pi as x,Pn as ee,Ri as S,Rt as C,Sn as w,Tn as T,Y as E,_l as te,bl as D,cl as O,dr as k,fl as ne,ji as A,jn as j,kn as M,ml as N,ol as P,sl as F,wn as I,zi as L}from"./app-startup-B5RS9xOo.js";import{a as R,c as z,i as re,l as ie,n as ae,o as oe,r as B,s as se,t as V}from"./ledGroups-DAPETH7V.js";import{o as ce,r as le,s as ue}from"./deviceMapCard-CskYvbMo.js";import{a as de,m as fe,p as pe,t as me}from"./debugMode-CKolg6wq.js";import{t as H}from"./saveFile-CHdo0iew.js";import{n as U,t as he}from"./mapNotOnLamp-C_tQVZ41.js";import{a as ge,i as _e,n as ve,o as ye,s as be}from"./groupDevice-DFQmwuPO.js";import{r as xe}from"./deviceSheet-Cb2a3dVq.js";function Se(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function Ce(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function we(e){let t=e.coincident.length,n=Ce(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${Se(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function Te(e,t,r){let i=t?structuredClone(t):null,a=document.createElement(`div`);a.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),a.append(o,s,c,l,u);let d=()=>{r(i),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!i){u.textContent=`No mesh attached`;return}u.textContent=`${i.name} · ${i.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?i.scale:i[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!i||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?i.scale=t:i[e][n]=t,d())}),t.append(r),l.append(t)}}let t=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=i.visible,t.append(a,` Show mesh`),a.addEventListener(`change`,()=>{i&&(i.visible=a.checked,d())}),t.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,l.append(t,o),o.append(P({label:`Reset alignment`,onClick:()=>{i&&(i.translation=[0,0,0],i.rotation=[0,0,0],i.scale=1,f(),d())}}),P({label:`Save mesh`,onClick:()=>{w.setMesh(e,i).then(()=>{u.textContent=`Mesh saved`}).catch(e=>n(String(e),{error:!0}))}}),P({label:`Remove mesh`,variant:`danger`,onClick:()=>{w.setMesh(e,null).then(()=>{i=null,r(null),f()}).catch(e=>n(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){n(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{i=k(new Uint8Array(t),e.name),f(),d()}).catch(e=>n(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),a}var W=!1;function G(){if(W||typeof document>`u`)return;W=!0;let e=document.createElement(`style`);e.textContent=Ee,document.head.appendChild(e)}var Ee=`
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
`;function K(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var De=Array.from({length:12},(e,t)=>V(t));function Oe(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(j(n,r))return`A group can't go inside itself.`;if(c(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=c(e.groups,r,n);return ke({...e,groups:i},t,n)}return T(e.groups).includes(n)?`There's already a group called '${n}'.`:ke({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function ke(e,t,n){let r=ie(e,Math.max(1,t)).filter(e=>(e.path===void 0||j(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function Ae(e){G();let t=!1,n=N(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let o=document.createElement(`input`);o.type=`text`,o.autocomplete=`off`,o.spellcheck=!1,o.placeholder=`e.g. Tip 3`,o.value=e.initialName??``;let s=document.createElement(`div`);s.className=`gsheet-slug`;let c=document.createElement(`div`);c.className=`gsheet-err`,c.setAttribute(`role`,`alert`),i.append(a,o,s,c);let l=document.createElement(`label`);l.className=`gsheet-field`;let u=document.createElement(`span`);u.textContent=`Inside`;let d=document.createElement(`select`),f=document.createElement(`option`);f.value=``,f.textContent=`Top level`,d.append(f);for(let t of T(e.doc.groups)){if(e.moving!==void 0&&j(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,d.append(n)}d.value=e.initialParent??``,l.append(u,d),r.append(i,l);let p=e.initialColor??De[0],m=null;e.showColor!==!1&&(m=je(p,e=>p=e).el,r.append(m));let h=P({label:e.confirmLabel,variant:`primary`,block:!0}),g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(h),e.onBack&&g.append(P({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(g),n.body.append(r);let _=()=>{let e=z(o.value);return d.value?e?`${d.value}.${e}`:`${d.value}.`:e},v=()=>{let t=_(),n=o.value.trim()!==``;s.textContent=n?`Saved as ${t}`:``;let r=n?Oe(e.doc,e.ledCount,t,e.moving):null;c.textContent=r??``,o.setAttribute(`aria-invalid`,String(r!==null)),h.disabled=!n||r!==null};return o.addEventListener(`input`,v),d.addEventListener(`change`,v),o.addEventListener(`keydown`,e=>{e.key===`Enter`&&!h.disabled&&h.click()}),h.addEventListener(`click`,()=>{let r=_();Oe(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,p))}),v(),E()||requestAnimationFrame(()=>o.focus()),{close:n.close}}function je(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of De){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,K(e)),n.dataset.c=String(e),n.style.background=K(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=f({value:l(a),title:`Group colour`,display:p,onInput:e=>{a=u(e),s(),t(a)}}),m=document.createElement(`span`);return m.textContent=`Custom…`,c.append(d.el,m),s(),n.append(r,i,c),{el:n}}function q(e,t,n){G();let r=N(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(je(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(P({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Me(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function J(e,t,n,r,i=Me(e,t,n)){G();let a=N(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(P({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Ne(e,t,n){G();let r=N(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(P({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function Pe(e,t,n){G();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(r(e.icon));let i=document.createElement(`span`);return i.textContent=e.label,n.append(i),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(E()){let n=N(e),r=document.createElement(`div`);r.className=`gsheet gmenu-list`,r.style.gap=`var(--sp-2)`;for(let e of t){let t=i(e,n.close);t.style.minHeight=`48px`,r.append(t)}n.body.append(r);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,e);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of t)a.append(i(e,s));document.body.append(a);let c=n.getBoundingClientRect(),l=a.offsetWidth,u=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,a.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function Fe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Ie(e){G();let t=N(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=M(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Fe(i),s=[`add`,`rem`,`chg`],c=[i.added.length,i.removed.length,i.changed.length],l=0;if(c.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[l++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`A running effect that uses groups switches to the new ones between frames.`;let d=document.createElement(`pre`);d.className=`gsheet-report`,d.style.display=`none`;let f=P({label:`Send`,icon:`map-to-device`,block:!0}),p=P({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});f.addEventListener(`click`,()=>{f.disabled=!0,f.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{d.style.display=``,d.textContent=e.join(`
`)||`Sent.`,f.style.display=`none`,p.querySelector(`span`).textContent=`Done`}).catch(e=>{d.style.display=``,d.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,f.disabled=!1,f.querySelector(`span`).textContent=`Try again`})});let m=document.createElement(`div`);m.className=`gsheet-btns`,m.append(f,p),n.append(r,a,u,d,m),t.body.append(n)}var Y=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Le(t){G();let i=t.map.leds.map(e=>e.id),o=new Set(t.initial??[]),s=new Set(t.locked??[]),c=`lasso`,l=!1,u=!0,f=t.topology?.associations??[],p=document.createElement(`div`);p.className=`gsel`;let h=document.createElement(`div`);h.className=`gsel-top`;let g=document.createElement(`button`);g.type=`button`,g.className=`k-btn k-btn--quiet gsel-cancel`,g.append(r(`close`));let _=document.createElement(`span`);_.textContent=`Cancel`,g.append(_);let v=document.createElement(`div`);v.className=`gsel-title`;let y=document.createElement(`b`);y.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let b=document.createElement(`span`);b.className=`gsel-count`,b.setAttribute(`aria-live`,`polite`),v.append(y,b),h.append(g,v);let x=document.createElement(`div`);x.className=`gsel-bar`,x.setAttribute(`role`,`toolbar`),x.setAttribute(`aria-label`,`Select LEDs`);let S=(e,t,n)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`gsel-tool`,i.append(r(t));let a=document.createElement(`span`);return a.textContent=e,i.append(a),i.addEventListener(`click`,n),i},C=document.createElement(`div`);C.className=`gsel-row gsel-tools`;let w=new Map;for(let e of Y){let t=S(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&f.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),w.set(e.id,t),C.append(t)}let T=document.createElement(`div`);T.className=`gsel-row gsel-actions`;let E=document.createElement(`div`);E.className=`gsel-seg`,E.setAttribute(`role`,`radiogroup`),E.setAttribute(`aria-label`,`Add or remove`),E.setAttribute(`data-layout-joined`,``);let te=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{l=t,L()}),n},D=te(`Add`,!1),O=te(`Remove`,!0);E.append(D,O);let k=S(`Invert`,`invert`,()=>{o=e(o,i),L()});k.title=`Invert (I)`;let ne=S(`Clear`,`eraser`,()=>{o=new Set,L()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=t.nextLabel,A.title=`${t.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let e=[...o].sort((e,t)=>e-t);re(),t.onNext(e)}),T.append(E,k,ne,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(r(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{u=!u,L()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),x.append(C,T,j),p.append(h,x);function F(e){if(e===`segment`&&f.length===0){n(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(e===`range`){Ne(t.map.ledCount,l,(e,n)=>{o=a(o,ee(e,n,t.map.ledCount),l?`remove`:`add`),L()});return}c=e,L()}let I=(e,t)=>{if(c===`segment`){let t=e[0];if(t===void 0)return;o=a(o,m(f,t),l?`remove`:`add`)}else o=t===`toggle`?a(o,e,`toggle`):a(o,e,l||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of w){let n=e===c;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!l)),O.setAttribute(`aria-checked`,String(l)),M.setAttribute(`aria-pressed`,String(u)),M.setAttribute(`aria-checked`,String(u));let e=c===`lasso`||c===`box`?c:`tap`;t.view.setSelectionTool(e,I),t.view.selectionNearestSide=u,t.view.setSelectedLeds(o),t.view.setLockedLeds(s.size?s:null);let n=o.size,r=d(o);b.textContent=`${n} LED${n===1?``:`s`}`+(r>1?` · ${r} runs`:``)+(s.size?` · ${s.size} from subgroups`:``),A.disabled=(t.requireSome??!0)&&n===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),ie();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)k.click();else{let e=Y.find(e=>e.key===n);e&&F(e.id)}},z=!0;function re(){z&&(z=!1,document.removeEventListener(`keydown`,R),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),p.remove())}function ie(){re(),t.onCancel()}return g.addEventListener(`click`,ie),t.screenEl.classList.add(`detail--selecting`),t.stage.append(p),document.addEventListener(`keydown`,R),L(),{close:re,ids:()=>[...o].sort((e,t)=>e-t),el:p}}function Re(e,t,n=T(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return V(i<0?0:i)}function ze(e,t,n,r){let i=T(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=K(Re(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=B(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=K(Re(e,r,i)),a.set(r,o)),o})}var X=e=>JSON.stringify(R(e).groups);function Be(e){G();let t=()=>e.map().ledCount,r=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},a=r,s=X(r),l=se(r,t()),f=null,p=!1,m=null,h=null,_=document.createElement(`div`);_.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let ee=document.createElement(`div`),C=document.createElement(`div`);C.className=`grp-head-title`,C.textContent=`Groups`;let E=document.createElement(`div`);E.className=`grp-head-meta`,ee.append(C,E);let te=ne(`more`,{title:`More`,onClick:()=>Pe(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ie();if(r.groups.length===0)return;let t=T(r.groups).length;J(``,0,e,()=>I({...r,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],te)});x.append(ee,te);let D=document.createElement(`div`);D.className=`grp-banner`,D.style.display=`none`;let O=document.createElement(`ul`);O.className=`grp-tree`,O.setAttribute(`aria-label`,`LED groups`);let k=document.createElement(`div`);k.className=`grp-empty`;let A=document.createElement(`div`);A.className=`grp-footer`;let j=P({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ue()}),M=P({label:`Save`,icon:`save`,onClick:()=>void he()});A.append(j,M);let N=P({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>_e()});N.classList.add(`grp-send`),N.style.display=`none`;let F=document.createElement(`p`);F.className=`gsheet-note`,F.style.display=`none`,_.append(x,D,O,k,A,N,F);function I(e,n=!0){r=e,l=se(r,t()),(!n||f!==null&&!l.byPath.has(f))&&(f=null),z()}function L(){let t=e.view();if(t){if(!p){t.setGroupColors(null);return}t.setGroupColors(ze(r,l,e.map(),f))}}function z(){let n=T(r.groups);E.textContent=r.groups.length===0?`No groups yet`:`${n.length} group${n.length===1?``:`s`} · ${ie()} of ${t()} LEDs grouped`,O.innerHTML=``;for(let e of n)O.append(B(e,n));if(O.style.display=n.length?``:`none`,k.style.display=n.length?`none`:``,!n.length){k.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,k.append(e)}M.disabled=X(r)===s,L(),e.onLayout()}function ie(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function B(e,t){let n=document.createElement(`li`);n.className=`grp-row`+(f===e?` grp-row--focus`:``),n.style.setProperty(`--grp-depth`,String(y(e))),n.dataset.path=e;let i=r.groups.find(t=>t.path===e),a=l.byPath.get(e),o=a?a.members.length:0,s=i?oe(i.ranges):[],c=a?a.children.length:0,u=document.createElement(`button`);u.type=`button`,u.className=`grp-swatch`,u.title=`Colour of ${e}`,u.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=K(Re(r,e,t)),u.append(p),u.addEventListener(`click`,()=>me(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(f===e));let h=document.createElement(`span`);h.className=`grp-name`+(i?``:` grp-name--implicit`),h.textContent=g(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=d(s);_.textContent=`${o} LED${o===1?``:`s`}`+(c?` · ${c} subgroup${c===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),m.append(h,_),m.addEventListener(`click`,()=>{f=f===e?null:e,z()});let b=ne(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>Pe(e,ce(e),b)),n.append(u,m,b),n}function ce(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>fe(e)},{label:`Rename`,icon:`tag`,onClick:()=>pe(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ue(e)},{label:`Move under…`,icon:`folder`,onClick:()=>pe(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>me(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>H(e)}]}function le(e,t){let n=r.groups.findIndex(t=>t.path===e);if(n>=0)return r.groups.map((e,r)=>r===n?{...e,...t}:e);let i=-1;r.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(i=n)});let a=r.groups.slice();return a.splice(i+1,0,{path:e,ranges:[],...t}),a}function ue(e=``){U({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>de(t,e)})}function de(e,i){let a=T(r.groups);Ae({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:r,ledCount:t(),initialParent:i,initialColor:V(a.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>U({title:`New group`,subtitle:i?`in ${i}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>de(e,i)}),onConfirm:(t,i)=>{let a=re({...r,groups:[...r.groups,{path:t,ranges:ae(e),color:i}]});f=t,I(a),n(`Group '${t}' created: ${e.length} LEDs`)}})}function fe(e){let t=r.groups.find(t=>t.path===e),n=t?oe(t.ranges):[],i=new Set(n),a=l.byPath.get(e)?.members??new Uint32Array;U({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!i.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{I({...r,groups:le(e,{ranges:ae(t)})}),f=e,z()}})}function pe(e,n){Ae({title:n,doc:r,ledCount:t(),initialName:g(e),initialParent:v(e),moving:e,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=c(r.groups,e,t);n!==null&&(f!==null&&(f===e||f.startsWith(e+`.`))&&(f=t+f.slice(e.length)),I({...r,groups:n}))}})}function me(e){q(`Colour of ${e}`,Re(r,e),t=>I({...r,groups:le(e,{color:t})}))}function H(e){let t=T(r.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;J(e,t,l.byPath.get(e)?.members.length??0,()=>{I({...r,groups:i(r.groups,e)},!1),n(`Deleted '${e}'`)})}function U(t){let n=e.view();if(!n)return;m?.close();let r=f;f=null,L(),m=Le({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{m=null,t.onNext(e)},onCancel:()=>{m=null,f=r,z()}})}async function he(){let t=R({...r,mapId:e.map().mapId});await w.setGroups(e.mapId,t.groups.length?t:null),a=t,s=X(r),z(),n(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let ge=ve();function _e(){let i=b.client;if(!i?.isConnected){n(`No device connected`,{error:!0});return}if(u(e.map())){n(S,{error:!0});return}let a=R({...r,mapId:e.map().mapId});if(h&&h.mapId!==a.mapId){n(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Ie({deviceName:i.welcome?.deviceName||`the device`,before:h?.groups?.groups??(h&&h.groupsHash===0?[]:null),deviceHasGroups:(h?.groupsHash??0)!==0,next:a,send:async()=>{X(r)!==s&&await he();let e=await ge.send(i,a,t());return h=await ge.read(i).catch(()=>h),be(),e}})}function ye(){let t=b.client;if(N.style.display=`none`,F.style.display=`none`,!t?.isConnected){h=null,be();return}if(!ge.supported(t)){F.style.display=``,F.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}N.style.display=``,ge.read(t).then(e=>{h=e,be()}).catch(()=>{h=null,be()}),e.onLayout()}function be(){D.innerHTML=``;let t=R({...a,mapId:e.map().mapId}),r=t.groups.length?o(t):0,i=h!==null&&h.mapId===t.mapId&&h.groupsHash!==r;if(D.style.display=i?``:`none`,i&&h){let r=h,i=r.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,i===void 0?r.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(P({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=b.client;t?.isConnected&&ge.pull(t).then(async t=>{h=t,I({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await he(),be()}).catch(e=>n(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),P({label:`Send mine`,icon:`map-to-device`,onClick:()=>_e()})),D.append(a,s)}e.onLayout()}return z(),{el:_,activate:()=>{p=!0,L(),ye()},deactivate:()=>{p=!1,f=null,m?.close(),m=null,z()},newGroup:()=>ue(),dirty:()=>X(r)!==s,dispose:()=>{m?.close(),m=null}}}var Ve=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function He(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ue(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function We(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Ge(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Z(e,t={}){let n=He(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ke(t.groups??null,n),d=Ue(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=We(s[p-1],s[p])),f.push({index:p,xyz:Ge(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ke(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=se(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function qe(e,t={}){let n=[Ve.join(`,`)];for(let r of Z(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Je(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ye(e,t={}){let n=Z(e,{...t,up:`y`}),r=Ue(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Je(o)}};return JSON.stringify(c,null,2)}function Xe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ze=!1;function Qe(){if(Ze||typeof document>`u`)return;Ze=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function $e(e){let t=b.client;if(!t?.isConnected)return null;try{return Ue(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function et(e){Qe();let{name:t,map:r,topology:i}=e,a=N(`Export map`,{desktop:`details`}),o=He(r),s=null,c=`y`,l=()=>{let e=Z(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=O({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=O({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{c=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,r,i)=>{try{H(i(),Xe(t,e),r)}catch(e){n(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(P({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>qe(r,{topology:i,channels:s,up:c,groups:e.groups??null}))}),P({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Ye(r,{name:t,topology:i,channels:s}))})),a.body.append(u,g),$e(o).then(e=>{e&&(s=e,l())})}var tt={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function nt(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function rt(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function it(e,i,a={}){let o=document.createElement(`span`);o.className=`detail-title`,o.textContent=a.preview?`Device map`:a.topologyOpen?`Topology`:a.groupsOpen?`Groups`:`Map`;let c=document.createElement(`div`);c.className=`screen screen--detail`;let d=document.createElement(`canvas`);d.className=`detail-canvas`,d.width=640,d.height=420;let f=document.createElement(`div`);f.className=`detail-meta metric`;let p=document.createElement(`div`);p.className=`detail-viewtoggles`;let m=document.createElement(`div`);m.className=`detail-stage`,m.append(d,p,f);let g=document.createElement(`div`);g.className=`detail-dock`;let v=document.createElement(`div`);v.className=`detail-toolrow`,v.addEventListener(`scroll`,Je,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,a.preview?`Map actions`:`Map editor tools`);let ee=D();a.preview||y.append(ee.el),v.append(y);let S=document.createElement(`div`);S.className=`detail-toolrow detail-actionrow`,S.addEventListener(`scroll`,Je,{passive:!0});let T=a.preview?y:document.createElement(`div`);a.preview||(T.className=`detail-tools detail-actions`,T.setAttribute(`role`,`group`),T.setAttribute(`aria-label`,`Map actions`),S.append(T));let E={xform:rt(`xform`,`detail-xform`),topo:rt(`topo`),groups:rt(`groups`,`detail-groups`),mesh:rt(`mesh`)},O=null,k=null,ne=document.createElement(`div`);ne.className=`detail-panelregion`,ne.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),a.preview||g.append(ne),g.append(v),a.preview||g.append(S);let j=document.createElement(`div`);j.className=`detail-controls`,j.append(g);let M=document.createElement(`div`);M.className=`detail-unsent`,M.setAttribute(`role`,`status`),M.hidden=!0;let N=document.createElement(`p`),R=P({label:`Send again`,onClick:()=>void bt()});M.append(N,R),c.append(m,M,j);let z=!1,re=[],ie=null,ae=!1,oe=!1,B=null,se,V=null,H=null,Ce=null,W=!1,G=.5,Ee={...tt},K=null,De=null,Oe=``,ke=null,Ae=null,je=null,q=!1,Me={coincident:!1,edges:!1,chords:!1},J=null,Ne=0,Pe=()=>{let e=J?.stages??[];B?.setStage(Ne>0?e[Ne-1]??null:null)},Fe=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Ie=(e,t,n,i)=>{let a=document.createElement(`button`);return a.type=`button`,a.className=`viewtoggle`+(n?` viewtoggle--on`:``),a.title=t,a.setAttribute(`aria-label`,t),a.setAttribute(`aria-pressed`,String(n)),a.appendChild(r(e)),a.addEventListener(`click`,()=>{n=!n,a.classList.toggle(`viewtoggle--on`,n),a.setAttribute(`aria-pressed`,String(n)),i(n)}),a},Y=(e,t,n)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`k-actiontile`,i.append(r(e));let a=document.createElement(`span`);return a.textContent=t,i.appendChild(a),i.addEventListener(`click`,n),i},Le=(e,t,n)=>{let r=E[e],i=Y(t,n,t=>{let n=O===e?null:e;Ye(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Re=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),n(t)},{capture:!0}),e),ze=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(r(`chevron-down`));let i=document.createElement(`span`);return i.textContent=e,n.appendChild(i),n},X=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Ve=()=>{if(!De)return;let e=X(H);De.disabled=e===`none`||e===Oe},He=()=>{ke&&(ke.disabled=!ae)};async function Ue(){if(a.preview)return We();let n=await w.get(i);if(oe)return;if(!n){j.hidden=!0,c.replaceChildren(F(`Map not found.`));return}V=n,yt(),o.textContent=V.name||`Map`,o.title=o.textContent,b.setSelectedMap(i);let r=V.map;B=new I(d,r),B.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,B.setTrajectory(r.trajectory??null),B.setMesh(V.mesh??null),B.start(),f.textContent=`${r.ledCount} LEDs · rms ${(V.rmsReprojPx||0).toFixed(1)} px · ${new Date(V.updatedAt).toLocaleDateString()}`+(u(r)?` · ${t}`:``),p.append(Ie(`grid`,`Grid`,B.showGrid,e=>Z(`showGrid`,e)),Ie(`triad`,`World triad`,B.showTriad,e=>Z(`showTriad`,e)),Ie(`camera-path`,`Camera path`,!1,e=>{B&&(B.showTrajectory=e)})),E.mesh.content.append(Te(i,V.mesh??null,e=>B?.setMesh(e))),K=Be({mapId:i,map:()=>V.map,topology:()=>H??V?.topology??null,view:()=>B,screenEl:c,stage:m,initial:V.groups??null,onLayout:()=>Q()}),E.groups.content.append(K.el),y.append(Le(`xform`,`move`,`Transform`),Le(`topo`,`tree`,`Topology`),Le(`groups`,`groups`,`Groups`),Le(`mesh`,`cube`,`Digital twin`)),T.append(Y(`download`,`Export`,()=>{V&&Ke(V,H??V.topology??null)}),Y(`map-to-device`,`Push`,()=>void bt()));let s=V.map.leds.length===0;T.append(Re(Y(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(i)}`)),s?`This map has no solved LEDs to register a new scan to.`:null)),me()&&T.append(Re(Y(`alert`,`Bundle`,()=>void vt()),V.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Ge(T,V.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(A(i))),V.topology&&V.topology.segments.length>0&&(H=C(V.topology),B.setTopology(H)),Oe=X(V.topology??null),ht(),a.topologyOpen?Ye(`topo`):a.groupsOpen&&Ye(`groups`)}function We(){if(V=ue(),V===null){j.hidden=!0,c.replaceChildren(F(`Nothing to preview. Open the Maps tab with the device connected.`));return}let r=V.map;B=new I(d,r),B.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,B.setTrajectory(r.trajectory??null),B.start();let i=ce.lastPulled()?.info;f.textContent=`${r.ledCount} LEDs`+(i?.mapped===void 0?``:` · ${i.mapped} mapped · ${i.interpolated??0} interpolated`),p.append(Ie(`grid`,`Grid`,B.showGrid,e=>Z(`showGrid`,e)),Ie(`triad`,`World triad`,B.showTriad,e=>Z(`showTriad`,e))),V.topology&&V.topology.segments.length>0&&(H=C(V.topology),B.setTopology(H));let a=document.createElement(`p`);a.className=`detail-preview-note`;let o=u(r);a.textContent=o?t:`Preview of the map on ${i?.deviceName??`the device`}. It hasn't been saved to your library.`;let s=P({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{s.disabled=!0;let t=b.client;if(!t?.isConnected){n(`No device connected`,{error:!0}),s.disabled=!1;return}ce.save(t).then(t=>{n(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{s.disabled=!1,n(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(y.append(Y(`download`,`Export`,()=>{V&&Ke(V,H??null)})),o){j.prepend(F(a));return}Ge(y,`Calibrate`,()=>void le(t=>e.navigate(t))),j.prepend(F(a,s))}function Ge(e,t,n){if(oe)return;let r=Y(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function c(){let t=b.client,n=t?.isConnected&&x(t.welcome)?t:null,c=n?.welcome?.sessionId;if(n===i&&c===a)return;i=n,a=c;let l=++o,u=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let d=s(n);d===void 0&&r.remove(),u(d),_(n).then(e=>{l===o&&u(e)})}let l=b.subscribe(c);se=()=>{o++,l()},c()}function Z(e,t){B&&(B[e]=t)}let Ke=async(e,t)=>{let n=(await w.get(i).catch(()=>void 0))?.groups??e.groups??null;et({name:e.name,map:e.map,topology:t,groups:n})};function Q(){let e=O?E[O].content.offsetHeight:0;ne.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function qe(){ee.position(O?E[O].tool:null)}function Je(){for(let[e,t]of[[v,y],[S,T]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ye(e){let t=O?E[O]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Xe&&(lt(),Xe=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&k?.unobserve(t.content),n&&k?.observe(n.content),c.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?K?.activate():K?.deactivate(),Q(),qe(),e===`topo`&&H===null&&gt()}let Xe=!1;function Ze(){ae=!0,Ve(),He()}function Qe(e){if(V===null)return;let t=be(V.map,H??void 0,e);V.map=t.map,t.topology&&(H=t.topology),B?.update(V.map),H&&B?.setTopology(H),Ze()}function $e(e){if(V===null)return;let t=it(),n=V.map,r=H??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=be(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(V.map=n,r&&(H=r),B?.update(V.map),H&&B?.setTopology(H),Ze())}function it(){let e=V?ge(V.map):null;return e?e.centroid:[0,0,0]}function at(){if(V===null)return;let e=ye(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),B?.update(V.map),H&&B?.setTopology(H),Ze(),n(`Centered on origin`)}function ot(){if(V===null)return;let e=_e(V.map,H??void 0);V.map=e.map,e.topology&&(H=e.topology),B?.update(V.map),H&&B?.setTopology(H),Ze(),n(`Scaled to unit box`)}async function st(){let e=await w.get(i);e&&(V=e,H=e.topology&&e.topology.segments.length>0?e.topology:null,B?.update(V.map),B?.setTopology(H),ae=!1,Ve(),He(),n(`Reverted edits`))}async function ct(){V===null||!ae||(await w.setMap(i,V.map,H??void 0),ae=!1,He(),Oe=X(H),Ve(),n(`Transform saved`))}function lt(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=P({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Qe({translate:e})),n=e(`Rotate`,0,e=>$e(e)),r=e(`Scale`,1,e=>Qe({scale:e,pivot:it()}));ke=Y(`save`,`Save`,()=>void ct());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Y(`center`,`Center`,at),Y(`autoscale`,`Autoscale`,ot),Y(`reset`,`Reset`,()=>void st()),ke),E.xform.content.append(t,n,r,i),He()}let ut=document.createElement(`div`);ut.className=`topo-summary metric`;let dt=document.createElement(`div`);dt.className=`topo-progress`,dt.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let ft=document.createElement(`div`);ft.className=`topo-debug-hint`,ft.style.display=`none`,ft.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let pt=document.createElement(`div`);pt.className=`topo-debug-list metric`;function mt(){if(!q){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}if(J===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),ft.style.display=`none`,pt.innerHTML=``;return}let e=J;$.textContent=we(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),ft.style.display=e.coincident.length>0?``:`none`,pt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${Se(e.dist)}`,pt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,pt.append(n)}}function ht(){let e=E.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,ut);let n=te({label:`Cleanup`,min:0,max:1,step:.02,value:G,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{G=e,gt()}});e.append(n.el),Ae=n.el,je=n.input;let r=ze(`Fine-tune`,W),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=W?``:`none`;let a=()=>{Ae?.classList.toggle(`k-slider--disabled`,W),je&&(je.disabled=W)};a(),r.addEventListener(`click`,()=>{W=!W,i.style.display=W?``:`none`,r.classList.toggle(`topo-disclosure--open`,W),r.setAttribute(`aria-expanded`,String(W)),a()});let o=(e,t,n,r,a)=>{i.append(te({label:t,min:n,max:r,step:a,value:Ee[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{Ee[e]=t,gt(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,dt);let s=ze(`Debug`,!1),c=!1,l=document.createElement(`div`);l.className=`topo-fine topo-debug`,l.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,l.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let u=document.createElement(`div`);u.className=`topo-debug-layers`;let d=(e,t)=>Fe(e,!1,e=>{Me[t]=e,B?.setDebugOverlay(J,Me)});u.append(d(`Flag coincident LEDs`,`coincident`),d(`Show graph edges`,`edges`),d(`Highlight loop-chords`,`chords`));let f=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],p=e=>e===0?`off`:J?.stages[e-1]?.name??f[e-1]??`stage ${e}`,m=te({label:`Stage`,min:0,max:f.length,step:1,value:Ne,format:p,onInput:e=>{Ne=e,Pe()}});m.el.classList.add(`topo-debug-stage`);let h=()=>{u.classList.toggle(`topo-debug-layers--off`,!q),m.el.classList.toggle(`topo-debug-layers--off`,!q)};h();let g=Fe(`Diagnostics`,q,e=>{q=e,h(),e?gt():(J=null,Ne=0,m.input.value=`0`,m.setValueText(p(0)),B?.setStage(null),B?.setDebugOverlay(null,Me),mt())});l.append(g,u,m.el,$,ft,pt),e.append(s,l),mt(),De=P({label:`Save`,icon:`save`,onClick:()=>void _t()});let _=document.createElement(`div`);_.className=`topo-btns`,_.append(De),e.append(_),Ve()}async function gt(e=!1){if(V===null||B===null)return;let t=V.map,r=e||W?{...Ee}:nt(G,Ee);q&&(r.debug=!0),Ce?.abort();let i=new AbortController;Ce=i;let a=window.setTimeout(()=>{Ce===i&&(dt.style.display=``)},300);try{let e=await h(t,r,{signal:i.signal,onProgress:e=>dt.textContent=`Extracting… ${Math.round(e*100)}%`});if(i.signal.aborted)return;e.mapId=t.mapId,H=C(e),B.setTopology(H),J=q?e.debug??null:null,B.setDebugOverlay(J,Me),Pe(),mt(),Ve();let n=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);ut.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${n} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||n(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{Ce===i&&(Ce=null,clearTimeout(a),dt.style.display=`none`)}}async function _t(){if(H===null||H.segments.length===0){n(`No topology to save`,{error:!0});return}await w.setTopology(i,H),V&&(V.topology=H),Oe=X(H),Ve(),n(`Topology saved`)}async function vt(){if(!V)return;let e=await w.getObservations(i);if(!e){n(`This map kept no capture data`,{error:!0});return}let t=pe({name:V.name,map:V.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:l.version??null,gitCommit:l.gitCommit,gitDirty:l.gitDirty},solver:{version:null,wasmSha256:null},device:fe()}),r=await de.save(t);n(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}function yt(){if(oe)return;let e=a.preview||V===null?null:U.get(i);if(M.hidden=e===null,R.disabled=z,e===null)return;let t=z?`Sending the map to the lamp…`:`${he} ${e.reason}`;N.textContent!==t&&(N.textContent=t);let n=b.client;!e.maybeThere||z||!n?.isConnected||ie===n.welcome||(ie=n.welcome,ce.probe(n).then(e=>{!oe&&`info`in e&&e.info.mapId===V?.map.mapId&&U.clear(i)}))}async function bt(){if(z)return;let e=b.client;if(e===null||!e.isConnected){n(`No device connected`,{error:!0}),xe();return}if(V!==null){if(u(V.map)){n(L,{error:!0,ms:9e3});return}z=!0,yt();try{let t=await U.trySend(e,V.map,U.get(i)?.maybeThere);if(U.record(i,t),t!==null)return;H&&H.segments.length>0&&await e.submitTopology(H);let r=(await w.get(i))?.groups??null,a=ve();r&&r.groups.length>0&&a.supported(e)?(await a.send(e,{...r,mapId:V.map.mapId},V.map.ledCount),n(`Sent to device with ${r.groups.length} LED group${r.groups.length===1?``:`s`}`)):n(`Sent to device`)}catch(e){n(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{z=!1,yt()}}}return{el:c,title:o,details:j,onMount:()=>{k=new ResizeObserver(()=>{Je(),O&&(Q(),qe())}),k.observe(v),k.observe(y),a.preview||(k.observe(S),k.observe(T)),a.preview||(re=[U.subscribe(yt),b.subscribe(yt)]),Ue()},onUnmount:()=>{oe=!0;for(let e of re)e();k?.disconnect(),se?.(),Ce?.abort(),K?.dispose(),B?.stop(),B=null}}}export{it as MapDetailScreen};