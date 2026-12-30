import{Ai as e,An as t,Cn as n,Dn as r,En as i,Fn as a,It as o,J as s,Jc as c,Kn as l,Li as u,Lt as d,Mi as f,Mn as p,Ni as m,Nn as h,On as g,Pi as _,Pn as v,Ri as y,Sn as b,So as x,Tn as S,Tr as C,Vi as w,Xc as T,Yc as E,al as D,bn as O,cl as k,dl as A,el as j,hl as M,jd as N,jn as P,kn as F,lr as I,nl as L,q as R,wn as z,zi as B}from"./app-startup-DfnlKBHE.js";import{a as V,c as H,i as U,l as W,n as G,o as K,r as ee,s as te,t as q}from"./ledGroups-DAPETH7V.js";import{o as ne,r as re,s as ie}from"./deviceMapCard-D4NO6NUr.js";import{m as ae,o as oe,p as se,r as ce}from"./captureBundleStore-CRW2juia.js";import{a as le,i as ue,n as de,o as fe,s as pe}from"./groupDevice-oJ7HKQod.js";import{t as me}from"./saveFile-CHdo0iew.js";import{r as he}from"./deviceSheet-BR3w5KqO.js";function ge(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function _e(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ve(e){let t=e.coincident.length,n=_e(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ge(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function ye(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),i.append(a,o,s,l,u);let d=()=>{n(r),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!r){u.textContent=`No mesh attached`;return}u.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,d())}),t.append(i),l.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,d())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,l.append(t,a),a.append(c({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,f(),d())}}),c({label:`Save mesh`,onClick:()=>{O.setMesh(e,r).then(()=>{u.textContent=`Mesh saved`}).catch(e=>A(String(e),{error:!0}))}}),c({label:`Remove mesh`,variant:`danger`,onClick:()=>{O.setMesh(e,null).then(()=>{r=null,n(null),f()}).catch(e=>A(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){A(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=I(new Uint8Array(t),e.name),f(),d()}).catch(e=>A(String(e),{error:!0})).finally(()=>{s.value=``})}}),f(),i}var be=!1;function J(){if(be||typeof document>`u`)return;be=!0;let e=document.createElement(`style`);e.textContent=xe,document.head.appendChild(e)}var xe=`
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
`;function Y(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var Se=Array.from({length:12},(e,t)=>q(t));function X(e,t,r,i){if(r===``||r.endsWith(`.`))return`Type a name.`;if(i!==void 0){if(r===i)return null;if(F(r,i))return`A group can't go inside itself.`;if(h(e.groups,i,r)===null)return`There's already a group called '${r}'.`;let n=h(e.groups,i,r);return Ce({...e,groups:n},t,r)}return n(e.groups).includes(r)?`There's already a group called '${r}'.`:Ce({...e,groups:[...e.groups,{path:r,ranges:[0,1]}]},t,r)}function Ce(e,t,n){let r=W(e,Math.max(1,t)).filter(e=>(e.path===void 0||F(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function we(e){J();let t=!1,r=L(e.title,{onClose:()=>{t||e.onClose?.()}}),i=document.createElement(`div`);if(i.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,i.append(t)}let a=document.createElement(`label`);a.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let l=document.createElement(`input`);l.type=`text`,l.autocomplete=`off`,l.spellcheck=!1,l.placeholder=`e.g. Tip 3`,l.value=e.initialName??``;let u=document.createElement(`div`);u.className=`gsheet-slug`;let d=document.createElement(`div`);d.className=`gsheet-err`,d.setAttribute(`role`,`alert`),a.append(o,l,u,d);let f=document.createElement(`label`);f.className=`gsheet-field`;let p=document.createElement(`span`);p.textContent=`Inside`;let m=document.createElement(`select`),h=document.createElement(`option`);h.value=``,h.textContent=`Top level`,m.append(h);for(let t of n(e.doc.groups)){if(e.moving!==void 0&&F(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,m.append(n)}m.value=e.initialParent??``,f.append(p,m),i.append(a,f);let g=e.initialColor??Se[0],_=null;e.showColor!==!1&&(_=Te(g,e=>g=e).el,i.append(_));let v=c({label:e.confirmLabel,variant:`primary`,block:!0}),y=document.createElement(`div`);y.className=`gsheet-btns`,y.append(v),e.onBack&&y.append(c({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,r.close(),e.onBack?.()}})),i.append(y),r.body.append(i);let b=()=>{let e=H(l.value);return m.value?e?`${m.value}.${e}`:`${m.value}.`:e},x=()=>{let t=b(),n=l.value.trim()!==``;u.textContent=n?`Saved as ${t}`:``;let r=n?X(e.doc,e.ledCount,t,e.moving):null;d.textContent=r??``,l.setAttribute(`aria-invalid`,String(r!==null)),v.disabled=!n||r!==null};return l.addEventListener(`input`,x),m.addEventListener(`change`,x),l.addEventListener(`keydown`,e=>{e.key===`Enter`&&!v.disabled&&v.click()}),v.addEventListener(`click`,()=>{let n=b();X(e.doc,e.ledCount,n,e.moving)===null&&(t=!0,r.close(),e.onConfirm(n,g))}),x(),s()||requestAnimationFrame(()=>l.focus()),{close:r.close}}function Te(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of Se){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,Y(e)),n.dataset.c=String(e),n.style.background=Y(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let u=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],d=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),f=R({value:u(a),title:`Group colour`,display:l,onInput:e=>{a=d(e),s(),t(a)}}),p=document.createElement(`span`);return p.textContent=`Custom…`,c.append(f.el,p),s(),n.append(r,i,c),{el:n}}function Ee(e,t,n){J();let r=L(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Te(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(c({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Z(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function De(e,t,n,r,i=Z(e,t,n)){J();let a=L(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let l=document.createElement(`p`);l.className=`gsheet-note`,l.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(c({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,l,u),a.body.append(o)}function Oe(e,t,n){J();let r=L(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},l=s(`From LED`,0),u=s(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(c({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(l.value),Number(u.value))}})),i.append(a,o,d),r.body.append(i)}function ke(e,t,n){J();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(M(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(s()){let n=L(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let a=new AbortController,o=()=>{a.abort(),i.remove()};for(let e of t)i.append(r(e,o));document.body.append(i);let c=n.getBoundingClientRect(),l=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,i.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||o()},{signal:a.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&o(),{signal:a.signal})},0)}function Ae(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function je(e){J();let t=L(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=r(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Ae(a),l=[`add`,`rem`,`chg`],u=[a.added.length,a.removed.length,a.changed.length],d=0;if(u.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=l[t],n.textContent=s[d++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=c({label:`Send`,icon:`map-to-device`,block:!0}),h=c({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),n.append(i,o,f,p,g),t.body.append(n)}var Me=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ne(e){J();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),i=`lasso`,o=!1,s=!0,c=e.topology?.associations??[],l=document.createElement(`div`);l.className=`gsel`;let u=document.createElement(`div`);u.className=`gsel-top`;let d=document.createElement(`button`);d.type=`button`,d.className=`k-btn k-btn--quiet gsel-cancel`,d.append(M(`close`));let f=document.createElement(`span`);f.textContent=`Cancel`,d.append(f);let m=document.createElement(`div`);m.className=`gsel-title`;let h=document.createElement(`b`);h.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let _=document.createElement(`span`);_.className=`gsel-count`,_.setAttribute(`aria-live`,`polite`),m.append(h,_),u.append(d,m);let y=document.createElement(`div`);y.className=`gsel-bar`,y.setAttribute(`role`,`toolbar`),y.setAttribute(`aria-label`,`Select LEDs`);let b=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(M(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},x=document.createElement(`div`);x.className=`gsel-row gsel-tools`;let S=new Map;for(let e of Me){let t=b(e.label,e.icon,()=>L(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&c.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),S.set(e.id,t),x.append(t)}let C=document.createElement(`div`);C.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{o=t,B()}),n},E=T(`Add`,!1),D=T(`Remove`,!0);w.append(E,D);let O=b(`Invert`,`invert`,()=>{n=g(n,t),B()});O.title=`Invert (I)`;let k=b(`Clear`,`eraser`,()=>{n=new Set,B()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=e.nextLabel,j.title=`${e.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let t=[...n].sort((e,t)=>e-t);U(),e.onNext(t)}),C.append(w,O,k,j);let N=document.createElement(`div`);N.className=`gsel-opts`;let P=document.createElement(`button`);P.type=`button`,P.className=`gsel-near`,P.setAttribute(`role`,`switch`);let F=document.createElement(`span`);F.textContent=`Nearest side only`,P.append(M(`eye`),F),P.title=`Lasso and box take only the LEDs facing you`,P.addEventListener(`click`,()=>{s=!s,B()});let I=document.createElement(`span`);I.className=`gsel-hint`,I.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,N.append(P,I),y.append(x,C,N),l.append(u,y);function L(t){if(t===`segment`&&c.length===0){A(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Oe(e.map.ledCount,o,(t,r)=>{n=z(n,p(t,r,e.map.ledCount),o?`remove`:`add`),B()});return}i=t,B()}let R=(e,t)=>{if(i===`segment`){let t=e[0];if(t===void 0)return;n=z(n,a(c,t),o?`remove`:`add`)}else n=t===`toggle`?z(n,e,`toggle`):z(n,e,o||t===`remove`?`remove`:`add`);B()};function B(){for(let[e,t]of S){let n=e===i;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!o)),D.setAttribute(`aria-checked`,String(o)),P.setAttribute(`aria-pressed`,String(s)),P.setAttribute(`aria-checked`,String(s));let t=i===`lasso`||i===`box`?i:`tap`;e.view.setSelectionTool(t,R),e.view.selectionNearestSide=s,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let a=n.size,c=v(n);_.textContent=`${a} LED${a===1?``:`s`}`+(c>1?` · ${c} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),j.disabled=(e.requireSome??!0)&&a===0}let V=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),W();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)O.click();else{let e=Me.find(e=>e.key===n);e&&L(e.id)}},H=!0;function U(){H&&(H=!1,document.removeEventListener(`keydown`,V),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),l.remove())}function W(){U(),e.onCancel()}return d.addEventListener(`click`,W),e.screenEl.classList.add(`detail--selecting`),e.stage.append(l),document.addEventListener(`keydown`,V),B(),{close:U,ids:()=>[...n].sort((e,t)=>e-t),el:l}}function Pe(e,t,r=n(e.groups)){let i=e.groups.find(e=>e.path===t)?.color??0;if(i)return i;let a=r.indexOf(t);return q(a<0?0:a)}function Fe(e,t,r,i){let a=n(e.groups);if(i!==null){let n=t.byPath.get(i),o=new Set(n?Array.from(n.members):[]),s=Y(Pe(e,i,a));return r.leds.map(e=>o.has(e.id)?s:null)}let o=new Map;return r.leds.map(n=>{let r=ee(t,n.id);if(r===null)return null;let i=o.get(r);return i===void 0&&(i=Y(Pe(e,r,a)),o.set(r,i)),i})}var Q=e=>JSON.stringify(V(e).groups);function Ie(e){J();let r=()=>e.map().ledCount,a=e.initial?{mapId:e.map().mapId,groups:e.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:e.map().mapId,groups:[]},o=a,s=Q(a),l=te(a,r()),d=null,f=!1,p=null,m=null,g=document.createElement(`div`);g.className=`grp-panel`;let _=document.createElement(`div`);_.className=`grp-head`;let y=document.createElement(`div`),b=document.createElement(`div`);b.className=`grp-head-title`,b.textContent=`Groups`;let T=document.createElement(`div`);T.className=`grp-head-meta`,y.append(b,T);let E=j(`more`,{title:`More`,onClick:()=>ke(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=W();if(a.groups.length===0)return;let t=n(a.groups).length;De(``,0,e,()=>z({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],E)});_.append(y,E);let D=document.createElement(`div`);D.className=`grp-banner`,D.style.display=`none`;let k=document.createElement(`ul`);k.className=`grp-tree`,k.setAttribute(`aria-label`,`LED groups`);let M=document.createElement(`div`);M.className=`grp-empty`;let N=document.createElement(`div`);N.className=`grp-footer`;let F=c({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>ie()}),I=c({label:`Save`,icon:`save`,onClick:()=>void fe()});N.append(F,I);let L=c({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>me()});L.classList.add(`grp-send`),L.style.display=`none`;let R=document.createElement(`p`);R.className=`gsheet-note`,R.style.display=`none`,g.append(_,D,k,M,N,L,R);function z(e,t=!0){a=e,l=te(a,r()),(!t||d!==null&&!l.byPath.has(d))&&(d=null),H()}function B(){let t=e.view();if(t){if(!f){t.setGroupColors(null);return}t.setGroupColors(Fe(a,l,e.map(),d))}}function H(){let t=n(a.groups);T.textContent=a.groups.length===0?`No groups yet`:`${t.length} group${t.length===1?``:`s`} · ${W()} of ${r()} LEDs grouped`,k.innerHTML=``;for(let e of t)k.append(ee(e,t));if(k.style.display=t.length?``:`none`,M.style.display=t.length?`none`:``,!t.length){M.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,M.append(e)}I.disabled=Q(a)===s,B(),e.onLayout()}function W(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function ee(e,n){let r=document.createElement(`li`);r.className=`grp-row`+(d===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(i(e))),r.dataset.path=e;let o=a.groups.find(t=>t.path===e),s=l.byPath.get(e),c=s?s.members.length:0,u=o?K(o.ranges):[],f=s?s.children.length:0,p=document.createElement(`button`);p.type=`button`,p.className=`grp-swatch`,p.title=`Colour of ${e}`,p.setAttribute(`aria-label`,`Colour of ${e}`);let m=document.createElement(`span`);m.className=`grp-swatch-dot`,m.style.background=Y(Pe(a,e,n)),p.append(m),p.addEventListener(`click`,()=>ce(e));let h=document.createElement(`button`);h.type=`button`,h.className=`grp-main`,h.setAttribute(`aria-pressed`,String(d===e));let g=document.createElement(`span`);g.className=`grp-name`+(o?``:` grp-name--implicit`),g.textContent=t(e);let _=document.createElement(`span`);_.className=`grp-count`;let y=v(u);_.textContent=`${c} LED${c===1?``:`s`}`+(f?` · ${f} subgroup${f===1?``:`s`}`:``)+(y>1?` · ${y} runs`:``),h.append(g,_),h.addEventListener(`click`,()=>{d=d===e?null:e,H()});let b=j(`more`,{title:`Options for ${e}`,className:`grp-more`});return b.addEventListener(`click`,()=>ke(e,ne(e),b)),r.append(p,h,b),r}function ne(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>oe(e)},{label:`Rename`,icon:`tag`,onClick:()=>se(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>ie(e)},{label:`Move under…`,icon:`folder`,onClick:()=>se(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ce(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>le(e)}]}function re(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function ie(e=``){ue({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ae(t,e)})}function ae(e,t){let i=n(a.groups);we({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:r(),initialParent:t,initialColor:q(i.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>ue({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ae(e,t)}),onConfirm:(t,n)=>{let r=U({...a,groups:[...a.groups,{path:t,ranges:G(e),color:n}]});d=t,z(r),A(`Group '${t}' created: ${e.length} LEDs`)}})}function oe(e){let t=a.groups.find(t=>t.path===e),n=t?K(t.ranges):[],r=new Set(n),i=l.byPath.get(e)?.members??new Uint32Array;ue({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{z({...a,groups:re(e,{ranges:G(t)})}),d=e,H()}})}function se(e,n){we({title:n,doc:a,ledCount:r(),initialName:t(e),initialParent:P(e),moving:e,showColor:!1,confirmLabel:n===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=h(a.groups,e,t);n!==null&&(d!==null&&(d===e||d.startsWith(e+`.`))&&(d=t+d.slice(e.length)),z({...a,groups:n}))}})}function ce(e){Ee(`Colour of ${e}`,Pe(a,e),t=>z({...a,groups:re(e,{color:t})}))}function le(e){let t=n(a.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;De(e,t,l.byPath.get(e)?.members.length??0,()=>{z({...a,groups:S(a.groups,e)},!1),A(`Deleted '${e}'`)})}function ue(t){let n=e.view();if(!n)return;p?.close();let r=d;d=null,B(),p=Ne({screenEl:e.screenEl,stage:e.stage,view:n,map:e.map(),topology:e.topology(),title:t.title,...t.subtitle?{subtitle:t.subtitle}:{},initial:t.initial,locked:t.locked??[],nextLabel:t.nextLabel,requireSome:t.requireSome,onNext:e=>{p=null,t.onNext(e)},onCancel:()=>{p=null,d=r,H()}})}async function fe(){let t=V({...a,mapId:e.map().mapId});await O.setGroups(e.mapId,t.groups.length?t:null),o=t,s=Q(a),H(),A(t.groups.length?`Saved ${t.groups.length} group${t.groups.length===1?``:`s`}`:`Groups cleared`)}let pe=de();function me(){let t=C.client;if(!t?.isConnected){A(`No device connected`,{error:!0});return}if(w(e.map())){A(u,{error:!0});return}let n=V({...a,mapId:e.map().mapId});if(m&&m.mapId!==n.mapId){A(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}je({deviceName:t.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:n,send:async()=>{Q(a)!==s&&await fe();let e=await pe.send(t,n,r());return m=await pe.read(t).catch(()=>m),ge(),e}})}function he(){let t=C.client;if(L.style.display=`none`,R.style.display=`none`,!t?.isConnected){m=null,ge();return}if(!pe.supported(t)){R.style.display=``,R.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,e.onLayout();return}L.style.display=``,pe.read(t).then(e=>{m=e,ge()}).catch(()=>{m=null,ge()}),e.onLayout()}function ge(){D.innerHTML=``;let t=V({...o,mapId:e.map().mapId}),n=t.groups.length?x(t):0,r=m!==null&&m.mapId===t.mapId&&m.groupsHash!==n;if(D.style.display=r?``:`none`,r&&m){let n=m,r=n.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?n.groupsHash===0?`The fixture has no groups; this map has ${t.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${t.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(c({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let t=C.client;t?.isConnected&&pe.pull(t).then(async t=>{m=t,z({mapId:e.map().mapId,groups:(t.groups?.groups??[]).map(e=>({...e}))},!1),await fe(),ge()}).catch(e=>A(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),c({label:`Send mine`,icon:`map-to-device`,onClick:()=>me()})),D.append(i,o)}e.onLayout()}return H(),{el:g,activate:()=>{f=!0,B(),he()},deactivate:()=>{f=!1,d=null,p?.close(),p=null,H()},newGroup:()=>ie(),dirty:()=>Q(a)!==s,dispose:()=>{p?.close(),p=null}}}var Le=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Re(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function ze(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Be(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Ve(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function He(e,t={}){let n=Re(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ue(t.groups??null,n),d=ze(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Be(s[p-1],s[p])),f.push({index:p,xyz:Ve(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ue(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=te(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function $(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function We(e,t={}){let n=[Le.join(`,`)];for(let r of He(e,t))n.push([r.index,$(r.xyz[0],5),$(r.xyz[1],5),$(r.xyz[2],5),+!!r.mapped,$(r.confidence,3),r.channel,r.channelIndex,r.segment,$(r.arclength,5),$(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ge(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ke(e,t={}){let n=He(e,{...t,up:`y`}),r=ze(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number($(e.xyz[0],5)),y:Number($(e.xyz[1],5)),z:Number($(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ge(o)}};return JSON.stringify(c,null,2)}function qe(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Je=!1;function Ye(){if(Je||typeof document>`u`)return;Je=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Xe(e){let t=C.client;if(!t?.isConnected)return null;try{return ze(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Ze(e){Ye();let{name:t,map:n,topology:r}=e,i=L(`Export map`,{desktop:`details`}),a=Re(n),o=null,s=`y`,l=()=>{let e=He(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};l();let u=document.createElement(`div`);u.className=`mapexport-row`;let d=document.createElement(`span`);d.className=`mapexport-label`,d.textContent=`CSV up axis`;let f=T({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>m(`y`)}),p=T({label:`Z up (Blender)`,onClick:()=>m(`z`)}),m=e=>{s=e,f.classList.toggle(`k-chip--on`,e===`y`),p.classList.toggle(`k-chip--on`,e===`z`)};u.append(d,f,p);let h=(e,n,r)=>{try{me(r(),qe(t,e),n)}catch(e){A(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},g=document.createElement(`div`);g.className=`mapexport-actions`,g.append(c({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>We(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),c({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Ke(n,{name:t,topology:r,channels:o}))})),i.body.append(u,g),Xe(a).then(e=>{e&&(o=e,l())})}var Qe={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function $e(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function et(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function tt(t,n,r={}){let i=document.createElement(`span`);i.className=`detail-title`,i.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let a=document.createElement(`div`);a.className=`screen screen--detail`;let s=document.createElement(`canvas`);s.className=`detail-canvas`,s.width=640,s.height=420;let l=document.createElement(`div`);l.className=`detail-meta metric`;let u=document.createElement(`div`);u.className=`detail-viewtoggles`;let p=document.createElement(`div`);p.className=`detail-stage`,p.append(s,u,l);let h=document.createElement(`div`);h.className=`detail-dock`;let g=document.createElement(`div`);g.className=`detail-toolrow`,g.addEventListener(`scroll`,Be,{passive:!0});let v=document.createElement(`div`);v.className=`detail-tools`,v.setAttribute(`role`,`group`),v.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let x=k();r.preview||v.append(x.el),g.append(v);let S=document.createElement(`div`);S.className=`detail-toolrow detail-actionrow`,S.addEventListener(`scroll`,Be,{passive:!0});let T=r.preview?v:document.createElement(`div`);r.preview||(T.className=`detail-tools detail-actions`,T.setAttribute(`role`,`group`),T.setAttribute(`aria-label`,`Map actions`),S.append(T));let j={xform:et(`xform`,`detail-xform`),topo:et(`topo`),groups:et(`groups`,`detail-groups`),mesh:et(`mesh`)},P=null,F=null,I=document.createElement(`div`);I.className=`detail-panelregion`,I.append(j.xform.el,j.topo.el,j.groups.el,j.mesh.el),r.preview||h.append(I),h.append(g),r.preview||h.append(S);let L=document.createElement(`div`);L.className=`detail-controls`,L.append(h),a.append(p,L);let R=!1,z=!1,V=null,H,U=null,W=null,G=null,K=!1,ee=.5,te={...Qe},q=null,me=null,_e=``,be=null,J=null,xe=null,Y=!1,Se={coincident:!1,edges:!1,chords:!1},X=null,Ce=0,we=()=>{let e=X?.stages??[];V?.setStage(Ce>0?e[Ce-1]??null:null)},Te=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Ee=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(M(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},Z=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(M(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},De=(e,t,n)=>{let r=j[e],i=Z(t,n,t=>{let n=P===e?null:e;Ve(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Oe=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),A(t)},{capture:!0}),e),ke=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(M(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Ae=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},je=()=>{if(!me)return;let e=Ae(W);me.disabled=e===`none`||e===_e},Me=()=>{be&&(be.disabled=!R)};async function Ne(){if(r.preview)return Pe();let o=await O.get(n);if(z)return;if(!o){L.hidden=!0,a.replaceChildren(E(`Map not found.`));return}U=o,i.textContent=U.name||`Map`,i.title=i.textContent,C.setSelectedMap(n);let c=U.map;V=new b(s,c),V.hintRightInset=()=>u.offsetWidth?u.offsetWidth+8:0,V.setTrajectory(c.trajectory??null),V.setMesh(U.mesh??null),V.start(),l.textContent=`${c.ledCount} LEDs · rms ${(U.rmsReprojPx||0).toFixed(1)} px · ${new Date(U.updatedAt).toLocaleDateString()}`+(w(c)?` · ${B}`:``),u.append(Ee(`grid`,`Grid`,V.showGrid,e=>Q(`showGrid`,e)),Ee(`triad`,`World triad`,V.showTriad,e=>Q(`showTriad`,e)),Ee(`camera-path`,`Camera path`,!1,e=>{V&&(V.showTrajectory=e)})),j.mesh.content.append(ye(n,U.mesh??null,e=>V?.setMesh(e))),q=Ie({mapId:n,map:()=>U.map,topology:()=>W??U?.topology??null,view:()=>V,screenEl:a,stage:p,initial:U.groups??null,onLayout:()=>Re()}),j.groups.content.append(q.el),v.append(De(`xform`,`move`,`Transform`),De(`topo`,`tree`,`Topology`),De(`groups`,`groups`,`Groups`),De(`mesh`,`cube`,`Digital twin`)),T.append(Z(`download`,`Export`,()=>{U&&Le(U,W??U.topology??null)}),Z(`map-to-device`,`Push`,()=>void dt()));let f=U.map.leds.length===0;T.append(Oe(Z(`camera`,`Add scan`,()=>t.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),f?`This map has no solved LEDs to register a new scan to.`:null)),oe()&&T.append(Oe(Z(`alert`,`Bundle`,()=>void ut()),U.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Fe(T,U.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>t.navigate(e(n))),U.topology&&U.topology.segments.length>0&&(W=d(U.topology),V.setTopology(W)),_e=Ae(U.topology??null),st(),r.topologyOpen?Ve(`topo`):r.groupsOpen&&Ve(`groups`)}function Pe(){if(U=ie(),U===null){L.hidden=!0,a.replaceChildren(E(`Nothing to preview. Open the Maps tab with the device connected.`));return}let e=U.map;V=new b(s,e),V.hintRightInset=()=>u.offsetWidth?u.offsetWidth+8:0,V.setTrajectory(e.trajectory??null),V.start();let n=ne.lastPulled()?.info;l.textContent=`${e.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),u.append(Ee(`grid`,`Grid`,V.showGrid,e=>Q(`showGrid`,e)),Ee(`triad`,`World triad`,V.showTriad,e=>Q(`showTriad`,e))),U.topology&&U.topology.segments.length>0&&(W=d(U.topology),V.setTopology(W));let r=document.createElement(`p`);r.className=`detail-preview-note`;let i=w(e);r.textContent=i?B:`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let o=c({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{o.disabled=!0;let e=C.client;if(!e?.isConnected){A(`No device connected`,{error:!0}),o.disabled=!1;return}ne.save(e).then(e=>{A(`Map saved to library`),t.navigate(`/map/${e}`)}).catch(e=>{o.disabled=!1,A(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});if(v.append(Z(`download`,`Export`,()=>{U&&Le(U,W??null)})),i){L.prepend(E(r));return}Fe(v,`Calibrate`,()=>void re(e=>t.navigate(e))),L.prepend(E(r,o))}function Fe(e,t,n){if(z)return;let r=Z(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=C.client,n=t?.isConnected&&m(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=_(n);u===void 0&&r.remove(),l(u),f(n).then(e=>{c===o&&l(e)})}let c=C.subscribe(s);H=()=>{o++,c()},s()}function Q(e,t){V&&(V[e]=t)}let Le=async(e,t)=>{let r=(await O.get(n).catch(()=>void 0))?.groups??e.groups??null;Ze({name:e.name,map:e.map,topology:t,groups:r})};function Re(){let e=P?j[P].content.offsetHeight:0;I.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function ze(){x.position(P?j[P].tool:null)}function Be(){for(let[e,t]of[[g,v],[S,T]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Ve(e){let t=P?j[P]:null,n=e?j[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),P=e,e===`xform`&&!He&&(Xe(),He=!0);for(let e of Object.values(j)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&F?.unobserve(t.content),n&&F?.observe(n.content),a.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?q?.activate():q?.deactivate(),Re(),ze(),e===`topo`&&W===null&&ct()}let He=!1;function Ue(){R=!0,je(),Me()}function $(e){if(U===null)return;let t=pe(U.map,W??void 0,e);U.map=t.map,t.topology&&(W=t.topology),V?.update(U.map),W&&V?.setTopology(W),Ue()}function We(e){if(U===null)return;let t=Ge(),n=U.map,r=W??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=pe(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(U.map=n,r&&(W=r),V?.update(U.map),W&&V?.setTopology(W),Ue())}function Ge(){let e=U?le(U.map):null;return e?e.centroid:[0,0,0]}function Ke(){if(U===null)return;let e=fe(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),V?.update(U.map),W&&V?.setTopology(W),Ue(),A(`Centered on origin`)}function qe(){if(U===null)return;let e=ue(U.map,W??void 0);U.map=e.map,e.topology&&(W=e.topology),V?.update(U.map),W&&V?.setTopology(W),Ue(),A(`Scaled to unit box`)}async function Je(){let e=await O.get(n);e&&(U=e,W=e.topology&&e.topology.segments.length>0?e.topology:null,V?.update(U.map),V?.setTopology(W),R=!1,je(),Me(),A(`Reverted edits`))}async function Ye(){U===null||!R||(await O.setMap(n,U.map,W??void 0),R=!1,Me(),_e=Ae(W),je(),A(`Transform saved`))}function Xe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=c({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>$({translate:e})),n=e(`Rotate`,0,e=>We(e)),r=e(`Scale`,1,e=>$({scale:e,pivot:Ge()}));be=Z(`save`,`Save`,()=>void Ye());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Z(`center`,`Center`,Ke),Z(`autoscale`,`Autoscale`,qe),Z(`reset`,`Reset`,()=>void Je()),be),j.xform.content.append(t,n,r,i),Me()}let tt=document.createElement(`div`);tt.className=`topo-summary metric`;let nt=document.createElement(`div`);nt.className=`topo-progress`,nt.style.display=`none`;let rt=document.createElement(`div`);rt.className=`topo-debug-summary metric`;let it=document.createElement(`div`);it.className=`topo-debug-hint`,it.style.display=`none`,it.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let at=document.createElement(`div`);at.className=`topo-debug-list metric`;function ot(){if(!Y){rt.textContent=``,rt.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}if(X===null){rt.textContent=`Diagnostics on — extracting…`,rt.classList.remove(`topo-debug-summary--warn`),it.style.display=`none`,at.innerHTML=``;return}let e=X;rt.textContent=ve(e),rt.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),it.style.display=e.coincident.length>0?``:`none`,at.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ge(e.dist)}`,at.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,at.append(n)}}function st(){let e=j.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,tt);let n=D({label:`Cleanup`,min:0,max:1,step:.02,value:ee,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{ee=e,ct()}});e.append(n.el),J=n.el,xe=n.input;let r=ke(`Fine-tune`,K),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=K?``:`none`;let a=()=>{J?.classList.toggle(`k-slider--disabled`,K),xe&&(xe.disabled=K)};a(),r.addEventListener(`click`,()=>{K=!K,i.style.display=K?``:`none`,r.classList.toggle(`topo-disclosure--open`,K),r.setAttribute(`aria-expanded`,String(K)),a()});let o=(e,t,n,r,a)=>{i.append(D({label:t,min:n,max:r,step:a,value:te[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{te[e]=t,ct(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,nt);let s=ke(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,s.classList.toggle(`topo-disclosure--open`,l),s.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>Te(e,!1,e=>{Se[t]=e,V?.setDebugOverlay(X,Se)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:X?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=D({label:`Stage`,min:0,max:p.length,step:1,value:Ce,format:m,onInput:e=>{Ce=e,we()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!Y),h.el.classList.toggle(`topo-debug-layers--off`,!Y)};g();let _=Te(`Diagnostics`,Y,e=>{Y=e,g(),e?ct():(X=null,Ce=0,h.input.value=`0`,h.setValueText(m(0)),V?.setStage(null),V?.setDebugOverlay(null,Se),ot())});u.append(_,d,h.el,rt,it,at),e.append(s,u),ot(),me=c({label:`Save`,icon:`save`,onClick:()=>void lt()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(me),e.append(v),je()}async function ct(e=!1){if(U===null||V===null)return;let t=U.map,n=e||K?{...te}:$e(ee,te);Y&&(n.debug=!0),G?.abort();let r=new AbortController;G=r;let i=window.setTimeout(()=>{G===r&&(nt.style.display=``)},300);try{let e=await o(t,n,{signal:r.signal,onProgress:e=>nt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,W=d(e),V.setTopology(W),X=Y?e.debug??null:null,V.setDebugOverlay(X,Se),we(),ot(),je();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);tt.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||A(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{G===r&&(G=null,clearTimeout(i),nt.style.display=`none`)}}async function lt(){if(W===null||W.segments.length===0){A(`No topology to save`,{error:!0});return}await O.setTopology(n,W),U&&(U.topology=W),_e=Ae(W),je(),A(`Topology saved`)}async function ut(){if(!U)return;let e=await O.getObservations(n);if(!e){A(`This map kept no capture data`,{error:!0});return}let t=se({name:U.name,map:U.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:N.version??null,gitCommit:N.gitCommit,gitDirty:N.gitDirty},solver:{version:null,wasmSha256:null},device:ae()}),r=await ce.save(t);A(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function dt(){let e=C.client;if(e===null||!e.isConnected){A(`No device connected`,{error:!0}),he();return}if(U!==null){if(w(U.map)){A(y,{error:!0,ms:9e3});return}try{await e.submitMap(U.map),W&&W.segments.length>0&&await e.submitTopology(W);let t=(await O.get(n))?.groups??null,r=de();t&&t.groups.length>0&&r.supported(e)?(await r.send(e,{...t,mapId:U.map.mapId},U.map.ledCount),A(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):A(`Sent to device`)}catch(e){A(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}}return{el:a,title:i,details:L,onMount:()=>{F=new ResizeObserver(()=>{Be(),P&&(Re(),ze())}),F.observe(g),F.observe(v),r.preview||(F.observe(S),F.observe(T)),Ne()},onUnmount:()=>{z=!0,F?.disconnect(),H?.(),G?.abort(),q?.dispose(),V?.stop(),V=null}}}export{tt as MapDetailScreen};