import{$t as e,As as t,Da as n,Fa as r,Gt as i,Ht as a,Ja as o,Jt as s,Kt as c,Na as l,Oa as u,Qt as d,Ra as f,Ut as p,Va as m,Vt as h,Wa as g,Wt as _,Xt as v,Yt as y,Zt as b,ar as x,at as S,en as C,fn as w,ir as ee,ka as T,mn as E,ot as D,qt as O,rr as te,tr as ne,zt as k}from"./app-startup-uqhn5k0k.js";import{a as A,c as j,i as M,l as N,n as P,o as F,r as I,s as L,t as R}from"./ledGroups-DAPETH7V.js";import{n as z,s as B,t as V}from"./hsvPicker-DRkoVBbS.js";import{o as re,r as ie,s as ae}from"./deviceMapCard-zN2lyJn4.js";import{m as oe,o as se,p as ce,r as le}from"./captureBundleStore-QC0ydH4-.js";import{a as ue,i as de,n as fe,o as pe,s as me}from"./groupDevice-2h4HRd9I.js";import{f as he}from"./deviceGroups-CntyAr2P.js";import{r as ge}from"./deviceSheet-B-UX1cyt.js";import{t as H}from"./saveFile-CHdo0iew.js";function _e(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function ve(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ye(e){let t=e.coincident.length,n=ve(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${_e(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function be(e,t,r){let i=t?structuredClone(t):null,a=document.createElement(`div`);a.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),a.append(o,s,c,l,u);let d=()=>{r(i),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!i){u.textContent=`No mesh attached`;return}u.textContent=`${i.name} · ${i.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?i.scale:i[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!i||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?i.scale=t:i[e][n]=t,d())}),t.append(r),l.append(t)}}let t=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=i.visible,t.append(a,` Show mesh`),a.addEventListener(`change`,()=>{i&&(i.visible=a.checked,d())}),t.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,l.append(t,o),o.append(n({label:`Reset alignment`,onClick:()=>{i&&(i.translation=[0,0,0],i.rotation=[0,0,0],i.scale=1,f(),d())}}),n({label:`Save mesh`,onClick:()=>{k.setMesh(e,i).then(()=>{u.textContent=`Mesh saved`}).catch(e=>g(String(e),{error:!0}))}}),n({label:`Remove mesh`,variant:`danger`,onClick:()=>{k.setMesh(e,null).then(()=>{i=null,r(null),f()}).catch(e=>g(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){g(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{i=w(new Uint8Array(t),e.name),f(),d()}).catch(e=>g(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),a}var xe=!1;function U(){if(xe||typeof document>`u`)return;xe=!0;let e=document.createElement(`style`);e.textContent=Se,document.head.appendChild(e)}var Se=`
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
`;function W(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var G=Array.from({length:12},(e,t)=>R(t));function Ce(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(s(n,r))return`A group can't go inside itself.`;if(d(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=d(e.groups,r,n);return K({...e,groups:i},t,n)}return a(e.groups).includes(n)?`There's already a group called '${n}'.`:K({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function K(e,t,n){let r=N(e,Math.max(1,t)).filter(e=>(e.path===void 0||s(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function q(e){U();let t=!1,i=r(e.title,{onClose:()=>{t||e.onClose?.()}}),o=document.createElement(`div`);if(o.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,o.append(t)}let c=document.createElement(`label`);c.className=`gsheet-field`;let l=document.createElement(`span`);l.textContent=`Name`;let u=document.createElement(`input`);u.type=`text`,u.autocomplete=`off`,u.spellcheck=!1,u.placeholder=`e.g. Tip 3`,u.value=e.initialName??``;let d=document.createElement(`div`);d.className=`gsheet-slug`;let f=document.createElement(`div`);f.className=`gsheet-err`,f.setAttribute(`role`,`alert`),c.append(l,u,d,f);let p=document.createElement(`label`);p.className=`gsheet-field`;let m=document.createElement(`span`);m.textContent=`Inside`;let h=document.createElement(`select`),g=document.createElement(`option`);g.value=``,g.textContent=`Top level`,h.append(g);for(let t of a(e.doc.groups)){if(e.moving!==void 0&&s(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,h.append(n)}h.value=e.initialParent??``,p.append(m,h),o.append(c,p);let _=e.initialColor??G[0],v=null;e.showColor!==!1&&(v=we(_,e=>_=e).el,o.append(v));let y=n({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(n({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,i.close(),e.onBack?.()}})),o.append(b),i.body.append(o);let x=()=>{let e=j(u.value);return h.value?e?`${h.value}.${e}`:`${h.value}.`:e},S=()=>{let t=x(),n=u.value.trim()!==``;d.textContent=n?`Saved as ${t}`:``;let r=n?Ce(e.doc,e.ledCount,t,e.moving):null;f.textContent=r??``,u.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return u.addEventListener(`input`,S),h.addEventListener(`change`,S),u.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let n=x();Ce(e.doc,e.ledCount,n,e.moving)===null&&(t=!0,i.close(),e.onConfirm(n,_))}),S(),z()||requestAnimationFrame(()=>u.focus()),{close:i.close}}function we(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of G){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,W(e)),n.dataset.c=String(e),n.style.background=W(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=V({value:l(a),title:`Group colour`,display:B,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function Te(e,t,i){U();let a=r(e),o=document.createElement(`div`);o.className=`gsheet`;let s=t;o.append(we(t,e=>s=e).el);let c=document.createElement(`div`);c.className=`gsheet-btns`,c.append(n({label:`Use this colour`,block:!0,onClick:()=>{a.close(),i(s)}})),o.append(c),a.body.append(o)}function Ee(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function J(e,t,i,a,o=Ee(e,t,i)){U();let s=r(`Delete group`),c=document.createElement(`div`);c.className=`gsheet gsheet--delete`;let l=document.createElement(`p`);l.className=`gsheet-msg`,l.style.margin=`0`,l.textContent=o;let u=document.createElement(`p`);u.className=`gsheet-note`,u.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let d=document.createElement(`div`);d.className=`gsheet-btns`,d.append(n({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{s.close(),a()}}),n({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>s.close()})),c.append(l,u,d),s.body.append(c)}function De(e,t,i){U();let a=r(t?`Remove a range`:`Add a range`),o=document.createElement(`div`);o.className=`gsheet`;let s=document.createElement(`p`);s.className=`gsheet-note`,s.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let c=document.createElement(`div`);c.className=`gsheet-range`;let l=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),c.append(r),a},u=l(`From LED`,0),d=l(`To LED`,Math.max(0,e-1)),f=document.createElement(`div`);f.className=`gsheet-btns`,f.append(n({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{a.close(),i(Number(u.value),Number(d.value))}})),o.append(s,c,f),a.body.append(o)}function Oe(e,t,n){U();let i=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(o(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(z()){let n=r(e),a=document.createElement(`div`);a.className=`gsheet gmenu-list`,a.style.gap=`var(--sp-2)`;for(let e of t){let t=i(e,n.close);t.style.minHeight=`48px`,a.append(t)}n.body.append(a);return}let a=document.createElement(`div`);a.className=`gmenu-pop`,a.setAttribute(`role`,`menu`),a.setAttribute(`aria-label`,e);let s=new AbortController,c=()=>{s.abort(),a.remove()};for(let e of t)a.append(i(e,c));document.body.append(a);let l=n.getBoundingClientRect(),u=a.offsetWidth,d=a.offsetHeight;a.style.left=`${Math.max(8,Math.min(l.right-u,innerWidth-u-8))}px`,a.style.top=`${l.bottom+d+8>innerHeight?Math.max(8,l.top-d-4):l.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{a.contains(e.target)||c()},{signal:s.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&c(),{signal:s.signal})},0)}function ke(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function Ae(e){U();let t=r(`Send groups to device`),i=document.createElement(`div`);i.className=`gsheet gsheet--send`;let a=document.createElement(`p`);a.className=`gsheet-msg`,a.style.margin=`0`,a.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let o=c(e.before??[],e.next.groups),s=document.createElement(`ul`);s.className=`gsheet-diff`;let l=ke(o),u=[`add`,`rem`,`chg`],d=[o.added.length,o.removed.length,o.changed.length],f=0;if(d.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=u[t],n.textContent=l[f++],s.append(n)}),e.before===null&&e.deviceHasGroups){s.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,s.append(e)}else if(l.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,s.append(e)}let p=document.createElement(`p`);p.className=`gsheet-note`,p.textContent=`A running effect that uses groups switches to the new ones between frames.`;let m=document.createElement(`pre`);m.className=`gsheet-report`,m.style.display=`none`;let h=n({label:`Send`,icon:`map-to-device`,block:!0}),g=n({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});h.addEventListener(`click`,()=>{h.disabled=!0,h.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{m.style.display=``,m.textContent=e.join(`
`)||`Sent.`,h.style.display=`none`,g.querySelector(`span`).textContent=`Done`}).catch(e=>{m.style.display=``,m.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,h.disabled=!1,h.querySelector(`span`).textContent=`Try again`})});let _=document.createElement(`div`);_.className=`gsheet-btns`,_.append(h,g),i.append(a,s,p,m,_),t.body.append(i)}var Y=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function je(t){U();let n=t.map.leds.map(e=>e.id),r=new Set(t.initial??[]),i=new Set(t.locked??[]),a=`lasso`,s=!1,c=!0,l=t.topology?.associations??[],u=document.createElement(`div`);u.className=`gsel`;let d=document.createElement(`div`);d.className=`gsel-top`;let f=document.createElement(`button`);f.type=`button`,f.className=`k-btn k-btn--quiet gsel-cancel`,f.append(o(`close`));let m=document.createElement(`span`);m.textContent=`Cancel`,f.append(m);let h=document.createElement(`div`);h.className=`gsel-title`;let _=document.createElement(`b`);_.textContent=t.subtitle?`${t.title}: ${t.subtitle}`:t.title;let v=document.createElement(`span`);v.className=`gsel-count`,v.setAttribute(`aria-live`,`polite`),h.append(_,v),d.append(f,h);let y=document.createElement(`div`);y.className=`gsel-bar`,y.setAttribute(`role`,`toolbar`),y.setAttribute(`aria-label`,`Select LEDs`);let x=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(o(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},S=document.createElement(`div`);S.className=`gsel-row gsel-tools`;let w=new Map;for(let e of Y){let t=x(e.label,e.icon,()=>F(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&l.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),w.set(e.id,t),S.append(t)}let ee=document.createElement(`div`);ee.className=`gsel-row gsel-actions`;let T=document.createElement(`div`);T.className=`gsel-seg`,T.setAttribute(`role`,`radiogroup`),T.setAttribute(`aria-label`,`Add or remove`),T.setAttribute(`data-layout-joined`,``);let E=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{s=t,L()}),n},D=E(`Add`,!1),te=E(`Remove`,!0);T.append(D,te);let ne=x(`Invert`,`invert`,()=>{r=O(r,n),L()});ne.title=`Invert (I)`;let k=x(`Clear`,`eraser`,()=>{r=new Set,L()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=t.nextLabel,A.title=`${t.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let e=[...r].sort((e,t)=>e-t);B(),t.onNext(e)}),ee.append(T,ne,k,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(o(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{c=!c,L()});let P=document.createElement(`span`);P.className=`gsel-hint`,P.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,P),y.append(S,ee,j),u.append(d,y);function F(e){if(e===`segment`&&l.length===0){g(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(e===`range`){De(t.map.ledCount,s,(e,n)=>{r=p(r,b(e,n,t.map.ledCount),s?`remove`:`add`),L()});return}a=e,L()}let I=(e,t)=>{if(a===`segment`){let t=e[0];if(t===void 0)return;r=p(r,C(l,t),s?`remove`:`add`)}else r=t===`toggle`?p(r,e,`toggle`):p(r,e,s||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of w){let n=e===a;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}D.setAttribute(`aria-checked`,String(!s)),te.setAttribute(`aria-checked`,String(s)),M.setAttribute(`aria-pressed`,String(c)),M.setAttribute(`aria-checked`,String(c));let n=a===`lasso`||a===`box`?a:`tap`;t.view.setSelectionTool(n,I),t.view.selectionNearestSide=c,t.view.setSelectedLeds(r),t.view.setLockedLeds(i.size?i:null);let o=r.size,l=e(r);v.textContent=`${o} LED${o===1?``:`s`}`+(l>1?` · ${l} runs`:``)+(i.size?` · ${i.size} from subgroups`:``),A.disabled=(t.requireSome??!0)&&o===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),V();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)ne.click();else{let e=Y.find(e=>e.key===n);e&&F(e.id)}},z=!0;function B(){z&&(z=!1,document.removeEventListener(`keydown`,R),t.view.setSelectionTool(`off`,()=>{}),t.view.setSelectedLeds(null),t.view.setLockedLeds(null),t.screenEl.classList.remove(`detail--selecting`),u.remove())}function V(){B(),t.onCancel()}return f.addEventListener(`click`,V),t.screenEl.classList.add(`detail--selecting`),t.stage.append(u),document.addEventListener(`keydown`,R),L(),{close:B,ids:()=>[...r].sort((e,t)=>e-t),el:u}}function Me(e,t,n=a(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return R(i<0?0:i)}function Ne(e,t,n,r){let i=a(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=W(Me(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let o=new Map;return n.leds.map(n=>{let r=I(t,n.id);if(r===null)return null;let a=o.get(r);return a===void 0&&(a=W(Me(e,r,i)),o.set(r,a)),a})}var X=e=>JSON.stringify(A(e).groups);function Pe(t){U();let r=()=>t.map().ledCount,o=t.initial?{mapId:t.map().mapId,groups:t.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:t.map().mapId,groups:[]},s=o,c=X(o),u=L(o,r()),f=null,p=!1,m=null,h=null,b=document.createElement(`div`);b.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let S=document.createElement(`div`),C=document.createElement(`div`);C.className=`grp-head-title`,C.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,S.append(C,w);let ee=l(`more`,{title:`More`,onClick:()=>Oe(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=re();if(o.groups.length===0)return;let t=a(o.groups).length;J(``,0,e,()=>z({...o,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],ee)});x.append(S,ee);let T=document.createElement(`div`);T.className=`grp-banner`,T.style.display=`none`;let D=document.createElement(`ul`);D.className=`grp-tree`,D.setAttribute(`aria-label`,`LED groups`);let O=document.createElement(`div`);O.className=`grp-empty`;let te=document.createElement(`div`);te.className=`grp-footer`;let ne=n({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>se()}),j=n({label:`Save`,icon:`save`,onClick:()=>void ge()});te.append(ne,j);let N=n({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>_e()});N.classList.add(`grp-send`),N.style.display=`none`;let I=document.createElement(`p`);I.className=`gsheet-note`,I.style.display=`none`,b.append(x,T,D,O,te,N,I);function z(e,t=!0){o=e,u=L(o,r()),(!t||f!==null&&!u.byPath.has(f))&&(f=null),V()}function B(){let e=t.view();if(e){if(!p){e.setGroupColors(null);return}e.setGroupColors(Ne(o,u,t.map(),f))}}function V(){let e=a(o.groups);w.textContent=o.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${re()} of ${r()} LEDs grouped`,D.innerHTML=``;for(let t of e)D.append(ie(t,e));if(D.style.display=e.length?``:`none`,O.style.display=e.length?`none`:``,!e.length){O.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,O.append(e)}j.disabled=X(o)===c,B(),t.onLayout()}function re(){let e=new Set;for(let t of u.byPath.values())for(let n of t.members)e.add(n);return e.size}function ie(t,n){let r=document.createElement(`li`);r.className=`grp-row`+(f===t?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(i(t))),r.dataset.path=t;let a=o.groups.find(e=>e.path===t),s=u.byPath.get(t),c=s?s.members.length:0,d=a?F(a.ranges):[],p=s?s.children.length:0,m=document.createElement(`button`);m.type=`button`,m.className=`grp-swatch`,m.title=`Colour of ${t}`,m.setAttribute(`aria-label`,`Colour of ${t}`);let h=document.createElement(`span`);h.className=`grp-swatch-dot`,h.style.background=W(Me(o,t,n)),m.append(h),m.addEventListener(`click`,()=>de(t));let g=document.createElement(`button`);g.type=`button`,g.className=`grp-main`,g.setAttribute(`aria-pressed`,String(f===t));let _=document.createElement(`span`);_.className=`grp-name`+(a?``:` grp-name--implicit`),_.textContent=y(t);let v=document.createElement(`span`);v.className=`grp-count`;let b=e(d);v.textContent=`${c} LED${c===1?``:`s`}`+(p?` · ${p} subgroup${p===1?``:`s`}`:``)+(b>1?` · ${b} runs`:``),g.append(_,v),g.addEventListener(`click`,()=>{f=f===t?null:t,V()});let x=l(`more`,{title:`Options for ${t}`,className:`grp-more`});return x.addEventListener(`click`,()=>Oe(t,ae(t),x)),r.append(m,g,x),r}function ae(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>le(e)},{label:`Rename`,icon:`tag`,onClick:()=>ue(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>se(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ue(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>de(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>pe(e)}]}function oe(e,t){let n=o.groups.findIndex(t=>t.path===e);if(n>=0)return o.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;o.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=o.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function se(e=``){me({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ce(t,e)})}function ce(e,t){let n=a(o.groups);q({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:o,ledCount:r(),initialParent:t,initialColor:R(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>me({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ce(e,t)}),onConfirm:(t,n)=>{let r=M({...o,groups:[...o.groups,{path:t,ranges:P(e),color:n}]});f=t,z(r),g(`Group '${t}' created: ${e.length} LEDs`)}})}function le(e){let t=o.groups.find(t=>t.path===e),n=t?F(t.ranges):[],r=new Set(n),i=u.byPath.get(e)?.members??new Uint32Array;me({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{z({...o,groups:oe(e,{ranges:P(t)})}),f=e,V()}})}function ue(e,t){q({title:t,doc:o,ledCount:r(),initialName:y(e),initialParent:v(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=d(o.groups,e,t);n!==null&&(f!==null&&(f===e||f.startsWith(e+`.`))&&(f=t+f.slice(e.length)),z({...o,groups:n}))}})}function de(e){Te(`Colour of ${e}`,Me(o,e),t=>z({...o,groups:oe(e,{color:t})}))}function pe(e){let t=a(o.groups).filter(t=>t!==e&&t.startsWith(e+`.`)).length;J(e,t,u.byPath.get(e)?.members.length??0,()=>{z({...o,groups:_(o.groups,e)},!1),g(`Deleted '${e}'`)})}function me(e){let n=t.view();if(!n)return;m?.close();let r=f;f=null,B(),m=je({screenEl:t.screenEl,stage:t.stage,view:n,map:t.map(),topology:t.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{m=null,e.onNext(t)},onCancel:()=>{m=null,f=r,V()}})}async function ge(){let e=A({...o,mapId:t.map().mapId});await k.setGroups(t.mapId,e.groups.length?e:null),s=e,c=X(o),V(),g(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let H=fe();function _e(){let e=E.client;if(!e?.isConnected){g(`No device connected`,{error:!0});return}let n=A({...o,mapId:t.map().mapId});if(h&&h.mapId!==n.mapId){g(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}Ae({deviceName:e.welcome?.deviceName||`the device`,before:h?.groups?.groups??(h&&h.groupsHash===0?[]:null),deviceHasGroups:(h?.groupsHash??0)!==0,next:n,send:async()=>{X(o)!==c&&await ge();let t=await H.send(e,n,r());return h=await H.read(e).catch(()=>h),ye(),t}})}function ve(){let e=E.client;if(N.style.display=`none`,I.style.display=`none`,!e?.isConnected){h=null,ye();return}if(!H.supported(e)){I.style.display=``,I.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,t.onLayout();return}N.style.display=``,H.read(e).then(e=>{h=e,ye()}).catch(()=>{h=null,ye()}),t.onLayout()}function ye(){T.innerHTML=``;let e=A({...s,mapId:t.map().mapId}),r=e.groups.length?he(e):0,i=h!==null&&h.mapId===e.mapId&&h.groupsHash!==r;if(T.style.display=i?``:`none`,i&&h){let r=h,i=r.groups?.groups.length,a=document.createElement(`p`);a.className=`grp-banner-text`;let o=document.createElement(`strong`);o.textContent=`Device has different groups`,a.append(o,i===void 0?r.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${i} group${i===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let s=document.createElement(`div`);s.className=`grp-banner-btns`,s.append(n({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=E.client;e?.isConnected&&H.pull(e).then(async e=>{h=e,z({mapId:t.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await ge(),ye()}).catch(e=>g(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),n({label:`Send mine`,icon:`map-to-device`,onClick:()=>_e()})),T.append(a,s)}t.onLayout()}return V(),{el:b,activate:()=>{p=!0,B(),ve()},deactivate:()=>{p=!1,f=null,m?.close(),m=null,V()},newGroup:()=>se(),dirty:()=>X(o)!==c,dispose:()=>{m?.close(),m=null}}}var Fe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Ie(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Le(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Re(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function ze(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function Be(e,t={}){let n=Ie(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Ve(t.groups??null,n),d=Le(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Re(s[p-1],s[p])),f.push({index:p,xyz:ze(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Ve(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=L(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Z(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function He(e,t={}){let n=[Fe.join(`,`)];for(let r of Be(e,t))n.push([r.index,Z(r.xyz[0],5),Z(r.xyz[1],5),Z(r.xyz[2],5),+!!r.mapped,Z(r.confidence,3),r.channel,r.channelIndex,r.segment,Z(r.arclength,5),Z(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function Ue(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function We(e,t={}){let n=Be(e,{...t,up:`y`}),r=Le(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Z(e.xyz[0],5)),y:Number(Z(e.xyz[1],5)),z:Number(Z(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:Ue(o)}};return JSON.stringify(c,null,2)}function Ge(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ke=!1;function qe(){if(Ke||typeof document>`u`)return;Ke=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function Je(e){let t=E.client;if(!t?.isConnected)return null;try{return Le(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Ye(e){qe();let{name:t,map:i,topology:a}=e,o=r(`Export map`,{desktop:`details`}),s=Ie(i),c=null,l=`y`,u=()=>{let e=Be(i,{channels:c}).filter(e=>!e.mapped).length,t=c?`${c.length} channel${c.length===1?``:`s`} (${c.join(` + `)})`:`1 channel`;o.subtitle.textContent=`${s} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};u();let d=document.createElement(`div`);d.className=`mapexport-row`;let f=document.createElement(`span`);f.className=`mapexport-label`,f.textContent=`CSV up axis`;let p=T({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>h(`y`)}),m=T({label:`Z up (Blender)`,onClick:()=>h(`z`)}),h=e=>{l=e,p.classList.toggle(`k-chip--on`,e===`y`),m.classList.toggle(`k-chip--on`,e===`z`)};d.append(f,p,m);let _=(e,n,r)=>{try{H(r(),Ge(t,e),n)}catch(e){g(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},v=document.createElement(`div`);v.className=`mapexport-actions`,v.append(n({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>_(`csv`,`text/csv`,()=>He(i,{topology:a,channels:c,up:l,groups:e.groups??null}))}),n({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>_(`lxf`,`application/json`,()=>We(i,{name:t,topology:a,channels:c}))})),o.body.append(d,v),Je(s).then(e=>{e&&(c=e,u())})}var Xe={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Ze(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Qe(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function $e(e,r,i={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=i.preview?`Device map`:i.topologyOpen?`Topology`:i.groupsOpen?`Groups`:`Map`;let s=document.createElement(`div`);s.className=`screen screen--detail`;let c=document.createElement(`canvas`);c.className=`detail-canvas`,c.width=640,c.height=420;let l=document.createElement(`div`);l.className=`detail-meta metric`;let d=document.createElement(`div`);d.className=`detail-viewtoggles`;let p=document.createElement(`div`);p.className=`detail-stage`,p.append(c,d,l);let _=document.createElement(`div`);_.className=`detail-dock`;let v=document.createElement(`div`);v.className=`detail-toolrow`,v.addEventListener(`scroll`,ze,{passive:!0});let y=document.createElement(`div`);y.className=`detail-tools`,y.setAttribute(`role`,`group`),y.setAttribute(`aria-label`,i.preview?`Map actions`:`Map editor tools`);let b=m();i.preview||y.append(b.el),v.append(y);let C=document.createElement(`div`);C.className=`detail-toolrow detail-actionrow`,C.addEventListener(`scroll`,ze,{passive:!0});let w=i.preview?y:document.createElement(`div`);i.preview||(w.className=`detail-tools detail-actions`,w.setAttribute(`role`,`group`),w.setAttribute(`aria-label`,`Map actions`),C.append(w));let T={xform:Qe(`xform`,`detail-xform`),topo:Qe(`topo`),groups:Qe(`groups`,`detail-groups`),mesh:Qe(`mesh`)},O=null,A=null,j=document.createElement(`div`);j.className=`detail-panelregion`,j.append(T.xform.el,T.topo.el,T.groups.el,T.mesh.el),i.preview||_.append(j),_.append(v),i.preview||_.append(C);let M=document.createElement(`div`);M.className=`detail-controls`,M.append(_),s.append(p,M);let N=!1,P=!1,F=null,I,L=null,R=null,z=null,B=!1,V=.5,he={...Xe},H=null,ve=null,xe=``,U=null,Se=null,W=null,G=!1,Ce={coincident:!1,edges:!1,chords:!1},K=null,q=0,we=()=>{let e=K?.stages??[];F?.setStage(q>0?e[q-1]??null:null)},Te=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Ee=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(o(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},J=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(o(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},De=(e,t,n)=>{let r=T[e],i=J(t,n,t=>{let n=O===e?null:e;Be(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},Oe=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),g(t)},{capture:!0}),e),ke=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(o(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},Ae=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},Y=()=>{if(!ve)return;let e=Ae(R);ve.disabled=e===`none`||e===xe},je=()=>{U&&(U.disabled=!N)};async function Me(){if(i.preview)return Ne();let t=await k.get(r);if(P)return;if(!t){M.hidden=!0,s.replaceChildren(u(`Map not found.`));return}L=t,a.textContent=L.name||`Map`,a.title=a.textContent,E.setSelectedMap(r);let n=L.map;F=new h(c,n),F.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,F.setTrajectory(n.trajectory??null),F.setMesh(L.mesh??null),F.start(),l.textContent=`${n.ledCount} LEDs · rms ${(L.rmsReprojPx||0).toFixed(1)} px · ${new Date(L.updatedAt).toLocaleDateString()}`,d.append(Ee(`grid`,`Grid`,F.showGrid,e=>Fe(`showGrid`,e)),Ee(`triad`,`World triad`,F.showTriad,e=>Fe(`showTriad`,e)),Ee(`camera-path`,`Camera path`,!1,e=>{F&&(F.showTrajectory=e)})),T.mesh.content.append(be(r,L.mesh??null,e=>F?.setMesh(e))),H=Pe({mapId:r,map:()=>L.map,topology:()=>R??L?.topology??null,view:()=>F,screenEl:s,stage:p,initial:L.groups??null,onLayout:()=>Le()}),T.groups.content.append(H.el),y.append(De(`xform`,`move`,`Transform`),De(`topo`,`tree`,`Topology`),De(`groups`,`groups`,`Groups`),De(`mesh`,`cube`,`Digital twin`)),w.append(J(`download`,`Export`,()=>{L&&Ie(L,R??L.topology??null)}),J(`map-to-device`,`Push`,()=>void ct()));let o=L.map.leds.length===0;w.append(Oe(J(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(r)}`)),o?`This map has no solved LEDs to register a new scan to.`:null)),se()&&w.append(Oe(J(`alert`,`Bundle`,()=>void st()),L.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),X(w,L.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(ne(r))),L.topology&&L.topology.segments.length>0&&(R=D(L.topology),F.setTopology(R)),xe=Ae(L.topology??null),it(),i.topologyOpen?Be(`topo`):i.groupsOpen&&Be(`groups`)}function Ne(){if(L=ae(),L===null){M.hidden=!0,s.replaceChildren(u(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=L.map;F=new h(c,t),F.hintRightInset=()=>d.offsetWidth?d.offsetWidth+8:0,F.setTrajectory(t.trajectory??null),F.start();let r=re.lastPulled()?.info;l.textContent=`${t.ledCount} LEDs`+(r?.mapped===void 0?``:` · ${r.mapped} mapped · ${r.interpolated??0} interpolated`),d.append(Ee(`grid`,`Grid`,F.showGrid,e=>Fe(`showGrid`,e)),Ee(`triad`,`World triad`,F.showTriad,e=>Fe(`showTriad`,e))),L.topology&&L.topology.segments.length>0&&(R=D(L.topology),F.setTopology(R));let i=document.createElement(`p`);i.className=`detail-preview-note`,i.textContent=`Preview of the map on ${r?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=n({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let t=E.client;if(!t?.isConnected){g(`No device connected`,{error:!0}),a.disabled=!1;return}re.save(t).then(t=>{g(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{a.disabled=!1,g(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});y.append(J(`download`,`Export`,()=>{L&&Ie(L,R??null)})),X(y,`Calibrate`,()=>void ie(t=>e.navigate(t))),M.prepend(u(i,a))}function X(e,t,n){if(P)return;let r=J(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=E.client,n=t?.isConnected&&ee(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=x(n);u===void 0&&r.remove(),l(u),te(n).then(e=>{c===o&&l(e)})}let c=E.subscribe(s);I=()=>{o++,c()},s()}function Fe(e,t){F&&(F[e]=t)}let Ie=async(e,t)=>{let n=(await k.get(r).catch(()=>void 0))?.groups??e.groups??null;Ye({name:e.name,map:e.map,topology:t,groups:n})};function Le(){let e=O?T[O].content.offsetHeight:0;j.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Re(){b.position(O?T[O].tool:null)}function ze(){for(let[e,t]of[[v,y],[C,w]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function Be(e){let t=O?T[O]:null,n=e?T[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),O=e,e===`xform`&&!Ve&&($e(),Ve=!0);for(let e of Object.values(T)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),s.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?H?.activate():H?.deactivate(),Le(),Re(),e===`topo`&&R===null&&at()}let Ve=!1;function Z(){N=!0,Y(),je()}function He(e){if(L===null)return;let t=me(L.map,R??void 0,e);L.map=t.map,t.topology&&(R=t.topology),F?.update(L.map),R&&F?.setTopology(R),Z()}function Ue(e){if(L===null)return;let t=We(),n=L.map,r=R??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=me(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(L.map=n,r&&(R=r),F?.update(L.map),R&&F?.setTopology(R),Z())}function We(){let e=L?ue(L.map):null;return e?e.centroid:[0,0,0]}function Ge(){if(L===null)return;let e=pe(L.map,R??void 0);L.map=e.map,e.topology&&(R=e.topology),F?.update(L.map),R&&F?.setTopology(R),Z(),g(`Centered on origin`)}function Ke(){if(L===null)return;let e=de(L.map,R??void 0);L.map=e.map,e.topology&&(R=e.topology),F?.update(L.map),R&&F?.setTopology(R),Z(),g(`Scaled to unit box`)}async function qe(){let e=await k.get(r);e&&(L=e,R=e.topology&&e.topology.segments.length>0?e.topology:null,F?.update(L.map),F?.setTopology(R),N=!1,Y(),je(),g(`Reverted edits`))}async function Je(){L===null||!N||(await k.setMap(r,L.map,R??void 0),N=!1,je(),xe=Ae(R),Y(),g(`Transform saved`))}function $e(){let e=(e,t,r)=>{let i=document.createElement(`div`);i.className=`xform-row`;let a=document.createElement(`span`);a.className=`xform-label`,a.textContent=e;let o=document.createElement(`div`);o.className=`xform-fields`;let s=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),o.append(n),s.push(i)}let c=n({label:`Apply`,onClick:()=>{r(s.map(e=>parseFloat(e.value)||t)),s.forEach(e=>e.value=String(t))}});return i.append(a,o,c),i},t=e(`Move`,0,e=>He({translate:e})),r=e(`Rotate`,0,e=>Ue(e)),i=e(`Scale`,1,e=>He({scale:e,pivot:We()}));U=J(`save`,`Save`,()=>void Je());let a=document.createElement(`div`);a.className=`xform-tools`,a.append(J(`center`,`Center`,Ge),J(`autoscale`,`Autoscale`,Ke),J(`reset`,`Reset`,()=>void qe()),U),T.xform.content.append(t,r,i,a),je()}let et=document.createElement(`div`);et.className=`topo-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-progress`,tt.style.display=`none`;let Q=document.createElement(`div`);Q.className=`topo-debug-summary metric`;let $=document.createElement(`div`);$.className=`topo-debug-hint`,$.style.display=`none`,$.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!G){Q.textContent=``,Q.classList.remove(`topo-debug-summary--warn`),$.style.display=`none`,nt.innerHTML=``;return}if(K===null){Q.textContent=`Diagnostics on — extracting…`,Q.classList.remove(`topo-debug-summary--warn`),$.style.display=`none`,nt.innerHTML=``;return}let e=K;Q.textContent=ye(e),Q.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),$.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${_e(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=T.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,et);let r=f({label:`Cleanup`,min:0,max:1,step:.02,value:V,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{V=e,at()}});e.append(r.el),Se=r.el,W=r.input;let i=ke(`Fine-tune`,B),a=document.createElement(`div`);a.className=`topo-fine`,a.style.display=B?``:`none`;let o=()=>{Se?.classList.toggle(`k-slider--disabled`,B),W&&(W.disabled=B)};o(),i.addEventListener(`click`,()=>{B=!B,a.style.display=B?``:`none`,i.classList.toggle(`topo-disclosure--open`,B),i.setAttribute(`aria-expanded`,String(B)),o()});let s=(e,t,n,r,i)=>{a.append(f({label:t,min:n,max:r,step:i,value:he[e],format:e=>i>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{he[e]=t,at(!0)}}).el)};s(`radiusFactor`,`neighbour radius`,1.2,8,.2),s(`pruneFactor`,`prune spurs`,0,8,.5),s(`loopFactor`,`close loops`,0,4,.2),s(`simplifyFrac`,`simplify`,0,2,.1),s(`maxPolyline`,`max verts/segment`,4,128,4),s(`relaxIterations`,`tube relax`,0,20,1),e.append(i,a,tt);let c=ke(`Debug`,!1),l=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,c.addEventListener(`click`,()=>{l=!l,u.style.display=l?``:`none`,c.classList.toggle(`topo-disclosure--open`,l),c.setAttribute(`aria-expanded`,String(l))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let p=(e,t)=>Te(e,!1,e=>{Ce[t]=e,F?.setDebugOverlay(K,Ce)});d.append(p(`Flag coincident LEDs`,`coincident`),p(`Show graph edges`,`edges`),p(`Highlight loop-chords`,`chords`));let m=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],h=e=>e===0?`off`:K?.stages[e-1]?.name??m[e-1]??`stage ${e}`,g=f({label:`Stage`,min:0,max:m.length,step:1,value:q,format:h,onInput:e=>{q=e,we()}});g.el.classList.add(`topo-debug-stage`);let _=()=>{d.classList.toggle(`topo-debug-layers--off`,!G),g.el.classList.toggle(`topo-debug-layers--off`,!G)};_();let v=Te(`Diagnostics`,G,e=>{G=e,_(),e?at():(K=null,q=0,g.input.value=`0`,g.setValueText(h(0)),F?.setStage(null),F?.setDebugOverlay(null,Ce),rt())});u.append(v,d,g.el,Q,$,nt),e.append(c,u),rt(),ve=n({label:`Save`,icon:`save`,onClick:()=>void ot()});let y=document.createElement(`div`);y.className=`topo-btns`,y.append(ve),e.append(y),Y()}async function at(e=!1){if(L===null||F===null)return;let t=L.map,n=e||B?{...he}:Ze(V,he);G&&(n.debug=!0),z?.abort();let r=new AbortController;z=r;let i=window.setTimeout(()=>{z===r&&(tt.style.display=``)},300);try{let e=await S(t,n,{signal:r.signal,onProgress:e=>tt.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,R=D(e),F.setTopology(R),K=G?e.debug??null:null,F.setDebugOverlay(K,Ce),we(),rt(),Y();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);et.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||g(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{z===r&&(z=null,clearTimeout(i),tt.style.display=`none`)}}async function ot(){if(R===null||R.segments.length===0){g(`No topology to save`,{error:!0});return}await k.setTopology(r,R),L&&(L.topology=R),xe=Ae(R),Y(),g(`Topology saved`)}async function st(){if(!L)return;let e=await k.getObservations(r);if(!e){g(`This map kept no capture data`,{error:!0});return}let n=ce({name:L.name,map:L.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:t.version??null,gitCommit:t.gitCommit,gitDirty:t.gitDirty},solver:{version:null,wasmSha256:null},device:oe()}),i=await le.save(n);g(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}async function ct(){let e=E.client;if(e===null||!e.isConnected){g(`No device connected`,{error:!0}),ge();return}if(L!==null)try{await e.submitMap(L.map),R&&R.segments.length>0&&await e.submitTopology(R);let t=(await k.get(r))?.groups??null,n=fe();t&&t.groups.length>0&&n.supported(e)?(await n.send(e,{...t,mapId:L.map.mapId},L.map.ledCount),g(`Sent to device with ${t.groups.length} LED group${t.groups.length===1?``:`s`}`)):g(`Sent to device`)}catch(e){g(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:s,title:a,details:M,onMount:()=>{A=new ResizeObserver(()=>{ze(),O&&(Le(),Re())}),A.observe(v),A.observe(y),i.preview||(A.observe(C),A.observe(w)),Me()},onUnmount:()=>{P=!0,A?.disconnect(),I?.(),z?.abort(),H?.dispose(),F?.stop(),F=null}}}export{$e as MapDetailScreen};