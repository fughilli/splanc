import{Bn as e,Fn as t,Gn as n,Hn as r,Hs as i,J as a,Jn as o,Kn as s,Ln as c,Qs as l,Qt as u,Rn as d,Su as f,Un as p,Us as m,Vn as h,Vs as g,W as _,Wn as v,Xn as y,Yn as b,Ys as x,Zt as S,cc as C,ci as w,dr as T,et as E,ic as D,li as O,lr as k,oi as ee,q as A,qn as te,qs as j,tc as M,ui as N,zn as P}from"./app-startup-8dXXZ2aB.js";import{a as F,c as I,i as ne,l as L,n as R,o as z,r as B,s as V,t as H}from"./ledGroups-DAPETH7V.js";import{o as re,r as ie,s as ae}from"./deviceMapCard-Dm4z6eEK.js";import{m as oe,o as se,p as ce,r as le}from"./captureBundleStore-BBRPIJqo.js";import{a as ue,i as de,n as fe,o as pe,s as me}from"./groupDevice-dQDr9cx1.js";import{t as U}from"./saveFile-CHdo0iew.js";import{r as he}from"./deviceSheet-DIL8w6_3.js";function ge(e){let t=Math.abs(e);return t<.01?`${Math.round(e*1e3)}mm`:t<1?`${(e*100).toFixed(+(t<.1))}cm`:`${e.toFixed(+(t<10))}m`}function _e(e){let t=0;for(let n of e.edges)n.chord&&t++;return t}function ve(e){let t=e.coincident.length,n=_e(e),r=[`${t} coincident ${t===1?`pair`:`pairs`}`,`${n} loop-${n===1?`chord`:`chords`}`,`spacing ${ge(e.spacing)}`];return(t>0?`⚠ `:``)+r.join(` · `)}function ye(e,n,r){let i=n?structuredClone(n):null,a=document.createElement(`div`);a.className=`mesh-panel`;let o=document.createElement(`div`);o.className=`topo-head`,o.textContent=`Digital twin · mesh overlay`;let s=document.createElement(`p`);s.textContent=`Import an OBJ or STL after scanning. Align the gray mesh manually; positions are in meters and rotations in degrees. Materials and colors are ignored. Export the library to include the mesh; device maps contain LEDs and topology only.`;let c=document.createElement(`input`);c.type=`file`,c.accept=`.obj,.stl`,c.setAttribute(`aria-label`,`Import digital twin mesh (OBJ or STL)`);let l=document.createElement(`div`),u=document.createElement(`p`);u.setAttribute(`role`,`status`),a.append(o,s,c,l,u);let d=()=>{r(i),u.textContent=`Unsaved mesh alignment`};function f(){if(l.replaceChildren(),!i){u.textContent=`No mesh attached`;return}u.textContent=`${i.name} · ${i.triangles.length.toLocaleString()} triangles`;for(let e of[`translation`,`rotation`,`scale`]){let t=e===`scale`?1:3;for(let n=0;n<t;n++){let t=document.createElement(`label`);t.style.display=`inline-flex`,t.style.gap=`0.5em`,t.style.margin=`0.5em`,t.textContent=e===`scale`?`Scale`:`${e===`translation`?`Position`:`Rotation`} ${`XYZ`[n]}`;let r=document.createElement(`input`);r.type=`number`,r.step=e===`rotation`?`1`:`0.01`,r.style.width=`6em`,e===`scale`&&(r.min=`0.000001`),r.value=String(e===`scale`?i.scale:i[e][n]),r.addEventListener(`input`,()=>{let t=r.valueAsNumber;!i||!Number.isFinite(t)||e===`scale`&&t<=0||(e===`scale`?i.scale=t:i[e][n]=t,d())}),t.append(r),l.append(t)}}let n=document.createElement(`label`),a=document.createElement(`input`);a.type=`checkbox`,a.checked=i.visible,n.append(a,` Show mesh`),a.addEventListener(`change`,()=>{i&&(i.visible=a.checked,d())}),n.className=`mesh-visible`;let o=document.createElement(`div`);o.className=`topo-btns mesh-btns`,l.append(n,o),o.append(g({label:`Reset alignment`,onClick:()=>{i&&(i.translation=[0,0,0],i.rotation=[0,0,0],i.scale=1,f(),d())}}),g({label:`Save mesh`,onClick:()=>{t.setMesh(e,i).then(()=>{u.textContent=`Mesh saved`}).catch(e=>D(String(e),{error:!0}))}}),g({label:`Remove mesh`,variant:`danger`,onClick:()=>{t.setMesh(e,null).then(()=>{i=null,r(null),f()}).catch(e=>D(String(e),{error:!0}))}}))}return c.addEventListener(`change`,()=>{let e=c.files?.[0];if(e){if(e.size>20*1024*1024){D(`Mesh file exceeds 20 MB; simplify it before importing`,{error:!0}),c.value=``;return}e.arrayBuffer().then(t=>{i=k(new Uint8Array(t),e.name),f(),d()}).catch(e=>D(String(e),{error:!0})).finally(()=>{c.value=``})}}),f(),a}var be=!1;function W(){if(be||typeof document>`u`)return;be=!0;let e=document.createElement(`style`);e.textContent=xe,document.head.appendChild(e)}var xe=`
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
`;function G(e){return`#${(e&16777215).toString(16).padStart(6,`0`)}`}var K=Array.from({length:12},(e,t)=>H(t));function Se(e,t,n,r){if(n===``||n.endsWith(`.`))return`Type a name.`;if(r!==void 0){if(n===r)return null;if(v(n,r))return`A group can't go inside itself.`;if(o(e.groups,r,n)===null)return`There's already a group called '${n}'.`;let i=o(e.groups,r,n);return q({...e,groups:i},t,n)}return d(e.groups).includes(n)?`There's already a group called '${n}'.`:q({...e,groups:[...e.groups,{path:n,ranges:[0,1]}]},t,n)}function q(e,t,n){let r=L(e,Math.max(1,t)).filter(e=>(e.path===void 0||v(e.path,n))&&e.code!==`out_of_range`&&e.code!==`empty_range`)[0];return r?r.code===`bad_path`?`Use 1 to 4 levels of a-z, 0-9 and _ (up to 24 characters each).`:r.msg:null}function J(e){W();let t=!1,n=x(e.title,{onClose:()=>{t||e.onClose?.()}}),r=document.createElement(`div`);if(r.className=`gsheet gsheet--name`,e.step){let t=document.createElement(`p`);t.className=`gsheet-step`,t.textContent=e.step,r.append(t)}let i=document.createElement(`label`);i.className=`gsheet-field`;let o=document.createElement(`span`);o.textContent=`Name`;let s=document.createElement(`input`);s.type=`text`,s.autocomplete=`off`,s.spellcheck=!1,s.placeholder=`e.g. Tip 3`,s.value=e.initialName??``;let c=document.createElement(`div`);c.className=`gsheet-slug`;let l=document.createElement(`div`);l.className=`gsheet-err`,l.setAttribute(`role`,`alert`),i.append(o,s,c,l);let u=document.createElement(`label`);u.className=`gsheet-field`;let f=document.createElement(`span`);f.textContent=`Inside`;let p=document.createElement(`select`),m=document.createElement(`option`);m.value=``,m.textContent=`Top level`,p.append(m);for(let t of d(e.doc.groups)){if(e.moving!==void 0&&v(t,e.moving)||t.split(`.`).length>=4)continue;let n=document.createElement(`option`);n.value=t,n.textContent=t,p.append(n)}p.value=e.initialParent??``,u.append(f,p),r.append(i,u);let h=e.initialColor??K[0],_=null;e.showColor!==!1&&(_=Ce(h,e=>h=e).el,r.append(_));let y=g({label:e.confirmLabel,variant:`primary`,block:!0}),b=document.createElement(`div`);b.className=`gsheet-btns`,b.append(y),e.onBack&&b.append(g({label:e.backLabel??`Back`,variant:`quiet`,block:!0,onClick:()=>{t=!0,n.close(),e.onBack?.()}})),r.append(b),n.body.append(r);let S=()=>{let e=I(s.value);return p.value?e?`${p.value}.${e}`:`${p.value}.`:e},C=()=>{let t=S(),n=s.value.trim()!==``;c.textContent=n?`Saved as ${t}`:``;let r=n?Se(e.doc,e.ledCount,t,e.moving):null;l.textContent=r??``,s.setAttribute(`aria-invalid`,String(r!==null)),y.disabled=!n||r!==null};return s.addEventListener(`input`,C),p.addEventListener(`change`,C),s.addEventListener(`keydown`,e=>{e.key===`Enter`&&!y.disabled&&y.click()}),y.addEventListener(`click`,()=>{let r=S();Se(e.doc,e.ledCount,r,e.moving)===null&&(t=!0,n.close(),e.onConfirm(r,h))}),C(),a()||requestAnimationFrame(()=>s.focus()),{close:n.close}}function Ce(e,t){let n=document.createElement(`div`);n.className=`gsheet-field`;let r=document.createElement(`span`);r.textContent=`Colour`;let i=document.createElement(`div`);i.className=`gsheet-swatches`,i.setAttribute(`role`,`radiogroup`),i.setAttribute(`aria-label`,`Colour`);let a=e,o=[],s=()=>{for(let e of o)e.setAttribute(`aria-checked`,String(Number(e.dataset.c)===a))};for(let e of K){let n=document.createElement(`button`);n.type=`button`,n.className=`gsheet-swatch`,n.setAttribute(`role`,`radio`),n.setAttribute(`aria-label`,G(e)),n.dataset.c=String(e),n.style.background=G(e),n.addEventListener(`click`,()=>{a=e,s(),t(e)}),o.push(n),i.append(n)}let c=document.createElement(`div`);c.className=`gsheet-custom`;let l=e=>[(e>>16&255)/255,(e>>8&255)/255,(e&255)/255],u=e=>Math.round((e[0]??0)*255)<<16|Math.round((e[1]??0)*255)<<8|Math.round((e[2]??0)*255),d=A({value:l(a),title:`Group colour`,display:E,onInput:e=>{a=u(e),s(),t(a)}}),f=document.createElement(`span`);return f.textContent=`Custom…`,c.append(d.el,f),s(),n.append(r,i,c),{el:n}}function we(e,t,n){W();let r=x(e),i=document.createElement(`div`);i.className=`gsheet`;let a=t;i.append(Ce(t,e=>a=e).el);let o=document.createElement(`div`);o.className=`gsheet-btns`,o.append(g({label:`Use this colour`,block:!0,onClick:()=>{r.close(),n(a)}})),i.append(o),r.body.append(i)}function Te(e,t,n){return`Delete '${e}'${t===0?``:` and its ${t} subgroup${t===1?``:`s`}`} (${n} LED${n===1?``:`s`})?`}function Y(e,t,n,r,i=Te(e,t,n)){W();let a=x(`Delete group`),o=document.createElement(`div`);o.className=`gsheet gsheet--delete`;let s=document.createElement(`p`);s.className=`gsheet-msg`,s.style.margin=`0`,s.textContent=i;let c=document.createElement(`p`);c.className=`gsheet-note`,c.textContent=`The LEDs stay on the map; only the group goes. Effects that use it treat it as empty.`;let l=document.createElement(`div`);l.className=`gsheet-btns`,l.append(g({label:`Delete`,icon:`trash`,variant:`danger`,block:!0,onClick:()=>{a.close(),r()}}),g({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>a.close()})),o.append(s,c,l),a.body.append(o)}function Ee(e,t,n){W();let r=x(t?`Remove a range`:`Add a range`),i=document.createElement(`div`);i.className=`gsheet`;let a=document.createElement(`p`);a.className=`gsheet-note`,a.textContent=`LED numbers follow the wiring order, 0 to ${Math.max(0,e-1)}.`;let o=document.createElement(`div`);o.className=`gsheet-range`;let s=(t,n)=>{let r=document.createElement(`label`);r.className=`gsheet-field`;let i=document.createElement(`span`);i.textContent=t;let a=document.createElement(`input`);return a.type=`number`,a.inputMode=`numeric`,a.min=`0`,a.max=String(Math.max(0,e-1)),a.value=String(n),r.append(i,a),o.append(r),a},c=s(`From LED`,0),l=s(`To LED`,Math.max(0,e-1)),u=document.createElement(`div`);u.className=`gsheet-btns`,u.append(g({label:t?`Remove these LEDs`:`Add these LEDs`,block:!0,onClick:()=>{r.close(),n(Number(c.value),Number(l.value))}})),i.append(a,o,u),r.body.append(i)}function De(e,t,n){W();let r=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`gmenu-item`+(e.danger?` gmenu-item--danger`:``),n.append(C(e.icon));let r=document.createElement(`span`);return r.textContent=e.label,n.append(r),n.addEventListener(`click`,()=>{t(),e.onClick()}),n};if(a()){let n=x(e),i=document.createElement(`div`);i.className=`gsheet gmenu-list`,i.style.gap=`var(--sp-2)`;for(let e of t){let t=r(e,n.close);t.style.minHeight=`48px`,i.append(t)}n.body.append(i);return}let i=document.createElement(`div`);i.className=`gmenu-pop`,i.setAttribute(`role`,`menu`),i.setAttribute(`aria-label`,e);let o=new AbortController,s=()=>{o.abort(),i.remove()};for(let e of t)i.append(r(e,s));document.body.append(i);let c=n.getBoundingClientRect(),l=i.offsetWidth,u=i.offsetHeight;i.style.left=`${Math.max(8,Math.min(c.right-l,innerWidth-l-8))}px`,i.style.top=`${c.bottom+u+8>innerHeight?Math.max(8,c.top-u-4):c.bottom+4}px`,setTimeout(()=>{document.addEventListener(`pointerdown`,e=>{i.contains(e.target)||s()},{signal:o.signal}),document.addEventListener(`keydown`,e=>e.key===`Escape`&&s(),{signal:o.signal})},0)}function Oe(e){let t=[];return e.added.length&&t.push(`+ ${e.added.length} added: ${e.added.slice(0,6).join(`, `)}${e.added.length>6?`, …`:``}`),e.removed.length&&t.push(`− ${e.removed.length} removed: ${e.removed.slice(0,6).join(`, `)}${e.removed.length>6?`, …`:``}`),e.changed.length&&t.push(`~ ${e.changed.length} changed: ${e.changed.slice(0,6).join(`, `)}${e.changed.length>6?`, …`:``}`),t}function ke(e){W();let t=x(`Send groups to device`),n=document.createElement(`div`);n.className=`gsheet gsheet--send`;let i=document.createElement(`p`);i.className=`gsheet-msg`,i.style.margin=`0`,i.textContent=`${e.next.groups.length} group${e.next.groups.length===1?``:`s`} to ${e.deviceName}.`;let a=r(e.before??[],e.next.groups),o=document.createElement(`ul`);o.className=`gsheet-diff`;let s=Oe(a),c=[`add`,`rem`,`chg`],l=[a.added.length,a.removed.length,a.changed.length],u=0;if(l.forEach((e,t)=>{if(e===0)return;let n=document.createElement(`li`);n.className=c[t],n.textContent=s[u++],o.append(n)}),e.before===null&&e.deviceHasGroups){o.innerHTML=``;let e=document.createElement(`li`);e.className=`chg`,e.textContent=`Replaces the groups the device has now.`,o.append(e)}else if(s.length===0){let e=document.createElement(`li`);e.textContent=`No changes: the device already has these groups.`,o.append(e)}let d=document.createElement(`p`);d.className=`gsheet-note`,d.textContent=`A running effect that uses groups switches to the new ones between frames.`;let f=document.createElement(`pre`);f.className=`gsheet-report`,f.style.display=`none`;let p=g({label:`Send`,icon:`map-to-device`,block:!0}),m=g({label:`Cancel`,variant:`quiet`,block:!0,onClick:()=>t.close()});p.addEventListener(`click`,()=>{p.disabled=!0,p.querySelector(`span`).textContent=`Sending…`,e.send().then(e=>{f.style.display=``,f.textContent=e.join(`
`)||`Sent.`,p.style.display=`none`,m.querySelector(`span`).textContent=`Done`}).catch(e=>{f.style.display=``,f.textContent=`Couldn't send: ${e instanceof Error?e.message:String(e)}`,p.disabled=!1,p.querySelector(`span`).textContent=`Try again`})});let h=document.createElement(`div`);h.className=`gsheet-btns`,h.append(p,m),n.append(i,o,d,f,h),t.body.append(n)}var X=[{id:`tap`,label:`Tap`,icon:`tap`,key:`t`},{id:`lasso`,label:`Lasso`,icon:`lasso`,key:`l`},{id:`box`,label:`Box`,icon:`box-select`,key:`b`},{id:`segment`,label:`Segment`,icon:`segment`},{id:`range`,label:`Range`,icon:`range`}];function Ae(e){W();let t=e.map.leds.map(e=>e.id),n=new Set(e.initial??[]),r=new Set(e.locked??[]),i=`lasso`,a=!1,o=!0,s=e.topology?.associations??[],c=document.createElement(`div`);c.className=`gsel`;let l=document.createElement(`div`);l.className=`gsel-top`;let u=document.createElement(`button`);u.type=`button`,u.className=`k-btn k-btn--quiet gsel-cancel`,u.append(C(`close`));let d=document.createElement(`span`);d.textContent=`Cancel`,u.append(d);let f=document.createElement(`div`);f.className=`gsel-title`;let m=document.createElement(`b`);m.textContent=e.subtitle?`${e.title}: ${e.subtitle}`:e.title;let h=document.createElement(`span`);h.className=`gsel-count`,h.setAttribute(`aria-live`,`polite`),f.append(m,h),l.append(u,f);let g=document.createElement(`div`);g.className=`gsel-bar`,g.setAttribute(`role`,`toolbar`),g.setAttribute(`aria-label`,`Select LEDs`);let _=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`gsel-tool`,r.append(C(t));let i=document.createElement(`span`);return i.textContent=e,r.append(i),r.addEventListener(`click`,n),r},v=document.createElement(`div`);v.className=`gsel-row gsel-tools`;let x=new Map;for(let e of X){let t=_(e.label,e.icon,()=>I(e.id));t.dataset.tool=e.id,t.title=e.key?`${e.label} (${e.key.toUpperCase()})`:e.label,e.id===`segment`&&s.length===0&&(t.setAttribute(`aria-disabled`,`true`),t.title=`Segment needs the fixture's topology: open Topology and save one first.`),x.set(e.id,t),v.append(t)}let S=document.createElement(`div`);S.className=`gsel-row gsel-actions`;let w=document.createElement(`div`);w.className=`gsel-seg`,w.setAttribute(`role`,`radiogroup`),w.setAttribute(`aria-label`,`Add or remove`),w.setAttribute(`data-layout-joined`,``);let T=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.setAttribute(`role`,`radio`),n.textContent=e,n.addEventListener(`click`,()=>{a=t,L()}),n},E=T(`Add`,!1),O=T(`Remove`,!0);w.append(E,O);let k=_(`Invert`,`invert`,()=>{n=p(n,t),L()});k.title=`Invert (I)`;let ee=_(`Clear`,`eraser`,()=>{n=new Set,L()}),A=document.createElement(`button`);A.type=`button`,A.className=`k-btn gsel-next`,A.textContent=e.nextLabel,A.title=`${e.nextLabel} (Enter)`,A.addEventListener(`click`,()=>{if(A.disabled)return;let t=[...n].sort((e,t)=>e-t);B(),e.onNext(t)}),S.append(w,k,ee,A);let j=document.createElement(`div`);j.className=`gsel-opts`;let M=document.createElement(`button`);M.type=`button`,M.className=`gsel-near`,M.setAttribute(`role`,`switch`);let N=document.createElement(`span`);N.textContent=`Nearest side only`,M.append(C(`eye`),N),M.title=`Lasso and box take only the LEDs facing you`,M.addEventListener(`click`,()=>{o=!o,L()});let F=document.createElement(`span`);F.className=`gsel-hint`,F.textContent=typeof matchMedia==`function`&&matchMedia(`(pointer: fine)`).matches?`Right-drag turns the view · scroll zooms`:`Two fingers turn the view`,j.append(M,F),g.append(v,S,j),c.append(l,g);function I(t){if(t===`segment`&&s.length===0){D(`Segment needs the fixture's topology: open Topology and save one first.`);return}if(t===`range`){Ee(e.map.ledCount,a,(t,r)=>{n=P(n,te(t,r,e.map.ledCount),a?`remove`:`add`),L()});return}i=t,L()}let ne=(e,t)=>{if(i===`segment`){let t=e[0];if(t===void 0)return;n=P(n,y(s,t),a?`remove`:`add`)}else n=t===`toggle`?P(n,e,`toggle`):P(n,e,a||t===`remove`?`remove`:`add`);L()};function L(){for(let[e,t]of x){let n=e===i;t.classList.toggle(`gsel-tool--on`,n),t.setAttribute(`aria-pressed`,String(n))}E.setAttribute(`aria-checked`,String(!a)),O.setAttribute(`aria-checked`,String(a)),M.setAttribute(`aria-pressed`,String(o)),M.setAttribute(`aria-checked`,String(o));let t=i===`lasso`||i===`box`?i:`tap`;e.view.setSelectionTool(t,ne),e.view.selectionNearestSide=o,e.view.setSelectedLeds(n),e.view.setLockedLeds(r.size?r:null);let s=n.size,c=b(n);h.textContent=`${s} LED${s===1?``:`s`}`+(c>1?` · ${c} runs`:``)+(r.size?` · ${r.size} from subgroups`:``),A.disabled=(e.requireSome??!0)&&s===0}let R=e=>{let t=e.target;if(t&&(t.tagName===`INPUT`||t.tagName===`SELECT`||t.tagName===`TEXTAREA`)||document.querySelector(`.k-sheet.k-sheet--in`))return;let n=e.key.toLowerCase();if(n===`escape`)e.preventDefault(),V();else if(n===`enter`)e.preventDefault(),A.click();else if(n===`i`)k.click();else{let e=X.find(e=>e.key===n);e&&I(e.id)}},z=!0;function B(){z&&(z=!1,document.removeEventListener(`keydown`,R),e.view.setSelectionTool(`off`,()=>{}),e.view.setSelectedLeds(null),e.view.setLockedLeds(null),e.screenEl.classList.remove(`detail--selecting`),c.remove())}function V(){B(),e.onCancel()}return u.addEventListener(`click`,V),e.screenEl.classList.add(`detail--selecting`),e.stage.append(c),document.addEventListener(`keydown`,R),L(),{close:B,ids:()=>[...n].sort((e,t)=>e-t),el:c}}function je(e,t,n=d(e.groups)){let r=e.groups.find(e=>e.path===t)?.color??0;if(r)return r;let i=n.indexOf(t);return H(i<0?0:i)}function Me(e,t,n,r){let i=d(e.groups);if(r!==null){let a=t.byPath.get(r),o=new Set(a?Array.from(a.members):[]),s=G(je(e,r,i));return n.leds.map(e=>o.has(e.id)?s:null)}let a=new Map;return n.leds.map(n=>{let r=B(t,n.id);if(r===null)return null;let o=a.get(r);return o===void 0&&(o=G(je(e,r,i)),a.set(r,o)),o})}var Z=e=>JSON.stringify(F(e).groups);function Ne(r){W();let i=()=>r.map().ledCount,a=r.initial?{mapId:r.map().mapId,groups:r.initial.groups.map(e=>({...e,ranges:e.ranges.slice()}))}:{mapId:r.map().mapId,groups:[]},c=a,l=Z(a),u=V(a,i()),f=null,p=!1,m=null,v=null,y=document.createElement(`div`);y.className=`grp-panel`;let x=document.createElement(`div`);x.className=`grp-head`;let S=document.createElement(`div`),C=document.createElement(`div`);C.className=`grp-head-title`,C.textContent=`Groups`;let w=document.createElement(`div`);w.className=`grp-head-meta`,S.append(C,w);let E=j(`more`,{title:`More`,onClick:()=>De(`Groups`,[{label:`Delete all groups`,icon:`trash`,danger:!0,onClick:()=>{let e=re();if(a.groups.length===0)return;let t=d(a.groups).length;Y(``,0,e,()=>I({...a,groups:[]},!1),`Delete all ${t} groups (${e} LEDs)?`)}}],E)});x.append(S,E);let O=document.createElement(`div`);O.className=`grp-banner`,O.style.display=`none`;let k=document.createElement(`ul`);k.className=`grp-tree`,k.setAttribute(`aria-label`,`LED groups`);let ee=document.createElement(`div`);ee.className=`grp-empty`;let A=document.createElement(`div`);A.className=`grp-footer`;let te=g({label:`New group`,icon:`plus`,variant:`quiet`,onClick:()=>se()}),M=g({label:`Save`,icon:`save`,onClick:()=>void U()});A.append(te,M);let N=g({label:`Send to device`,icon:`map-to-device`,variant:`quiet`,block:!0,onClick:()=>ge()});N.classList.add(`grp-send`),N.style.display=`none`;let P=document.createElement(`p`);P.className=`gsheet-note`,P.style.display=`none`,y.append(x,O,k,ee,A,N,P);function I(e,t=!0){a=e,u=V(a,i()),(!t||f!==null&&!u.byPath.has(f))&&(f=null),B()}function L(){let e=r.view();if(e){if(!p){e.setGroupColors(null);return}e.setGroupColors(Me(a,u,r.map(),f))}}function B(){let e=d(a.groups);w.textContent=a.groups.length===0?`No groups yet`:`${e.length} group${e.length===1?``:`s`} · ${re()} of ${i()} LEDs grouped`,k.innerHTML=``;for(let t of e)k.append(ie(t,e));if(k.style.display=e.length?``:`none`,ee.style.display=e.length?`none`:``,!e.length){ee.innerHTML=``;let e=document.createElement(`p`);e.textContent=`Name parts of the fixture (tips, faces, rings) so effects can light them on their own.`,ee.append(e)}M.disabled=Z(a)===l,L(),r.onLayout()}function re(){let e=new Set;for(let t of u.byPath.values())for(let n of t.members)e.add(n);return e.size}function ie(e,t){let r=document.createElement(`li`);r.className=`grp-row`+(f===e?` grp-row--focus`:``),r.style.setProperty(`--grp-depth`,String(h(e))),r.dataset.path=e;let i=a.groups.find(t=>t.path===e),o=u.byPath.get(e),s=o?o.members.length:0,c=i?z(i.ranges):[],l=o?o.children.length:0,d=document.createElement(`button`);d.type=`button`,d.className=`grp-swatch`,d.title=`Colour of ${e}`,d.setAttribute(`aria-label`,`Colour of ${e}`);let p=document.createElement(`span`);p.className=`grp-swatch-dot`,p.style.background=G(je(a,e,t)),d.append(p),d.addEventListener(`click`,()=>de(e));let m=document.createElement(`button`);m.type=`button`,m.className=`grp-main`,m.setAttribute(`aria-pressed`,String(f===e));let g=document.createElement(`span`);g.className=`grp-name`+(i?``:` grp-name--implicit`),g.textContent=n(e);let _=document.createElement(`span`);_.className=`grp-count`;let v=b(c);_.textContent=`${s} LED${s===1?``:`s`}`+(l?` · ${l} subgroup${l===1?``:`s`}`:``)+(v>1?` · ${v} runs`:``),m.append(g,_),m.addEventListener(`click`,()=>{f=f===e?null:e,B()});let y=j(`more`,{title:`Options for ${e}`,className:`grp-more`});return y.addEventListener(`click`,()=>De(e,ae(e),y)),r.append(d,m,y),r}function ae(e){return[{label:`Edit LEDs`,icon:`edit`,onClick:()=>le(e)},{label:`Rename`,icon:`tag`,onClick:()=>ue(e,`Rename`)},{label:`Add child`,icon:`plus`,onClick:()=>se(e)},{label:`Move under…`,icon:`folder`,onClick:()=>ue(e,`Move under…`)},{label:`Colour`,icon:`sparkles`,onClick:()=>de(e)},{label:`Delete`,icon:`trash`,danger:!0,onClick:()=>pe(e)}]}function oe(e,t){let n=a.groups.findIndex(t=>t.path===e);if(n>=0)return a.groups.map((e,r)=>r===n?{...e,...t}:e);let r=-1;a.groups.forEach((t,n)=>{t.path.startsWith(e+`.`)&&(r=n)});let i=a.groups.slice();return i.splice(r+1,0,{path:e,ranges:[],...t}),i}function se(e=``){me({title:`New group`,subtitle:e?`in ${e}`:void 0,initial:[],requireSome:!0,nextLabel:`Next`,onNext:t=>ce(t,e)})}function ce(e,t){let n=d(a.groups);J({title:`Name the group`,step:`Step 2 of 2 · ${e.length} LED${e.length===1?``:`s`}`,doc:a,ledCount:i(),initialParent:t,initialColor:H(n.length),confirmLabel:`Create`,backLabel:`Back to selection`,onBack:()=>me({title:`New group`,subtitle:t?`in ${t}`:void 0,initial:e,requireSome:!0,nextLabel:`Next`,onNext:e=>ce(e,t)}),onConfirm:(t,n)=>{let r=ne({...a,groups:[...a.groups,{path:t,ranges:R(e),color:n}]});f=t,I(r),D(`Group '${t}' created: ${e.length} LEDs`)}})}function le(e){let t=a.groups.find(t=>t.path===e),n=t?z(t.ranges):[],r=new Set(n),i=u.byPath.get(e)?.members??new Uint32Array;me({title:`Edit LEDs`,subtitle:e,initial:n,locked:Array.from(i).filter(e=>!r.has(e)),requireSome:!1,nextLabel:`Done`,onNext:t=>{I({...a,groups:oe(e,{ranges:R(t)})}),f=e,B()}})}function ue(e,t){J({title:t,doc:a,ledCount:i(),initialName:n(e),initialParent:s(e),moving:e,showColor:!1,confirmLabel:t===`Rename`?`Rename`:`Move`,onConfirm:t=>{let n=o(a.groups,e,t);n!==null&&(f!==null&&(f===e||f.startsWith(e+`.`))&&(f=t+f.slice(e.length)),I({...a,groups:n}))}})}function de(e){we(`Colour of ${e}`,je(a,e),t=>I({...a,groups:oe(e,{color:t})}))}function pe(t){let n=d(a.groups).filter(e=>e!==t&&e.startsWith(t+`.`)).length;Y(t,n,u.byPath.get(t)?.members.length??0,()=>{I({...a,groups:e(a.groups,t)},!1),D(`Deleted '${t}'`)})}function me(e){let t=r.view();if(!t)return;m?.close();let n=f;f=null,L(),m=Ae({screenEl:r.screenEl,stage:r.stage,view:t,map:r.map(),topology:r.topology(),title:e.title,...e.subtitle?{subtitle:e.subtitle}:{},initial:e.initial,locked:e.locked??[],nextLabel:e.nextLabel,requireSome:e.requireSome,onNext:t=>{m=null,e.onNext(t)},onCancel:()=>{m=null,f=n,B()}})}async function U(){let e=F({...a,mapId:r.map().mapId});await t.setGroups(r.mapId,e.groups.length?e:null),c=e,l=Z(a),B(),D(e.groups.length?`Saved ${e.groups.length} group${e.groups.length===1?``:`s`}`:`Groups cleared`)}let he=fe();function ge(){let e=T.client;if(!e?.isConnected){D(`No device connected`,{error:!0});return}let t=F({...a,mapId:r.map().mapId});if(v&&v.mapId!==t.mapId){D(`The device has a different map. Push this map first (the Push tile), then send its groups.`,{error:!0,ms:6e3});return}ke({deviceName:e.welcome?.deviceName||`the device`,before:v?.groups?.groups??(v&&v.groupsHash===0?[]:null),deviceHasGroups:(v?.groupsHash??0)!==0,next:t,send:async()=>{Z(a)!==l&&await U();let n=await he.send(e,t,i());return v=await he.read(e).catch(()=>v),ve(),n}})}function _e(){let e=T.client;if(N.style.display=`none`,P.style.display=`none`,!e?.isConnected){v=null,ve();return}if(!he.supported(e)){P.style.display=``,P.textContent=`This fixture's firmware can't store groups. Update it to use groups in effects.`,r.onLayout();return}N.style.display=``,he.read(e).then(e=>{v=e,ve()}).catch(()=>{v=null,ve()}),r.onLayout()}function ve(){O.innerHTML=``;let e=F({...c,mapId:r.map().mapId}),t=e.groups.length?_(e):0,n=v!==null&&v.mapId===e.mapId&&v.groupsHash!==t;if(O.style.display=n?``:`none`,n&&v){let t=v,n=t.groups?.groups.length,i=document.createElement(`p`);i.className=`grp-banner-text`;let a=document.createElement(`strong`);a.textContent=`Device has different groups`,i.append(a,n===void 0?t.groupsHash===0?`The fixture has no groups; this map has ${e.groups.length}. Pick which to keep.`:`The fixture's groups don't match the ones saved here. Pick which to keep.`:`The fixture has ${n} group${n===1?``:`s`}; this map has ${e.groups.length}. Pick which to keep.`);let o=document.createElement(`div`);o.className=`grp-banner-btns`,o.append(g({label:`Use device's`,icon:`download`,variant:`quiet`,onClick:()=>{let e=T.client;e?.isConnected&&he.pull(e).then(async e=>{v=e,I({mapId:r.map().mapId,groups:(e.groups?.groups??[]).map(e=>({...e}))},!1),await U(),ve()}).catch(e=>D(`Couldn't read the device's groups: ${e instanceof Error?e.message:e}`,{error:!0}))}}),g({label:`Send mine`,icon:`map-to-device`,onClick:()=>ge()})),O.append(i,o)}r.onLayout()}return B(),{el:y,activate:()=>{p=!0,L(),_e()},deactivate:()=>{p=!1,f=null,m?.close(),m=null,B()},newGroup:()=>se(),dirty:()=>Z(a)!==l,dispose:()=>{m?.close(),m=null}}}var Pe=[`index`,`P(0)`,`P(1)`,`P(2)`,`mapped`,`confidence`,`channel`,`channel_index`,`segment`,`arclength`,`segment_arclength`,`groups`];function Fe(e){let t=Math.max(0,e.ledCount|0);for(let n of e.leds)t=Math.max(t,n.id+1);return t}function Ie(e,t){if(!t||t.length===0)return null;let n=t.map(e=>Math.max(0,Math.floor(e||0)));for(;n.length>1&&n[n.length-1]===0;)n.pop();return n.reduce((e,t)=>e+t,0)===e&&e>0?n:null}function Le(e,t){return Math.hypot(t[0]-e[0],t[1]-e[1],t[2]-e[2])}function Re(e,t){return t===`z`?[e[0],-e[2],e[1]]:[e[0],e[1],e[2]]}function ze(e,t={}){let n=Fe(e),r=t.up??`y`,i=new Set(e.unmapped),a=Array(n).fill(null),o=new Float64Array(n);for(let t of e.leds)t.id<0||t.id>=n||i.has(t.id)||(a[t.id]=t.xyz,o[t.id]=t.confidence);let s=Array(n),c=-1;for(let e=0;e<=n;e++){if(e<n&&a[e]===null)continue;let t=c>=0?a[c]:null,r=e<n?a[e]:null;for(let n=c+1;n<e;n++)if(t&&r){let i=(n-c)/(e-c);s[n]=[t[0]+(r[0]-t[0])*i,t[1]+(r[1]-t[1])*i,t[2]+(r[2]-t[2])*i]}else s[n]=t??r??[0,0,0];r&&(s[e]=r),c=e}let l=new Map;for(let e of t.topology?.associations??[])l.set(e.ledId,{segment:e.segmentId,arclength:e.footArclength});let u=Be(t.groups??null,n),d=Ie(n,t.channels)??[n],f=[],p=0;return d.forEach((e,t)=>{let n=0;for(let i=0;i<e;i++,p++){let e=l.get(p);i>0&&(n+=Le(s[p-1],s[p])),f.push({index:p,xyz:Re(s[p],r),mapped:a[p]!==null,confidence:a[p]===null?0:o[p],channel:t,channelIndex:i,segment:e?.segment??-1,arclength:n,segmentArclength:e?.arclength??0,groups:u[p]??``})}}),f}function Be(e,t){let n=Array(t).fill(``);if(!e||e.groups.length===0)return n;let r=V(e,t),i=Array.from({length:t},()=>[]);for(let e of r.order){let n=r.byPath.get(e);if(!n)continue;let a=new Uint8Array(t);for(let e of n.children)for(let t of r.byPath.get(e)?.members??[])a[t]=1;for(let t of n.direct)!a[t]&&!i[t].includes(e)&&i[t].push(e)}return i.forEach((e,t)=>n[t]=e.join(`;`)),n}function Q(e,t){let n=e.toFixed(t).replace(/\.?0+$/,``);return n===`-0`?`0`:n}function Ve(e,t={}){let n=[Pe.join(`,`)];for(let r of ze(e,t))n.push([r.index,Q(r.xyz[0],5),Q(r.xyz[1],5),Q(r.xyz[2],5),+!!r.mapped,Q(r.confidence,3),r.channel,r.channelIndex,r.segment,Q(r.arclength,5),Q(r.segmentArclength,5),r.groups].join(`,`));return n.join(`
`)}function He(e){let t=[...new Set(e)].sort((e,t)=>e-t),n=[];for(let e=0;e<t.length;){let r=e;for(;r+1<t.length&&t[r+1]===t[r]+1;)r++;n.push(e===r?`${t[e]}`:`${t[e]}-${t[r]}`),e=r+1}return n.join(`,`)}function Ue(e,t={}){let n=ze(e,{...t,up:`y`}),r=Ie(n.length,t.channels),i=[],a=new Map;for(let e of n){let t=a.get(e.channel);t?t.push(e):a.set(e.channel,[e])}for(let[e,t]of a)i.push({type:`points`,...r?{id:`channel${e}`}:{},coords:t.map(e=>({x:Number(Q(e.xyz[0],5)),y:Number(Q(e.xyz[1],5)),z:Number(Q(e.xyz[2],5))}))});let o=n.filter(e=>!e.mapped).map(e=>e.index),s=e=>e.replace(/\$/g,``),c={label:s((t.name??``).trim())||`Splanc fixture`,tags:[`splanc`],parameters:{scale:{type:`float`,default:100,min:.001,max:1e5,label:`Scale`,description:`Model units per metre (100 = centimetres, 39.37 = inches, 1 = metres)`}},transforms:[{scale:`$scale`}],components:i,meta:{source:`splanc`,mapId:s(e.mapId),units:`metres x scale`,ledCount:String(n.length),...r?{channels:r.join(`,`)}:{},unmapped:He(o)}};return JSON.stringify(c,null,2)}function We(e,t,n=new Date){let r=e.trim().replace(/[^\w.-]+/g,`_`).replace(/^[_.]+|[_.]+$/g,``)||`map`,i=e=>String(e).padStart(2,`0`);return`${r}-${`${n.getFullYear()}-${i(n.getMonth()+1)}-${i(n.getDate())}`}.${t}`}var Ge=!1;function Ke(){if(Ge||typeof document>`u`)return;Ge=!0;let e=document.createElement(`style`);e.textContent=`
.mapexport-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin: var(--sp-2) 0 var(--sp-3); }
.mapexport-label { color: var(--text-dim); font-size: var(--f-caption); }
.mapexport-actions { display: flex; flex-direction: column; gap: var(--sp-2); margin-top: var(--sp-3); }
`,document.head.appendChild(e)}async function qe(e){let t=T.client;if(!t?.isConnected)return null;try{return Ie(e,(await Promise.race([t.getHardwareConfig(),new Promise((e,t)=>setTimeout(()=>t(Error(`timeout`)),2500))])).channels.map(e=>e.ledCount))}catch{return null}}function Je(e){Ke();let{name:t,map:n,topology:r}=e,i=x(`Export map`,{desktop:`details`}),a=Fe(n),o=null,s=`y`,c=()=>{let e=ze(n,{channels:o}).filter(e=>!e.mapped).length,t=o?`${o.length} channel${o.length===1?``:`s`} (${o.join(` + `)})`:`1 channel`;i.subtitle.textContent=`${a} LEDs in output order · ${e} unmapped (interpolated, mapped=0) · ${t} · metres`};c();let l=document.createElement(`div`);l.className=`mapexport-row`;let u=document.createElement(`span`);u.className=`mapexport-label`,u.textContent=`CSV up axis`;let d=m({label:`Y up (TouchDesigner)`,on:!0,onClick:()=>p(`y`)}),f=m({label:`Z up (Blender)`,onClick:()=>p(`z`)}),p=e=>{s=e,d.classList.toggle(`k-chip--on`,e===`y`),f.classList.toggle(`k-chip--on`,e===`z`)};l.append(u,d,f);let h=(e,n,r)=>{try{U(r(),We(t,e),n)}catch(e){D(`Export failed: ${e instanceof Error?e.message:e}`,{error:!0})}},_=document.createElement(`div`);_.className=`mapexport-actions`,_.append(g({label:`CSV — TouchDesigner, spreadsheets`,icon:`download`,block:!0,onClick:()=>h(`csv`,`text/csv`,()=>Ve(n,{topology:r,channels:o,up:s,groups:e.groups??null}))}),g({label:`Chromatik fixture (.lxf)`,icon:`download`,variant:`quiet`,block:!0,onClick:()=>h(`lxf`,`application/json`,()=>Ue(n,{name:t,topology:r,channels:o}))})),i.body.append(l,_),qe(a).then(e=>{e&&(o=e,c())})}var Ye={radiusFactor:2.5,pruneFactor:3,loopFactor:2,simplifyFrac:.5,maxPolyline:64,relaxIterations:0};function Xe(e,t){return{...t,radiusFactor:1.6+e*4.4,pruneFactor:e*6}}function Ze(e,t=``){let n=document.createElement(`div`);n.className=`detail-panel`,n.id=`map-panel-${e}`,n.tabIndex=-1,n.inert=!0,n.setAttribute(`role`,`region`),n.setAttribute(`aria-labelledby`,`map-tool-${e}`);let r=document.createElement(`div`);return r.className=`detail-panel-content ${t}`.trim(),n.append(r),{el:n,content:r,tool:null}}function Qe(e,n,r={}){let a=document.createElement(`span`);a.className=`detail-title`,a.textContent=r.preview?`Device map`:r.topologyOpen?`Topology`:r.groupsOpen?`Groups`:`Map`;let o=document.createElement(`div`);o.className=`screen screen--detail`;let s=document.createElement(`canvas`);s.className=`detail-canvas`,s.width=640,s.height=420;let d=document.createElement(`div`);d.className=`detail-meta metric`;let p=document.createElement(`div`);p.className=`detail-viewtoggles`;let m=document.createElement(`div`);m.className=`detail-stage`,m.append(s,p,d);let h=document.createElement(`div`);h.className=`detail-dock`;let _=document.createElement(`div`);_.className=`detail-toolrow`,_.addEventListener(`scroll`,Re,{passive:!0});let v=document.createElement(`div`);v.className=`detail-tools`,v.setAttribute(`role`,`group`),v.setAttribute(`aria-label`,r.preview?`Map actions`:`Map editor tools`);let y=M();r.preview||v.append(y.el),_.append(v);let b=document.createElement(`div`);b.className=`detail-toolrow detail-actionrow`,b.addEventListener(`scroll`,Re,{passive:!0});let x=r.preview?v:document.createElement(`div`);r.preview||(x.className=`detail-tools detail-actions`,x.setAttribute(`role`,`group`),x.setAttribute(`aria-label`,`Map actions`),b.append(x));let E={xform:Ze(`xform`,`detail-xform`),topo:Ze(`topo`),groups:Ze(`groups`,`detail-groups`),mesh:Ze(`mesh`)},k=null,A=null,te=document.createElement(`div`);te.className=`detail-panelregion`,te.append(E.xform.el,E.topo.el,E.groups.el,E.mesh.el),r.preview||h.append(te),h.append(_),r.preview||h.append(b);let j=document.createElement(`div`);j.className=`detail-controls`,j.append(h),o.append(m,j);let P=!1,F=!1,I=null,ne,L=null,R=null,z=null,B=!1,V=.5,H={...Ye},U=null,_e=null,be=``,W=null,xe=null,G=null,K=!1,Se={coincident:!1,edges:!1,chords:!1},q=null,J=0,Ce=()=>{let e=q?.stages??[];I?.setStage(J>0?e[J-1]??null:null)},we=(e,t,n)=>{let r=document.createElement(`button`);return r.type=`button`,r.className=`toggle-chip`+(t?` toggle-chip--on`:``),r.textContent=e,r.addEventListener(`click`,()=>{t=!t,r.classList.toggle(`toggle-chip--on`,t),n(t)}),r},Te=(e,t,n,r)=>{let i=document.createElement(`button`);return i.type=`button`,i.className=`viewtoggle`+(n?` viewtoggle--on`:``),i.title=t,i.setAttribute(`aria-label`,t),i.setAttribute(`aria-pressed`,String(n)),i.appendChild(C(e)),i.addEventListener(`click`,()=>{n=!n,i.classList.toggle(`viewtoggle--on`,n),i.setAttribute(`aria-pressed`,String(n)),r(n)}),i},Y=(e,t,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`k-actiontile`,r.append(C(e));let i=document.createElement(`span`);return i.textContent=t,r.appendChild(i),r.addEventListener(`click`,n),r},Ee=(e,t,n)=>{let r=E[e],i=Y(t,n,t=>{let n=k===e?null:e;ze(n),n&&t.detail===0&&r.el.focus({preventScroll:!0})});return i.id=`map-tool-${e}`,i.setAttribute(`aria-controls`,r.el.id),i.setAttribute(`aria-expanded`,`false`),r.tool=i,i},De=(e,t)=>t===null?e:(e.classList.add(`k-actiontile--unavailable`),e.title=t,e.setAttribute(`aria-disabled`,`true`),e.addEventListener(`click`,e=>{e.stopImmediatePropagation(),D(t)},{capture:!0}),e),Oe=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`topo-disclosure`+(t?` topo-disclosure--open`:``),n.setAttribute(`aria-expanded`,String(t)),n.append(C(`chevron-down`));let r=document.createElement(`span`);return r.textContent=e,n.appendChild(r),n},ke=e=>{if(!e||e.segments.length===0)return`none`;let t=0,n=0;for(let r of e.segments)t+=r.polyline.length,n+=r.length;return`${e.segments.length}|${e.branchPoints.length}|${t}|${n.toFixed(4)}|${e.associations.length}`},X=()=>{if(!_e)return;let e=ke(R);_e.disabled=e===`none`||e===be},Ae=()=>{W&&(W.disabled=!P)};async function je(){if(r.preview)return Me();let l=await t.get(n);if(F)return;if(!l){j.hidden=!0,o.replaceChildren(i(`Map not found.`));return}L=l,a.textContent=L.name||`Map`,a.title=a.textContent,T.setSelectedMap(n);let f=L.map;I=new c(s,f),I.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,I.setTrajectory(f.trajectory??null),I.setMesh(L.mesh??null),I.start(),d.textContent=`${f.ledCount} LEDs · rms ${(L.rmsReprojPx||0).toFixed(1)} px · ${new Date(L.updatedAt).toLocaleDateString()}`,p.append(Te(`grid`,`Grid`,I.showGrid,e=>Pe(`showGrid`,e)),Te(`triad`,`World triad`,I.showTriad,e=>Pe(`showTriad`,e)),Te(`camera-path`,`Camera path`,!1,e=>{I&&(I.showTrajectory=e)})),E.mesh.content.append(ye(n,L.mesh??null,e=>I?.setMesh(e))),U=Ne({mapId:n,map:()=>L.map,topology:()=>R??L?.topology??null,view:()=>I,screenEl:o,stage:m,initial:L.groups??null,onLayout:()=>Ie()}),E.groups.content.append(U.el),v.append(Ee(`xform`,`move`,`Transform`),Ee(`topo`,`tree`,`Topology`),Ee(`groups`,`groups`,`Groups`),Ee(`mesh`,`cube`,`Digital twin`)),x.append(Y(`download`,`Export`,()=>{L&&Fe(L,R??L.topology??null)}),Y(`map-to-device`,`Push`,()=>void ct()));let h=L.map.leds.length===0;x.append(De(Y(`camera`,`Add scan`,()=>e.navigate(`/capture?supplement=${encodeURIComponent(n)}`)),h?`This map has no solved LEDs to register a new scan to.`:null)),se()&&x.append(De(Y(`alert`,`Bundle`,()=>void st()),L.supplementable?null:`A bundle needs the raw capture data, which this map doesn't have (pulled, imported, or captured before it was kept).`)),Z(x,L.imuCalibration?.yawResolved?`Recalibrate`:`Calibrate`,()=>e.navigate(ee(n))),L.topology&&L.topology.segments.length>0&&(R=u(L.topology),I.setTopology(R)),be=ke(L.topology??null),it(),r.topologyOpen?ze(`topo`):r.groupsOpen&&ze(`groups`)}function Me(){if(L=ae(),L===null){j.hidden=!0,o.replaceChildren(i(`Nothing to preview. Open the Maps tab with the device connected.`));return}let t=L.map;I=new c(s,t),I.hintRightInset=()=>p.offsetWidth?p.offsetWidth+8:0,I.setTrajectory(t.trajectory??null),I.start();let n=re.lastPulled()?.info;d.textContent=`${t.ledCount} LEDs`+(n?.mapped===void 0?``:` · ${n.mapped} mapped · ${n.interpolated??0} interpolated`),p.append(Te(`grid`,`Grid`,I.showGrid,e=>Pe(`showGrid`,e)),Te(`triad`,`World triad`,I.showTriad,e=>Pe(`showTriad`,e))),L.topology&&L.topology.segments.length>0&&(R=u(L.topology),I.setTopology(R));let r=document.createElement(`p`);r.className=`detail-preview-note`,r.textContent=`Preview of the map on ${n?.deviceName??`the device`}. It hasn't been saved to your library.`;let a=g({label:`Save to library`,icon:`download`,block:!0,onClick:()=>{a.disabled=!0;let t=T.client;if(!t?.isConnected){D(`No device connected`,{error:!0}),a.disabled=!1;return}re.save(t).then(t=>{D(`Map saved to library`),e.navigate(`/map/${t}`)}).catch(e=>{a.disabled=!1,D(`Couldn't save the map: ${e instanceof Error?e.message:e}`,{error:!0})})}});v.append(Y(`download`,`Export`,()=>{L&&Fe(L,R??null)})),Z(v,`Calibrate`,()=>void ie(t=>e.navigate(t))),j.prepend(i(r,a))}function Z(e,t,n){if(F)return;let r=Y(`camera`,t,n);r.disabled=!0,r.classList.add(`k-fade-disabled`);let i=null,a,o=0;function s(){let t=T.client,n=t?.isConnected&&O(t.welcome)?t:null,s=n?.welcome?.sessionId;if(n===i&&s===a)return;i=n,a=s;let c=++o,l=t=>{t!==void 0&&(r.disabled=t!==`ready`,t===`none`?r.remove():r.parentNode||e.append(r))};if(r.disabled=!0,!n){r.remove();return}let u=N(n);u===void 0&&r.remove(),l(u),w(n).then(e=>{c===o&&l(e)})}let c=T.subscribe(s);ne=()=>{o++,c()},s()}function Pe(e,t){I&&(I[e]=t)}let Fe=async(e,r)=>{let i=(await t.get(n).catch(()=>void 0))?.groups??e.groups??null;Je({name:e.name,map:e.map,topology:r,groups:i})};function Ie(){let e=k?E[k].content.offsetHeight:0;te.style.setProperty(`--detail-panel-content-height`,`${e}px`)}function Le(){y.position(k?E[k].tool:null)}function Re(){for(let[e,t]of[[_,v],[b,x]]){let{scrollLeft:n,scrollWidth:r,clientWidth:i}=e,a=r-i-n,o=t.querySelector(`button`)?.offsetLeft??0;e.toggleAttribute(`data-scroll-left`,n>o+1),e.toggleAttribute(`data-scroll-right`,a>o+1)}}function ze(e){let t=k?E[k]:null,n=e?E[e]:null;t?.el.contains(document.activeElement)&&(n?.tool??t.tool)?.focus({preventScroll:!0}),k=e,e===`xform`&&!Be&&(Qe(),Be=!0);for(let e of Object.values(E)){let t=e===n;e.el.inert=!t,e.el.classList.toggle(`detail-panel--show`,t),e.tool?.classList.toggle(`k-actiontile--on`,t),e.tool?.setAttribute(`aria-expanded`,String(t))}t&&A?.unobserve(t.content),n&&A?.observe(n.content),o.classList.toggle(`detail--groups-open`,e===`groups`),e===`groups`?U?.activate():U?.deactivate(),Ie(),Le(),e===`topo`&&R===null&&at()}let Be=!1;function Q(){P=!0,X(),Ae()}function Ve(e){if(L===null)return;let t=me(L.map,R??void 0,e);L.map=t.map,t.topology&&(R=t.topology),I?.update(L.map),R&&I?.setTopology(R),Q()}function He(e){if(L===null)return;let t=Ue(),n=L.map,r=R??void 0,i=!1;[`x`,`y`,`z`].forEach((a,o)=>{if(!e[o])return;let s=me(n,r,{rot:{axis:a,deg:e[o]},pivot:t});n=s.map,r=s.topology,i=!0}),i&&(L.map=n,r&&(R=r),I?.update(L.map),R&&I?.setTopology(R),Q())}function Ue(){let e=L?ue(L.map):null;return e?e.centroid:[0,0,0]}function We(){if(L===null)return;let e=pe(L.map,R??void 0);L.map=e.map,e.topology&&(R=e.topology),I?.update(L.map),R&&I?.setTopology(R),Q(),D(`Centered on origin`)}function Ge(){if(L===null)return;let e=de(L.map,R??void 0);L.map=e.map,e.topology&&(R=e.topology),I?.update(L.map),R&&I?.setTopology(R),Q(),D(`Scaled to unit box`)}async function Ke(){let e=await t.get(n);e&&(L=e,R=e.topology&&e.topology.segments.length>0?e.topology:null,I?.update(L.map),I?.setTopology(R),P=!1,X(),Ae(),D(`Reverted edits`))}async function qe(){L===null||!P||(await t.setMap(n,L.map,R??void 0),P=!1,Ae(),be=ke(R),X(),D(`Transform saved`))}function Qe(){let e=(e,t,n)=>{let r=document.createElement(`div`);r.className=`xform-row`;let i=document.createElement(`span`);i.className=`xform-label`,i.textContent=e;let a=document.createElement(`div`);a.className=`xform-fields`;let o=[];for(let e of[`X`,`Y`,`Z`]){let n=document.createElement(`label`);n.className=`xform-field`;let r=document.createElement(`span`);r.textContent=e;let i=document.createElement(`input`);i.type=`number`,i.step=`any`,i.inputMode=`decimal`,i.value=String(t),n.append(r,i),a.append(n),o.push(i)}let s=g({label:`Apply`,onClick:()=>{n(o.map(e=>parseFloat(e.value)||t)),o.forEach(e=>e.value=String(t))}});return r.append(i,a,s),r},t=e(`Move`,0,e=>Ve({translate:e})),n=e(`Rotate`,0,e=>He(e)),r=e(`Scale`,1,e=>Ve({scale:e,pivot:Ue()}));W=Y(`save`,`Save`,()=>void qe());let i=document.createElement(`div`);i.className=`xform-tools`,i.append(Y(`center`,`Center`,We),Y(`autoscale`,`Autoscale`,Ge),Y(`reset`,`Reset`,()=>void Ke()),W),E.xform.content.append(t,n,r,i),Ae()}let $e=document.createElement(`div`);$e.className=`topo-summary metric`;let et=document.createElement(`div`);et.className=`topo-progress`,et.style.display=`none`;let $=document.createElement(`div`);$.className=`topo-debug-summary metric`;let tt=document.createElement(`div`);tt.className=`topo-debug-hint`,tt.style.display=`none`,tt.textContent=`Coincident LEDs create a false bridge — re-solve or nudge them, or edit the topology manually.`;let nt=document.createElement(`div`);nt.className=`topo-debug-list metric`;function rt(){if(!K){$.textContent=``,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}if(q===null){$.textContent=`Diagnostics on — extracting…`,$.classList.remove(`topo-debug-summary--warn`),tt.style.display=`none`,nt.innerHTML=``;return}let e=q;$.textContent=ve(e),$.classList.toggle(`topo-debug-summary--warn`,e.coincident.length>0),tt.style.display=e.coincident.length>0?``:`none`,nt.innerHTML=``;let t=[...e.coincident].sort((e,t)=>e.dist-t.dist).slice(0,8);for(let e of t){let t=document.createElement(`div`);t.className=`topo-debug-pair`,t.textContent=`● coincident pair · ${ge(e.dist)}`,nt.append(t)}if(e.coincident.length>t.length){let n=document.createElement(`div`);n.className=`topo-debug-pair topo-debug-pair--more`,n.textContent=`…and ${e.coincident.length-t.length} more`,nt.append(n)}}function it(){let e=E.topo.content,t=document.createElement(`div`);t.className=`topo-head`,t.textContent=`Topology`,e.append(t,$e);let n=l({label:`Cleanup`,min:0,max:1,step:.02,value:V,format:e=>e<.05?`light`:e>.95?`max`:e.toFixed(2),onInput:e=>{V=e,at()}});e.append(n.el),xe=n.el,G=n.input;let r=Oe(`Fine-tune`,B),i=document.createElement(`div`);i.className=`topo-fine`,i.style.display=B?``:`none`;let a=()=>{xe?.classList.toggle(`k-slider--disabled`,B),G&&(G.disabled=B)};a(),r.addEventListener(`click`,()=>{B=!B,i.style.display=B?``:`none`,r.classList.toggle(`topo-disclosure--open`,B),r.setAttribute(`aria-expanded`,String(B)),a()});let o=(e,t,n,r,a)=>{i.append(l({label:t,min:n,max:r,step:a,value:H[e],format:e=>a>=1?String(Math.round(e)):e.toFixed(1),onInput:t=>{H[e]=t,at(!0)}}).el)};o(`radiusFactor`,`neighbour radius`,1.2,8,.2),o(`pruneFactor`,`prune spurs`,0,8,.5),o(`loopFactor`,`close loops`,0,4,.2),o(`simplifyFrac`,`simplify`,0,2,.1),o(`maxPolyline`,`max verts/segment`,4,128,4),o(`relaxIterations`,`tube relax`,0,20,1),e.append(r,i,et);let s=Oe(`Debug`,!1),c=!1,u=document.createElement(`div`);u.className=`topo-fine topo-debug`,u.style.display=`none`,s.addEventListener(`click`,()=>{c=!c,u.style.display=c?``:`none`,s.classList.toggle(`topo-disclosure--open`,c),s.setAttribute(`aria-expanded`,String(c))});let d=document.createElement(`div`);d.className=`topo-debug-layers`;let f=(e,t)=>we(e,!1,e=>{Se[t]=e,I?.setDebugOverlay(q,Se)});d.append(f(`Flag coincident LEDs`,`coincident`),f(`Show graph edges`,`edges`),f(`Highlight loop-chords`,`chords`));let p=[`k-NN graph`,`MST forest`,`loop chords`,`prune + retrace`,`segments`,`merge junctions`,`dissolve (final)`],m=e=>e===0?`off`:q?.stages[e-1]?.name??p[e-1]??`stage ${e}`,h=l({label:`Stage`,min:0,max:p.length,step:1,value:J,format:m,onInput:e=>{J=e,Ce()}});h.el.classList.add(`topo-debug-stage`);let _=()=>{d.classList.toggle(`topo-debug-layers--off`,!K),h.el.classList.toggle(`topo-debug-layers--off`,!K)};_();let v=we(`Diagnostics`,K,e=>{K=e,_(),e?at():(q=null,J=0,h.input.value=`0`,h.setValueText(m(0)),I?.setStage(null),I?.setDebugOverlay(null,Se),rt())});u.append(v,d,h.el,$,tt,nt),e.append(s,u),rt(),_e=g({label:`Save`,icon:`save`,onClick:()=>void ot()});let y=document.createElement(`div`);y.className=`topo-btns`,y.append(_e),e.append(y),X()}async function at(e=!1){if(L===null||I===null)return;let t=L.map,n=e||B?{...H}:Xe(V,H);K&&(n.debug=!0),z?.abort();let r=new AbortController;z=r;let i=window.setTimeout(()=>{z===r&&(et.style.display=``)},300);try{let e=await S(t,n,{signal:r.signal,onProgress:e=>et.textContent=`Extracting… ${Math.round(e*100)}%`});if(r.signal.aborted)return;e.mapId=t.mapId,R=u(e),I.setTopology(R),q=K?e.debug??null:null,I.setDebugOverlay(q,Se),Ce(),rt(),X();let i=e.segments.reduce((e,t)=>e+t.polyline.length,0),a=e.segments.reduce((e,t)=>e+t.length,0);$e.textContent=`${e.branchPoints.length} junc · ${e.segments.length} seg · ${i} verts · ${a.toFixed(2)} m · ${e.associations.length}/${t.leds.length} LEDs`}catch(e){e instanceof DOMException&&e.name===`AbortError`||D(`Topology failed: ${e instanceof Error?e.message:e}`,{error:!0})}finally{z===r&&(z=null,clearTimeout(i),et.style.display=`none`)}}async function ot(){if(R===null||R.segments.length===0){D(`No topology to save`,{error:!0});return}await t.setTopology(n,R),L&&(L.topology=R),be=ke(R),X(),D(`Topology saved`)}async function st(){if(!L)return;let e=await t.getObservations(n);if(!e){D(`This map kept no capture data`,{error:!0});return}let r=ce({name:L.name,map:L.map},e,{id:crypto.randomUUID(),createdAt:new Date().toISOString(),app:{version:f.version??null,gitCommit:f.gitCommit,gitDirty:f.gitDirty},solver:{version:null,wasmSha256:null},device:oe()}),i=await le.save(r);D(i?`Capture bundle saved (${i.outcome}) — Settings ▸ Debugging to export or share`:`Couldn't save the capture bundle`,i?{}:{error:!0})}async function ct(){let e=T.client;if(e===null||!e.isConnected){D(`No device connected`,{error:!0}),he();return}if(L!==null)try{await e.submitMap(L.map),R&&R.segments.length>0&&await e.submitTopology(R);let r=(await t.get(n))?.groups??null,i=fe();r&&r.groups.length>0&&i.supported(e)?(await i.send(e,{...r,mapId:L.map.mapId},L.map.ledCount),D(`Sent to device with ${r.groups.length} LED group${r.groups.length===1?``:`s`}`)):D(`Sent to device`)}catch(e){D(`Send failed: ${e instanceof Error?e.message:e}`,{error:!0})}}return{el:o,title:a,details:j,onMount:()=>{A=new ResizeObserver(()=>{Re(),k&&(Ie(),Le())}),A.observe(_),A.observe(v),r.preview||(A.observe(b),A.observe(x)),je()},onUnmount:()=>{F=!0,A?.disconnect(),ne?.(),z?.abort(),U?.dispose(),I?.stop(),I=null}}}export{Qe as MapDetailScreen};