const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-3uHqHvDv.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-BhGFLqB-.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$s as t,Bc as n,D as r,E as i,Fl as a,Hl as o,Js as s,Xs as c,Zs as l,_u as u,ac as d,ai as f,cc as ee,dc as te,ec as p,fc as m,gc as h,gu as g,hc as _,ic as ne,jl as v,js as re,kl as y,nc as b,oc as ie,pc as ae,pu as x,ql as oe,qs as se,sc as ce,zl as S}from"./app-startup-3uHqHvDv.js";import{t as le}from"./power.css-B95FOfg4.js";import{i as ue,n as C,r as de,t as w}from"./groupWrite-Bgfh4NCB.js";var T=!1;function fe(){if(T||typeof document>`u`)return;T=!0;let e=document.createElement(`style`);e.textContent=E,document.head.appendChild(e)}var E=`
.sc-card {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-4);
  margin: var(--sp-3) 0;
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface-2);
}
.sc-card-text { display: flex; flex-direction: column; gap: var(--sp-1); min-width: 0; }
.sc-cap { font-size: var(--f-caption); color: var(--text-dim); text-transform: uppercase; letter-spacing: 0.04em; }
.sc-title { font-size: var(--f-title); font-weight: 600; }
.sc-detail { font-size: var(--f-caption); color: var(--text-dim); overflow-wrap: anywhere; }

.sc-status {
  font-size: var(--f-caption);
  color: var(--text-dim);
  padding: var(--sp-3) var(--sp-4);
  border-radius: var(--r-card);
  background: var(--surface-2);
}
/* The lamp is away mid-flow: a quiet status line, never a blocking overlay. */
.sc-stepline { display: flex; flex-direction: column; gap: var(--sp-2); }
.sc-reconnect {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--f-caption);
  color: var(--text);
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface-2);
}
.sc-reconnect-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--warn, var(--accent));
  animation: sc-reconnect-pulse 1.4s ease-in-out infinite;
}
@keyframes sc-reconnect-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
@media (prefers-reduced-motion: reduce) { .sc-reconnect-dot { animation: none; } }
.sc-status[data-warn="true"] { color: var(--text); border: 1px solid var(--warn, var(--accent)); }
.sc-rule {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface);
}
.sc-rule[data-enabled="false"] .pw-tile-name, .sc-rule[data-enabled="false"] .pw-tile-hint { opacity: 0.55; }
.sc-rule-open {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  text-align: left;
  background: none;
  border: 0;
  padding: var(--sp-1) 0;
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.sc-rule .k-switch { flex: 0 0 auto; }
.sc-time-input {
  font: inherit;
  font-size: 2.25rem;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface);
  color: var(--text);
  color-scheme: inherit;
  width: 100%;
  box-sizing: border-box;
}
.sc-days {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: var(--sp-2);
}
.sc-day {
  min-height: 44px;
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.sc-day[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-quiet); }
.sc-review-row { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4); }
.sc-review-row .pw-tile-text { flex: 1 1 auto; }
.sc-review-row .k-btn { flex: 0 0 auto; }
.sc-danger { padding-top: var(--sp-4); }
.sc-loc {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  padding: var(--sp-4);
  border: 1px solid var(--accent);
  border-radius: var(--r-card);
  background: var(--accent-quiet);
}
.sc-loc ul { margin: 0; padding-left: 1.25rem; display: flex; flex-direction: column; gap: var(--sp-1); }
@media (max-width: 520px) {
  .sc-review-row { flex-direction: column; align-items: stretch; }
  .sc-review-row .k-btn, .sc-danger .k-btn, .sc-card .k-btn { width: 100%; justify-content: center; }
}
`;async function D(e,t,n,r=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let i=e.meshState?.node??0,a=await f.get((e.meshState?.meshId??0)>>>0);if(!a||!i)return t;let o=a.members.filter(e=>e.node!==i&&e.label!==`Splanc bridge`&&!a.revoked.includes(e.keyHash)),s=t??new w;t||s.add({members:[]},i);for(let e of o)s.has(e.node)||s.miss(e.node,e.label);for(let e of o){if(!e.deviceId)continue;let t=s.rows().find(t=>t.node===e.node);t?.missed?await x.record(g(e.deviceId,n,r)):t?.ok&&await x.drop(e.deviceId,u(e.deviceId,n))}return!t&&s.allOk?null:s}catch{return t}}var O=!1;function pe(){if(O||typeof document>`u`)return;O=!0;let e=document.createElement(`style`);e.textContent=k,document.head.appendChild(e)}var k=`
.lp-builder { display: flex; flex-direction: column; gap: var(--sp-4); }
.lp-sheet .lp-builder { padding-bottom: var(--sp-2); }

.lp-store {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  padding: var(--sp-4);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface-2);
}
.lp-store-bar {
  position: relative;
  height: 10px;
  border-radius: 5px;
  background: var(--surface);
  border: 1px solid var(--border);
  overflow: hidden;
}
.lp-store-used, .lp-store-add { position: absolute; top: 0; bottom: 0; }
.lp-store-used { left: 0; background: var(--accent); }
.lp-store-add { background: repeating-linear-gradient(135deg, var(--accent) 0 4px, transparent 4px 8px); opacity: 0.7; }
.lp-store-add[data-over="true"], .lp-store-plan[data-over="true"] { color: var(--danger, #e5484d); }
.lp-store-add[data-over="true"] { background: var(--danger, #e5484d); }

.lp-entry { gap: var(--sp-3); }
.lp-entry-num {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: var(--f-caption);
  font-weight: 600;
  background: var(--surface-2);
  border: 1px solid var(--border);
}
.lp-entry[data-state="library"] .lp-entry-num { border-style: dashed; }
.lp-entry[data-state="missing"] { border-color: var(--warn, var(--accent)); }

.lp-timeline-wrap { display: flex; flex-direction: column; gap: var(--sp-1); }
.lp-timeline {
  position: relative;
  height: 44px;
  border-radius: var(--r-ctrl);
  background: var(--surface-2);
  border: 1px solid var(--border);
  overflow: hidden;
}
.lp-seg {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  overflow: hidden;
  border-right: 1px solid var(--surface);
  color: var(--text);
}
.lp-seg[data-i="0"] { background: color-mix(in srgb, var(--accent) 45%, transparent); }
.lp-seg[data-i="1"] { background: color-mix(in srgb, var(--accent) 25%, transparent); }
.lp-seg[data-i="2"] { background: color-mix(in srgb, var(--accent) 35%, transparent); }
.lp-seg[data-i="3"] { background: color-mix(in srgb, var(--accent) 15%, transparent); }
.lp-seg-fade {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  background: linear-gradient(90deg, var(--surface-2), transparent);
}
.lp-seg-label {
  position: relative;
  padding: 0 var(--sp-2);
  font-size: var(--f-caption);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lp-scale { display: flex; justify-content: space-between; font-size: var(--f-caption); color: var(--text-dim); }

.lp-entry-sheet { display: flex; flex-direction: column; gap: var(--sp-4); }
.lp-sheet-stack { display: flex; flex-direction: column; gap: var(--sp-3); padding-top: var(--sp-2); }

.lp-members { gap: var(--sp-2); }
.lp-member {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface);
}
.lp-member[data-ok="false"] { border-color: var(--danger, #e5484d); }

.lp-loop-row { display: flex; align-items: center; gap: var(--sp-4); }
.lp-loop-row .pw-tile { flex: 1 1 auto; }
.lp-group {
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--accent);
  border-radius: var(--r-card);
  background: var(--accent-quiet);
  font-size: var(--f-caption);
}
.sc-head-actions { display: flex; flex-wrap: wrap; gap: var(--sp-3); }

/* Kiosk setup (kioskSetup.ts) */
.ks-help { display: flex; flex-direction: column; gap: var(--sp-3); }
.ks-help p, .ks-help ol, .ks-help ul { margin: 0; }
.ks-help ol, .ks-help ul { padding-inline-start: var(--sp-5); display: flex; flex-direction: column; gap: var(--sp-2); }
.ks-switch-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: var(--sp-1); }
.ks-summary {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: var(--surface);
}
.ks-summary dt { font-weight: 600; margin-top: var(--sp-2); }
.ks-summary dt:first-child { margin-top: 0; }
.ks-summary dd { margin: 0; color: var(--text-dim); }
.ks-group { border-color: var(--accent); background: var(--accent-quiet); }
.ks-qr-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-4);
  border: 1px solid var(--border);
  border-radius: var(--r-card);
  background: #fff;
  color: #111;
  text-align: center;
}
.ks-qr-card .pw-tile-hint { color: #555; }
.ks-qr-head { font-size: var(--f-title); font-weight: 700; }
.ks-qr { width: min(72vw, 300px); aspect-ratio: 1; }
.ks-qr .qr-svg, .ks-qr svg { display: block; width: 100%; height: 100%; }
.ks-qr-label { font-weight: 600; }
.ks-actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--sp-3); }
.ks-actions .k-btn { justify-content: center; }
.ks-rotate { display: flex; flex-direction: column; gap: var(--sp-3); margin-top: var(--sp-4); }
@media (max-width: 520px) {
  .lp-loop-row { flex-direction: column; align-items: stretch; }
  .lp-loop-row .k-btn, .sc-head-actions .k-btn { width: 100%; justify-content: center; }
}
`,me=e({DURATIONS:()=>j,LoopBuilder:()=>z,durationIndex:()=>P,loopCompile:()=>L,loopLibrary:()=>R,loopScenes:()=>he,memberList:()=>B,openLoopBuilderSheet:()=>V,setLoopCompiler:()=>I,storePlan:()=>_e});async function he(){let{sceneStore:e}=await y(async()=>{let{sceneStore:e}=await import(`./app-startup-3uHqHvDv.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var A=[`effects`,`timing`,`order`,`review`],j=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],M=60,N=32;function ge(e){let t=e.trim();for(;new TextEncoder().encode(t).length>N;)t=[...t].slice(0,-1).join(``);return t}function P(e){let t=0;for(let[n,r]of j.entries())Math.abs(r-e)<Math.abs(j[t]-e)&&(t=n);return t}function _e(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var F=null;function I(e){F=e}async function L(e){return F?F(e):{ok:!1}}async function R(){let{effectStore:e}=await y(async()=>{let{effectStore:e}=await import(`./app-startup-3uHqHvDv.js`).then(e=>e.Cn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function z(e){le(),fe(),pe();let u=e.client,f=document.createElement(`div`);f.className=`lp-builder`;let g=e.loop!==null,y=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:ie(ee(e.usedIds.map(e=>({id:e})))),x=y.entries[0]?.durationS??300,T=`effects`,E=null,O=new Map,k=new Map,me=()=>(u.welcome?.features??[]).includes(re),N=!1,F=``,I=!1,z=null,V=!1,ve=!1,H=ue(u),ye=e=>E?.effects.find(t=>t.effectId===e)?.name||O.get(e)?.name||e,U=e=>E?.effects.some(t=>t.effectId===e)??!1,be=e=>k.get(e)?.name||e,W=e=>e.sceneId?`Scene ${be(e.sceneId)}`:ye(e.effectId),G=()=>_e(y.entries,E??{effects:[],capacity:16},O);function K(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function q(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${g?`Editing a loop`:`New loop`} · step ${A.indexOf(T)+1} of ${A.length}`,e}function J(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function Y(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(v({label:n,variant:`quiet`,disabled:N,onClick:t})),e&&r.append(e),r}function xe(e){T=e,F=``,$(),f.scrollIntoView?.({block:`start`})}function X(e=`Next`,t=!1){return v({label:e,variant:`primary`,disabled:N||t,onClick:()=>xe(A[A.indexOf(T)+1]??`review`)})}function Z(){let t=A.indexOf(T);t<=0?e.onDone(null):xe(A[t-1])}function Se(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=H.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=E?.capacity||16,i=E?.effects.length??0,a=G(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,ae(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=E===null?`Reading the lamp's effect store…`:ae(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Ce(e,t){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile lp-entry`;let i=document.createElement(`span`);i.className=`lp-entry-num`,i.textContent=String(t+1);let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=W(e);let s=document.createElement(`span`);s.className=`pw-tile-hint`;let l=e.sceneId?`Each lamp shows its own part of the scene`:U(e.effectId)?`Stored on the lamp`:O.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,u=[];return e.durationS!==x&&u.push(`plays ${c(e.durationS)}`),e.crossfadeMs>0&&u.push(`${n(e.crossfadeMs)} fade in`),e.keypoint&&u.push(`look “${e.keypoint}”`),e.brightness>0&&u.push(`${Math.round(e.brightness*100)}%`),s.textContent=[l,...u].join(` · `),a.append(o,s),r.dataset.state=e.sceneId?`scene`:U(e.effectId)?`stored`:O.has(e.effectId)?`library`:`missing`,r.append(i,a),r.addEventListener(`click`,()=>je(t)),r}function we(){let e=[q(),...K(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Se()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,y.entries.forEach((e,n)=>t.append(Ce(e,n))),y.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=y.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(v({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:N||n||!E,onClick:()=>Ne()}),v({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>Fe()})),me()&&r.append(v({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>Pe()})),e.push(r),n&&e.push(J(`A loop holds up to 16 effects.`));let i=G();return i.missing.length>0&&e.push(J(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(Y(X(`Next`,y.entries.length===0||!i.fits),Z,g?`Cancel`:`Back`)),e}function Te(){let e=[q(),...K(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let r=ne(Math.min(...y.entries.map(e=>e.durationS),x)),i=o({label:`Each effect plays for`,min:0,max:j.length-1,step:1,value:P(x),format:e=>c(j[e]??300),onInput:e=>{let t=j[e]??300;for(let e of y.entries)e.durationS===x&&(e.durationS=t);x=t},onChange:()=>$()}),s=Math.round(l(y,{crossfadeMs:0})/1e3),u=o({label:`Crossfade`,min:1,max:M,step:1,value:Math.max(1,Math.min(M,s)),format:e=>n(e*1e3),onInput:e=>{y.crossfadeMs=Math.round(e)*1e3,d.input.value=String(Math.round(e))},onChange:()=>$()}),d=a({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(s),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(y.crossfadeMs=t*1e3)}});d.input.inputMode=`numeric`,d.input.addEventListener(`change`,()=>$()),t.append(i.el,u.el,d.el),e.push(t);let f=h({...y,name:y.name||`x`});return f&&/crossfade/.test(f)&&e.push(J(`${f} (at most ${n(r)} here).`,!0)),e.push(Y(X(`Next`,!!f),Z)),e}function Ee(){let e=[q(),...K(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!y.shuffle,()=>y.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,y.shuffle,()=>y.shuffle=!0)),e.push(n,Y(X(),Z)),e}function De(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${y.entries.map(e=>`${W(e)} ${c(e.durationS)}`).join(`, `)}`);for(let t of _(y)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?W(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${c(s(y))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Oe(){let e=[q(),...K(g?`Check and save the loop`:`Name and save the loop`)],t=a({label:`Name`,value:y.name,placeholder:`e.g. Evening`,onInput:e=>{y.name=se(e),r.disabled=N||!y.name}});t.input.maxLength=24,e.push(t.el,J(p(y)),De()),H.kind===`mesh`&&e.push(J(`Saved on ${de(H)}: every fixture plays it in step.`));let n=G();n.ids.length>0&&e.push(J(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${H.kind===`mesh`?`s`:``}.`)),F&&e.push(J(F,I));let r=v({label:N?`Saving…`:`Save loop`,variant:`primary`,disabled:N||!y.name||!n.fits,onClick:()=>void ze(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(v({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:N||!y.name||!n.fits,onClick:()=>void ze(!0)})),V&&i.append(v({label:`Stop`,variant:`quiet`,disabled:N,onClick:()=>void Be()})),e.push(i,Y(r,Z)),g){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(v({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:N,onClick:()=>void Ve()})),e.push(t)}return e}function ke(){return[...K(`Saving the loop…`),J(F||`Working…`)]}function Ae(){let t=z,n=[...K(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(B(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(v({label:`Done`,variant:`primary`,onClick:()=>e.onDone(y)})),n.push(r),n}function je(e){let t=y.entries[e];if(!t)return;let r=S(W(t),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=y.entries.indexOf(t);r.body.replaceChildren();let u=t.durationS!==x,d=o({label:`Plays for`,min:0,max:j.length-1,step:1,value:P(t.durationS),format:e=>`${c(j[e]??x)}${(j[e]??x)===x?` (like the others)`:``}`,onInput:e=>t.durationS=j[e]??x}),f=Math.round(t.crossfadeMs/1e3),ee=o({label:`Fades in over`,min:0,max:M,step:1,value:Math.min(M,f),format:e=>e===0?`The loop's (${n(l(y,{crossfadeMs:0}))})`:n(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),te=o({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),p=document.createElement(`div`);p.className=`pw-summary`,p.append(d.el,ee.el,te.el),r.body.append(p),u&&r.body.append(J(`Plays longer or shorter than the others (${c(x)}).`));let m=document.createElement(`div`);m.className=`pw-section-title`,m.textContent=`Saved look`;let h=document.createElement(`div`);h.className=`pw-list`;let g=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{t.keypoint=n,a()}),r};if(h.append(g(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=U(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,h.append(e)}else{for(let e of i)h.append(g(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,h.append(e)}}t.sceneId||r.body.append(m,h);let _=document.createElement(`div`);_.className=`pw-actions`,_.append(v({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),v({label:`Play later`,variant:`quiet`,disabled:e>=y.entries.length-1,onClick:()=>s(e,1)}));let ne=v({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{y.entries.splice(y.entries.indexOf(t),1),r.close()}}),re=v({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),b=document.createElement(`div`);b.className=`lp-sheet-stack`,b.append(_,re,ne),r.body.append(b)},s=(e,t)=>{let n=e+t;if(n<0||n>=y.entries.length)return;let[r]=y.entries.splice(e,1);y.entries.splice(n,0,r),a()};a(),!t.sceneId&&U(t.effectId)&&u.listKeypoints&&u.listKeypoints(0,t.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function Me(e,t,n){let r=S(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{y.entries.push(d(e.id,x)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Ne(){Me(`Add from the lamp`,(E?.effects??[]).map(e=>({id:e.effectId,name:e.name||O.get(e.effectId)?.name||e.effectId,hint:y.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Pe(){let e=S(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of k.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{y.entries.push(ce(n.id,x)),e.close()}),t.append(r)}if(k.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Fe(){let e=G();Me(`Add from your library`,[...O.values()].filter(e=>!U(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>H.kind===`mesh`&&typeof u.meshSend==`function`;async function Ie(t){let n=G().ids,r=e.compile??L;for(let[e,i]of n.entries()){let a=O.get(i);F=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let o=await r(a.source);if(!o.ok||!o.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let s=ge(a.name);if(Q()&&u.meshStoreEffect){let{mesh:e}=await u.meshStoreEffect(i,s,o.bytecode);t?.add(e,u.meshState?.node??0)}else await u.storeEffect(i,s,o.bytecode)}n.length>0&&(E=i(await u.listStoredEffects()))}async function Le(e){if(F=`Writing the loop…`,$(),Q()){let t=h(y);if(t)throw Error(t);for(let t of m(y,1))await C(u,{type:`set_loop`,...t},e)}else await te(u,y,8)}async function Re(e){F=`Starting it…`,$();let n=t(`play`,{loopId:y.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await C(u,{type:`loop_control`,...n},e);else{let e=b((await u.loopControl(n)).result);if(e)throw Error(e)}V=!0}async function ze(t){if(N)return;y.name=se(y.name);let n=h(y);if(n){F=n,I=!0,$();return}N=!0,I=!1,T=`saving`;let i=Q()?new w:null;try{await Ie(i),await Le(i),t&&await Re(i);let n=await D(u,i,{item:`loop`,itemId:y.id,name:y.name});N=!1,n?(z=n,xe(`result`)):e.onDone(y)}catch(e){N=!1,F=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,I=!0,T=`review`,$()}}async function Be(){N=!0,$();try{let e=t(`stop`);Q()?await C(u,{type:`loop_control`,...e},new w):await u.loopControl(e),V=!1,F=`Stopped. The lamp stays on the effect it was showing.`,I=!1}catch(e){F=`Couldn't stop it: ${r(e)}`,I=!0}finally{N=!1,$()}}async function Ve(){if(await oe({title:`Delete this loop?`,message:`“${y.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){N=!0,$();try{let t=Q()?new w:null;if(t)await C(u,{type:`delete_loop`,id:y.id},t);else{let e=await u.deleteLoop({id:y.id}),t=b(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await D(u,t,{item:`loop`,itemId:y.id,name:y.name,deleted:!0}),N=!1,e.onDone(null)}catch(e){N=!1,F=`Couldn't delete it: ${r(e)}`,I=!0,$()}}}function $(){if(ve)return;let e;switch(T){case`timing`:e=Te();break;case`order`:e=Ee();break;case`review`:e=Oe();break;case`saving`:e=ke();break;case`result`:e=Ae();break;default:e=we()}f.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,a]=await Promise.all([u.listStoredEffects().then(i).catch(()=>i({effects:[],capacity:16})),(e.library??R)().catch(()=>[]),u.getLoops(0).catch(()=>null),me()?(e.scenes??he)().catch(()=>[]):Promise.resolve([])]);E=t;for(let e of a)k.set(e.id,e);for(let e of n)O.set(e.id,e);V=g&&r?.now.loopId===y.id,$()})(),{el:f,destroy:()=>{ve=!0}}}function B(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function V(e){let t=!1,n=S(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=z({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{B as a,D as c,R as i,fe as l,me as n,V as o,L as r,pe as s,z as t};