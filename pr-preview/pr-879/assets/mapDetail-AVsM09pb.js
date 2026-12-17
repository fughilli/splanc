import{$t as e,Aa as t,Ea as n,Fa as r,Ga as i,Gt as a,Ht as o,Jt as s,Kt as c,Ma as l,Qn as u,Qt as d,Ra as f,Ta as p,Ut as m,Va as h,Vt as g,Wt as _,Xt as v,Yt as y,Zt as b,at as x,bs as S,en as C,er as ee,fn as w,mn as T,nr as E,ot as D,qt as O,tr as te,wa as k,zt as A}from"./app-startup-COsFw2JZ.js";import{a as j,c as M,i as N,l as P,n as F,o as I,r as L,s as R,t as z}from"./ledGroups-DAPETH7V.js";import{n as B,s as V,t as H}from"./hsvPicker-BUbfPtu7.js";import{o as ne,r as re,s as ie}from"./deviceMapCard-BnLFZAZ9.js";import{m as ae,o as oe,p as se,r as ce}from"./captureBundleStore-yWPobWzJ.js";import{a as le,i as ue,n as de,o as fe,s as pe}from"./groupDevice-CLTz7JQk.js";import{f as me}from"./deviceGroups-DsQVggKI.js";import{r as he}from"./deviceSheet-CLixnEwa.js";import{t as U}from"./saveFile-CHdo0iew.js";function ge(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function _e(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ve(e){let t=e.coincident.length,n=_e(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ge(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function ye(e,t,n){let r=t?structuredClone(t):null,i=document.createElement(`div`);i.className=`mesh-panel`;let a=document.createElement(`div`);a.className=`topo-head`,a.textContent=`Digital twin · mesh overlay`;let o=document.createElement(`p`);o.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let s=document.createElement(`input`);s.type=`file`,s.accept=`.obj,.stl`,s.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let c=document.createElement(`div`),l=document.createElement(`p`);l.setAttribute(`role`,`status`),i.append(a,o,s,c,l);let u=()=>{n(r),l.textContent=`Unsaved mesh alignment`};function d(){if(c.replaceChildren(),!r){l.textContent=`No mesh attached`;return}l.textContent=`${r.name} · ${r.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let i=document.createElement(`input`);i.type=`number`,i.step=e===`rotation`?`1`:`0.01`,i.style.width=`6em`,e===`scale`&&(i.min=`0.000001`),i.value=String(e===`scale`?r.scale:r[e][n]),i.addEventListener(`input`,()=>{let t=i.valueAsNumber;!r||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?r.scale=t:r[e][n]=t,u())}),t.append(i),c.append(t)}}let t=document.createElement(`label`),i=document.createElement(`input`);i.type=`checkbox`,i.checked=r.visible,t.append(i,` Show mesh`),i.addEventListener(`change`,()=>{r&&(r.visible=i.checked,u())}),t.className=`mesh-visible`;let a=document.createElement(`div`);a.className=`topo-btns mesh-btns`,c.append(t,a),a.append(k({label:`Reset alignment`,onClick:()=>{r&&(r.translation=[0,0,0],r.rotation=[0,0,0],r.scale=1,d(),u())}}),k({label:`Save mesh`,onClick:()=>{A.setMesh(e,r).then(()=>{l.textContent=`Mesh saved`}).catch(e=>h(String(e),{error:!0}))}}),k({label:`Remove mesh`,variant:`danger`,onClick:()=>{A.setMesh(e,null).then(()=>{r=null,n(null),d()}).catch(e=>h(String(e),{error:!0}))}}))}return s.addEventListener(`change`,()=>{let e=s.files?.[0];if(e){if(e.size>20*1024*1024){h(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),s.value=``;return}e.arrayBuffer().then(t=>{r=w(new Uint8Array(t),e.name),d(),u()}).catch(e=>h(String(e),{error:!0})).finally(()=>{s.value=``})}}),d(),i}var be=!1;function W(){if(be||typeof document>`u`)return;be=!0;let e=document.createElement(`style`);e.textContent=xe,document.head.appendChild(e)}var xe=`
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
`;function G(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var K=Array.from({length:12},(e,t)=>z(t));function Se(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(s(n,r))return`A group can't go inside itself.`;if(d(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=d(e.groups,r,n);return q({...e,groups:i},t,n)}return o(e.groups).includes(n)?`There's already a group called '${n}'.`:q({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function q(e,t,n){let r=P(e,Math.max(1,t)).filter(e=>(e.path===void 0||s(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function J(e){W();let t=!1,n=l(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let a=document.createElement(`span`);a.textContent=`Name`;let c=document.createElement(`input`);c.type=`text`,c.autocomplete=`off`,c.spellcheck=!1,c.placeholder=`e.g. Tip 3`,c.value=e.initialName??``;let u=document.createElement(`div`);u.className=`gsheet-slug`;let d=document.createElement(`div`);d.className=`gsheet-err`,d.setAttribute(`role`,`alert`),i.append(a,c,u,d);let f=document.createElement(`label`);f.className=`gsheet-field`;let p=document.createElement(`span`);p.textContent=`Inside`;let m=document.createElement(`select`),h=document.createElement(`option`);h.value=``,h.textContent=`Top level`,m.append(h);for(let t of o(e.doc.groups)){if(e.moving!==void 0&&s(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,m.append(n)}m.value=e.initialParent??``,f.append(p,m),r.append(i,f);let g=e.initialColor??K[0],_=null;e.showColor!==!1&&(_=Ce(g,e=>g=e).el,r.append(_));let v=k({label:e.confirmLabel,variant:`primary`,block:!0}),y=document.createElement(`div`);y.className=`gsheet-btns`,y.append(v),e.onBack&&y.append(k({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(y),n.body.append(r);let b=()=>{let e=M(c.value);return m.value?e?`${m.value}.${e}`:`${m.value}.`:e},x=()=>{let t=b(),n=c.value.trim()!==``;u.textContent=n?`Saved as ${t}`:``;let r=n?Se(e.doc,e.ledCount,t,e.moving):null;d.textContent=r??``,c.setAttribute(`aria-invalid`,String(r!==null)),v.disabled=!n||r!==null};return c.addEventListener(`input`,x),m.addEventListener(`change`,x),c.addEventListener(`keydown`,e=>{e.key===`Enter`&&!v.disabled&&v.click()}),v.addEventListener(`click`,()=>{let r=b();Se(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,g))}),x(),B()||requestAnimationFrame(()=>c.focus()),{close:n.close}}function Ce(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of K){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,G(e)),n.dataset.c=String(e),n.style.background=G(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=H({value:l(a),title:`Group colour`,display:V,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function we(e,t,n){W();let r=l(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ce(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(k({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Te(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=Te(e,t,n)){W();let a=l(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(k({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),k({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,u),a.body.append(o)}function Ee(e,t,n){W();let r=l(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),u=s(`To LED`,Math.max(0,e-1)),d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(k({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(u.value))}})),i.append(a,o,d),r.body.append(i)}function De(e,t,n){W();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(i(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(B()){let n=l(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,e);let o=new AbortController,s=()=>{o.abort(),a.remove()};for(let e of t)a.append(r(e,s));document.body.append(a);let c=n.getBoundingClientRect(),u=a.offsetWidth,d=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(c.right-u,innerWidth-u-8))}px`,a.style.top=`${c.bottom+d+8>innerHeight?Math.max(8,c.top-d-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function Oe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function ke(e){W();let t=l(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let r=document.createElement(`p`);r.className=`gsheet-msg`,r.style.margin=`0`,r.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let i=c(e.before??[],e.next.groups),a=document.createElement(`ul`);a.className=`gsheet-diff`;let o=Oe(i),s=[`add`,`rem`,`chg`],u=[i.added.length,i.removed.length,i.changed.length],d=0;if(u.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=s[t],n.textContent=o[d++],a.append(n)}),e.before===null&&e.deviceHasGroups){a.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,a.append(e)}else if(o.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,a.append(e)}let f=document.createElement(`p`);f.className=`gsheet-note`,f.textContent=`A running effect that uses groups switches to the new ones between frames.`;let p=document.createElement(`pre`);p.className=`gsheet-report`,p.style.display=`none`;let m=k({label:`Send`,icon:`map-to-device`,block:!0}),h=k({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});m.addEventListener(`click`,()=>{m.disabled=!0,m.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{p.style.display=``,p.textContent=e.join(`
`)||`Sent.`,m.style.display=`none`,h.querySelector(`span`).textContent=`Done`}).catch(e=>{p.style.display=``,p.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,m.disabled=!1,m.querySelector(`span`).textContent=`Try again`})});let g=document.createElement(`div`);g.className=`gsheet-btns`,g.append(m,h),n.append(r,a,f,p,g),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ae(t){W();let n=t.map.leds.map(e=>e.id),r=new Set(t.initial??[]),a=new Set(t.locked??[]),o=`lasso`,s=!1,c=!0,l=t.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(i(`close`));let p=document.createElement(`span`);p.textContent=`Cancel`,f.append(p);let g=document.createElement(`div`);g.className=`gsel-title`;let _=document.createElement(`b`);_.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let v=document.createElement(`span`);v.className=`gsel-count`,v.setAttribute(`aria-live`,`polite`),g.append(_,v),d.append(f,g);let y=document.createElement(`div`);y.className=`gsel-bar`,y.setAttribute(`role`,`toolbar`),y.setAttribute(`aria-label`,`Select LEDs`);let x=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(i(t));let a=document.createElement(`span`);return a.textContent=e,r.append(a),r.addEventListener(`click`,n),r},S=document.createElement(`div`);S.className=`gsel-row gsel-tools`;let ee=new Map;for(let e of X){let t=x(e.label,e.icon,()=>I(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),ee.set(e.id,t),S.append(t)}let w=document.createElement(`div`);w.className=`gsel-row gsel-actions`;let T=document.createElement(`div`);T.className=`gsel-seg`,T.setAttribute(`role`,`radiogroup`),T.setAttribute(`aria-label`,`Add or remove`),T.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,R()}),n},D=E(`Add`,!1),te=E(`Remove`,!0);T.append(D,te);let k=x(`Invert`,`invert`,()=>{r=O(r,n),R()});k.title=`Invert (I)`;let A=x(`Clear`,`eraser`,()=>{r=new Set,R()}),j=document.createElement(`button`);j.type=`button`,j.className=`k-btn gsel-next`,j.textContent=t.nextLabel,j.title=`${t.nextLabel} (Enter)`,j.addEventListener(`click`,()=>{if(j.disabled)return;let e=[...r].sort((e,t)=>e-t);V(),t.onNext(e)}),w.append(T,k,A,j);let M=document.createElement(`div`);M.className=`gsel-opts`;let N=document.createElement(`button`);N.type=`button`,N.className=`gsel-near`,N.setAttribute(`role`,`switch`);let P=document.createElement(`span`);P.textContent=`Nearest side only`,N.append(i(`eye`),P),N.title=`Lasso and box take only the LEDs facing you`,N.addEventListener(`click`,()=>{c=!c,R()});let F=document.createElement(`span`);F.className=`gsel-hint`,F.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,M.append(N,F),y.append(S,w,M),u.append(d,y);function I(e){if(e===`segment`&&l.length===0){h(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(e===`range`){Ee(t.map.ledCount,s,(e,n)=>{r=m(r,b(e,n,t.map.ledCount),s?`remove`:`add`),R()});return}o=e,R()}let L=(e,t)=>{if(o===`segment`){let t=e[0];if(t===void 0)return;r=m(r,C(l,t),s?`remove`:`add`)}else r=t===`toggle`?m(r,e,`toggle`):m(r,e,s||t===`remove`?`remove`:`add`);R()};function R(){for(let[e,t]of ee){let n=e===o;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),te.setAttribute(`aria-checked`,String(s)),N.setAttribute(`aria-pressed`,String(c)),N.setAttribute(`aria-checked`,String(c));let n=o===`lasso`||o===`box`?o:`tap`;t.view.setSelectionTool(n,L),t.view.selectionNearestSide=c,t.view.setSelectedLeds(r),t.view.setLockedLeds(a.size?a:null);let i=r.size,l=e(r);v.textContent=`${i} LED${i===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(a.size?` · ${a.size} from subgroups`:``),j.disabled=(t.requireSome??!0)&&i===0}let z=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),H();else if(n===`enter`)e.preventDefault(),j.click();else if(n===`i`)k.click();else{let e=X.find(e=>e.key===n);e&&I(e.id)}},B=!0;function V(){B&&(B=!1,document.removeEventListener(`keydown`,z),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),u.remove())}function H(){V(),t.onCancel()}return f.addEventListener(`click`,H),t.screenEl.classList.add(`detail--selecting`),t.stage.append(u),document.addEventListener(`keydown`,z),R(),{close:V,ids:()=>[...r].sort((e,t)=>e-t),el:u}}function je(e,t,n=o(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return z(i<0?0:i)}function Me(e,t,n,r){let i=o(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=G(je(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=L(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=G(je(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(j(e).groups);function Ne(n){W();let r=()=>n.map().ledCount,i=n.initial?{mapId:n.map().mapId,groups:n.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:n.map().mapId,groups:[]},s=i,c=Z(i),l=R(i,r()),u=null,f=!1,p=null,m=null,g=document.createElement(`div`);g.className=`grp-panel`;let b=document.createElement(`div`);b.className=`grp-head`;let x=document.createElement(`div`),S=document.createElement(`div`);S.className=`grp-head-title`,S.textContent=`Groups`;let C=document.createElement(`div`);C.className=`grp-head-meta`,x.append(S,C);let ee=t(`more`,{title:`More`,onClick:()=>De(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=ne();if(i.groups.length===0)return;let t=o(i.groups).length;Y(``,0,e,()=>B({...i,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],ee)});b.append(x,ee);let w=document.createElement(`div`);w.className=`grp-banner`,w.style.display=`none`;let E=document.createElement(`ul`);E.className=`grp-tree`,E.setAttribute(`aria-label`,`LED groups`);let D=document.createElement(`div`);D.className=`grp-empty`;let O=document.createElement(`div`);O.className=`grp-footer`;let te=k({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>oe()}),M=k({label:`Save`,icon:`save`,onClick:()=>void he()});O.append(te,M);let P=k({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});P.classList.add(`grp-send`),P.style.display=`none`;let L=document.createElement(`p`);L.className=`gsheet-note`,L.style.display=`none`,g.append(b,w,E,D,O,P,L);function B(e,t=!0){i=e,l=R(i,r()),(!t||u!==null&&!l.byPath.has(u))&&(u=null),H()}function V(){let e=n.view();if(e){if(!f){e.setGroupColors(null);return}e.setGroupColors(Me(i,l,n.map(),u))}}function H(){let e=o(i.groups);C.textContent=i.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${ne()} of ${r()} LEDs grouped`,E.innerHTML=``;for(let t of e)E.append(re(t,e));if(E.style.display=e.length?``:`none`,D.style.display=e.length?`none`:``,!e.length){D.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,D.append(e)}M.disabled=Z(i)===c,V(),n.onLayout()}function ne(){let e=new Set;for(let t of l.byPath.values())for(let n of t.members)e.add(n);return e.size}function re(n,r){let o=document.createElement(`li`);o.className=`grp-row`+(u===n?` grp-row--focus`:``),o.style.setProperty(`--grp-depth`,String(a(n))),o.dataset.path=n;let s=i.groups.find(e=>e.path===n),c=l.byPath.get(n),d=c?c.members.length:0,f=s?I(s.ranges):[],p=c?c.children.length:0,m=document.createElement(`button`);m.type=`button`,m.className=`grp-swatch`,m.title=`Colour of ${n}`,m.setAttribute(`aria-label`,`Colour of ${n}`);let h=document.createElement(`span`);h.className=`grp-swatch-dot`,h.style.background=G(je(i,n,r)),m.append(h),m.addEventListener(`click`,()=>ue(n));let g=document.createElement(`button`);g.type=`button`,g.className=`grp-main`,g.setAttribute(`aria-pressed`,String(u===n));let _=document.createElement(`span`);_.className=`grp-name`+(s?``:` grp-name--implicit`),_.textContent=y(n);let v=document.createElement(`span`);v.className=`grp-count`;let b=e(f);v.textContent=`${d} LED${d===1?``:`s`}`+(p?` · ${p} subgroup${p===1?``:`s`}`:``)+(b>1?` · ${b} runs`:``),g.append(_,v),g.addEventListener(`click`,()=>{u=u===n?null:n,H()});let x=t(`more`,{title:`Options for ${n}`,className:`grp-more`});return x.addEventListener(`click`,()=>De(n,ie(n),x)),o.append(m,g,x),o}function ie(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>ce(e)},{label:`Rename`,icon:`tag`,onClick:()=>le(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>oe(e)},{label:`Move under…`,icon:`folder`,onClick:()=>le(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>ue(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>fe(e)}]}function ae(e,t){let n=i.groups.findIndex(t=>t.path===e);if(n>=0)return i.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;i.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let a=i.groups.slice();return a.splice(r+1,0,{path:e,ranges:[],...t}),a}function oe(e=``){pe({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>se(t,e)})}function se(e,t){let n=o(i.groups);J({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:i,ledCount:r(),initialParent:t,initialColor:z(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>pe({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>se(e,t)}),onConfirm:(t,n)=>{let r=N({...i,groups:[...i.groups,{path:t,ranges:F(e),color:n}]});u=t,B(r),h(`Group '${t}' created: ${e.length} LEDs`)}})}function ce(e){let t=i.groups.find(t=>t.path===e),n=t?I(t.ranges):[],r=new Set(n),a=l.byPath.get(e)?.members??new Uint32Array;pe({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(a).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{B({...i,groups:ae(e,{ranges:F(t)})}),u=e,H()}})}function le(e,t){J({title:t,doc:i,ledCount:r(),initialName:y(e),initialParent:v(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=d(i.groups,e,t);n!==null&&(u!==null&&(u===e||u.startsWith(e+`.`))&&(u=t+u.slice(e.length)),B({...i,groups:n}))}})}function ue(e){we(`Colour of ${e}`,je(i,e),t=>B({...i,groups:ae(e,{color:t})}))}function fe(e){let t=o(i.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;Y(e,t,l.byPath.get(e)?.members.length??0,()=>{B({...i,groups:_(i.groups,e)},!1),h(`Deleted '${e}'`)})}function pe(e){let t=n.view();if(!t)return;p?.close();let r=u;u=null,V(),p=Ae({screenEl:n.screenEl,stage:n.stage,view:t,map:n.map(),topology:n.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{p=null,e.onNext(t)},onCancel:()=>{p=null,u=r,H()}})}async function he(){let e=j({...i,mapId:n.map().mapId});await A.setGroups(n.mapId,e.groups.length?e:null),s=e,c=Z(i),H(),h(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let U=de();function ge(){let e=T.client;if(!e?.isConnected){h(`No device connected`,{error:!0});return}let t=j({...i,mapId:n.map().mapId});if(m&&m.mapId!==t.mapId){h(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}ke({deviceName:e.welcome?.deviceName||`the device`,before:m?.groups?.groups??(m&&m.groupsHash===0?[]:null),deviceHasGroups:(m?.groupsHash??0)!==0,next:t,send:async()=>{Z(i)!==c&&await he();let n=await U.send(e,t,r());return m=await U.read(e).catch(()=>m),ve(),n}})}function _e(){let e=T.client;if(P.style.display=`none`,L.style.display=`none`,!e?.isConnected){m=null,ve();return}if(!U.supported(e)){L.style.display=``,L.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,n.onLayout();return}P.style.display=``,U.read(e).then(e=>{m=e,ve()}).catch(()=>{m=null,ve()}),n.onLayout()}function ve(){w.innerHTML=``;let e=j({...s,mapId:n.map().mapId}),t=e.groups.length?me(e):0,r=m!==null&&m.mapId===e.mapId&&m.groupsHash!==t;if(w.style.display=r?``:`none`,r&&m){let t=m,r=t.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,r===void 0?t.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${r} group${r===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(k({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=T.client;e?.isConnected&&U.pull(e).then(async e=>{m=e,B({mapId:n.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await he(),ve()}).catch(e=>h(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),k({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),w.append(i,o)}n.onLayout()}return H(),{el:g,activate:()=>{f=!0,V(),_e()},deactivate:()=>{f=!1,u=null,p?.close(),p=null,H()},newGroup:()=>oe(),dirty:()=>Z(i)!==c,dispose:()=>{p?.close(),p=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=R(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=T.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:t,map:r,topology:i}=e,a=l(`Export map`,{desktop:`details`}),o=Fe(r),s=null,c=`y`,u=()=>{let e=ze(r,{channels:s}).filter(e=>!e.mapped).length,t=s?`${s.length} channel${s.length===1?``:`s`} (${s.join(` + `)})`:`1 channel`;a.subtitle.textContent=`${o} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=n({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>g(`y`)}),m=n({label:`Z up (Blender)`,onClick:()=>g(`z`)}),g=e=>{c=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let _=(e,n,r)=>{try{U(r(),We(t,e),n)}catch(e){h(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},v=document.createElement(`div`);v.className=`mapexport-actions`,v.append(k({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>_(`csv`,`text/csv`,()=>Ve(r,{topology:i,channels:s,up:c,groups:e.groups??null}))}),k({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>_(`lxf`,`application/json`,()=>Ue(r,{name:t,topology:i,channels:s}))})),a.body.append(d,v),qe(o).then(e=>{e&&(s=e,u())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,t,n={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=n.preview?`Device map`:n.topologyOpen?`Topology`:n.groupsOpen?`Groups`:`Map`;let o=document.createElement(`div`);o.className=`screen screen--detail`;let s=document.createElement(`canvas`);s.className=`detail-canvas`,s.width=640,s.height=420;let c=document.createElement(`div`);c.className=`detail-meta metric`;let l=document.createElement(`div`);l.className=`detail-viewtoggles`;let d=document.createElement(`div`);d.className=`detail-stage`,d.append(s,l,c);let m=document.createElement(`div`);m.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Re,{passive:!0});let v=document.createElement(`div`);v.className=`detail-tools`,v.setAttribute(`role`,`group`),v.setAttribute(`aria-label`,n.preview?`Map actions`:`Map editor tools`);let y=f();n.preview||v.append(y.el),_.append(v);let b=document.createElement(`div`);b.className=`detail-toolrow detail-actionrow`,b.addEventListener(`scroll`,Re,{passive:!0});let C=n.preview?v:document.createElement(`div`);n.preview||(C.className=`detail-tools detail-actions`,C.setAttribute(`role`,`group`),C.setAttribute(`aria-label`,`Map actions`),b.append(C));let w={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},O=null,j=null,M=document.createElement(`div`);M.className=`detail-panelregion`,M.append(w.xform.el,w.topo.el,w.groups.el,w.mesh.el),n.preview||m.append(M),m.append(_),n.preview||m.append(b);let N=document.createElement(`div`);N.className=`detail-controls`,N.append(m),o.append(d,N);let P=!1,F=!1,I=null,L,R=null,z=null,B=null,V=!1,H=.5,me={...Ye},U=null,_e=null,be=``,W=null,xe=null,G=null,K=!1,Se={coincident:!1,edges:!1,chords:!1},q=null,J=0,Ce=()=>{let e=q?.stages??[];I?.setStage(J>0?e[J-1]??null:null)},we=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Te=(e,t,n,r)=>{let a=document.createElement(`button`);return a.type=`button`,a.className=`viewtoggle`+(n?` viewtoggle--on`:``),a.title=t,a.setAttribute(`aria-label`,t),a.setAttribute(`aria-pressed`,String(n)),a.appendChild(i(e)),a.addEventListener(`click`,()=>{n=!n,a.classList.toggle(`viewtoggle--on`,n),a.setAttribute(`aria-pressed`,String(n)),r(n)}),a},Y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(i(e));let a=document.createElement(`span`);return a.textContent=t,r.appendChild(a),r.addEventListener(`click`,n),r},Ee=(e,t,n)=>{let r=w[e],i=Y(t,n,t=>{let n=O===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},De=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),h(t)},{capture:!0}),e),Oe=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(i(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},ke=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},X=()=>{if(!_e)return;let e=ke(z);_e.disabled=e===`none`||e===be},Ae=()=>{W&&(W.disabled=!P)};async function je(){if(n.preview)return Me();let r=await A.get(t);if(F)return;if(!r){N.hidden=!0,o.replaceChildren(p(`Map not found.`));return}R=r,a.textContent=R.name||`Map`,a.title=a.textContent,T.setSelectedMap(t);let i=R.map;I=new g(s,i),I.hintRightInset=()=>l.offsetWidth?l.offsetWidth+8:0,I.setTrajectory(i.trajectory??null),I.setMesh(R.mesh??null),I.start(),c.textContent=`${i.ledCount} LEDs · rms ${(R.rmsReprojPx||0).toFixed(1)} px · ${new Date(R.updatedAt).toLocaleDateString()}`,l.append(Te(`grid`,`Grid`,I.showGrid,e=>Pe(`showGrid`,e)),Te(`triad`,`World triad`,I.showTriad,e=>Pe(`showTriad`,e)),Te(`camera-path`,`Camera path`,!1,e=>{I&&(I.showTrajectory=e)})),w.mesh.content.append(ye(t,R.mesh??null,e=>I?.setMesh(e))),U=Ne({mapId:t,map:()=>R.map,topology:()=>z??R?.topology??null,view:()=>I,screenEl:o,stage:d,initial:R.groups??null,onLayout:()=>Ie()}),w.groups.content.append(U.el),v.append(Ee(`xform`,`move`,`Transform`),Ee(`topo`,`tree`,`Topology`),Ee(`groups`,`groups`,`Groups`),Ee(`mesh`,`cube`,`Digital twin`)),C.append(Y(`download`,`Export`,()=>{R&&Fe(R,z??R.topology??null)}),Y(`map-to-device`,`Push`,()=>void ct()));let f=R.map.leds.length===0;C.append(De(Y(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(t)}`)),f?`This map has no solved LEDs to register a new scan to.`:null)),oe()&&C.append(De(Y(`alert`,`Bundle`,()=>void st()),R.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Z(C,R.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(u(t))),R.topology&&R.topology.segments.length>0&&(z=D(R.topology),I.setTopology(z)),be=ke(R.topology??null),it(),n.topologyOpen?ze(`topo`):n.groupsOpen&&ze(`groups`)}function Me(){if(R=ie(),R===null){N.hidden=!0,o.replaceChildren(p(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=R.map;I=new g(s,t),I.hintRightInset=()=>l.offsetWidth?l.offsetWidth+8:0,I.setTrajectory(t.trajectory??null),I.start();let n=ne.lastPulled()?.info;c.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),l.append(Te(`grid`,`Grid`,I.showGrid,e=>Pe(`showGrid`,e)),Te(`triad`,`World triad`,I.showTriad,e=>Pe(`showTriad`,e))),R.topology&&R.topology.segments.length>0&&(z=D(R.topology),I.setTopology(z));let r=document.createElement(`p`);r.className=`detail-preview-note`,r.textContent=`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let i=k({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{i.disabled=!0;let t=T.client;if(!t?.isConnected){h(`No device connected`,{error:!0}),i.disabled=!1;return}ne.save(t).then(t=>{h(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{i.disabled=!1,h(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});v.append(Y(`download`,`Export`,()=>{R&&Fe(R,z??null)})),Z(v,`Calibrate`,()=>void re(t=>e.navigate(t))),N.prepend(p(r,i))}function Z(e,t,n){if(F)return;let r=Y(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=T.client,n=t?.isConnected&&te(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=E(n);u===void 0&&r.remove(),l(u),ee(n).then(e=>{c===o&&l(e)})}let c=T.subscribe(s);L=()=>{o++,c()},s()}function Pe(e,t){I&&(I[e]=t)}let Fe=async(e,n)=>{let r=(await A.get(t).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:n,groups:r})};function Ie(){let e=O?w[O].content.offsetHeight:0;M.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){y.position(O?w[O].tool:null)}function Re(){for(let[e,t]of[[_,v],[b,C]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=O?w[O]:null,n=e?w[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(w)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&j?.unobserve(t.content),n&&j?.observe(n.content),o.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?U?.activate():U?.deactivate(),Ie(),Le(),e===`topo`&&z===null&&at()}let Be=!1;function Q(){P=!0,X(),Ae()}function Ve(e){if(R===null)return;let t=pe(R.map,z??void 0,e);R.map=t.map,t.topology&&(z=t.topology),I?.update(R.map),z&&I?.setTopology(z),Q()}function He(e){if(R===null)return;let t=Ue(),n=R.map,r=z??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=pe(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(R.map=n,r&&(z=r),I?.update(R.map),z&&I?.setTopology(z),Q())}function Ue(){let e=R?le(R.map):null;return e?e.centroid:[0,0,0]}function We(){if(R===null)return;let e=fe(R.map,z??void 0);R.map=e.map,e.topology&&(z=e.topology),I?.update(R.map),z&&I?.setTopology(z),Q(),h(`Centered on origin`)}function Ge(){if(R===null)return;let e=ue(R.map,z??void 0);R.map=e.map,e.topology&&(z=e.topology),I?.update(R.map),z&&I?.setTopology(z),Q(),h(`Scaled to unit box`)}async function Ke(){let e=await A.get(t);e&&(R=e,z=e.topology&&e.topology.segments.length>0?e.topology:null,I?.update(R.map),I?.setTopology(z),P=!1,X(),Ae(),h(`Reverted edits`))}async function qe(){R===null||!P||(await A.setMap(t,R.map,z??void 0),P=!1,Ae(),be=ke(z),X(),h(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=k({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));W=Y(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Y(`center`,`Center`,We),Y(`autoscale`,`Autoscale`,Ge),Y(`reset`,`Reset`,()=>void Ke()),W),w.xform.content.append(t,n,r,i),Ae()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!K){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(q===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=q;$.textContent=ve(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ge(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=w.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=r({label:`Cleanup`,min:0,max:1,step:.02,value:H,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{H=e,at()}});e.append(n.el),xe=n.el,G=n.input;let i=Oe(`Fine-tune`,V),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=V?``:`none`;let o=()=>{xe?.classList.toggle(`k-slider--disabled`,V),G&&(G.disabled=V)};o(),i.addEventListener(`click`,()=>{V=!V,a.style.display=V?``:`none`,i.classList.toggle(`topo-disclosure--open`,V),i.setAttribute(`aria-expanded`,String(V)),o()});let s=(e,t,n,i,o)=>{a.append(r({label:t,min:n,max:i,step:o,value:me[e],format:e=>o>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{me[e]=t,at(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(i,a,et);let c=Oe(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>we(e,!1,e=>{Se[t]=e,I?.setDebugOverlay(q,Se)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:q?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=r({label:`Stage`,min:0,max:p.length,step:1,value:J,format:m,onInput:e=>{J=e,Ce()}});h.el.classList.add(`topo-debug-stage`);let g=()=>{d.classList.toggle(`topo-debug-layers--off`,!K),h.el.classList.toggle(`topo-debug-layers--off`,!K)};g();let _=we(`Diagnostics`,K,e=>{K=e,g(),e?at():(q=null,J=0,h.input.value=`0`,h.setValueText(m(0)),I?.setStage(null),I?.setDebugOverlay(null,Se),rt())});u.append(_,d,h.el,$,tt,nt),e.append(c,u),rt(),_e=k({label:`Save`,icon:`save`,onClick:()=>void ot()});let v=document.createElement(`div`);v.className=`topo-btns`,v.append(_e),e.append(v),X()}async function at(e=!1){if(R===null||I===null)return;let t=R.map,n=e||V?{...me}:Xe(H,me);K&&(n.debug=!0),B?.abort();let r=new AbortController;B=r;let i=window.setTimeout(()=>{B===r&&(et.style.display=``)},300);try{let e=await x(t,n,{signal:r.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,z=D(e),I.setTopology(z),q=K?e.debug??null:null,I.setDebugOverlay(q,Se),Ce(),rt(),X();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||h(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{B===r&&(B=null,clearTimeout(i),et.style.display=`none`)}}async function ot(){if(z===null||z.segments.length===0){h(`No topology to save`,{error:!0});return}await A.setTopology(t,z),R&&(R.topology=z),be=ke(z),X(),h(`Topology saved`)}async function st(){if(!R)return;let e=await A.getObservations(t);if(!e){h(`This map kept no capture data`,{error:!0});return}let n=se({name:R.name,map:R.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:S.version??null,gitCommit:S.gitCommit,gitDirty:S.gitDirty},solver:{version:null,wasmSha256:null},device:ae()}),r=await ce.save(n);h(r?`Capture bundle saved (${r.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,r?{}:{error:!0})}async function ct(){let e=T.client;if(e===null||!e.isConnected){h(`No device connected`,{error:!0}),he();return}if(R!==null)try{await e.submitMap(R.map),z&&z.segments.length>0&&await e.submitTopology(z);let n=(await A.get(t))?.groups??null,r=de();n&&n.groups.length>0&&r.supported(e)?(await r.send(e,{...n,mapId:R.map.mapId},R.map.ledCount),h(`Sent to device with ${n.groups.length} LED group${n.groups.length===1?``:`s`}`)):h(`Sent to device`)}catch(e){h(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:o,title:a,details:N,onMount:()=>{j=new ResizeObserver(()=>{Re(),O&&(Ie(),Le())}),j.observe(_),j.observe(v),n.preview||(j.observe(b),j.observe(C)),je()},onUnmount:()=>{F=!0,j?.disconnect(),L?.(),B?.abort(),U?.dispose(),I?.stop(),I=null}}}export{Qe as MapDetailScreen};