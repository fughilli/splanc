const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-BjOeDaTH.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-BUkzAVha.js","./app-startup-BRgToX0P.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Al as t,Bs as n,E as r,Es as i,Gs as a,Is as o,Jc as s,Js as c,Kc as l,Ls as u,Ms as ee,Nl as d,Os as f,Pl as p,Ps as m,Qc as h,Rs as te,T as g,Ts as _,Us as ne,Ws as v,al as y,js as re,ks as ie,ls as ae,nl as b,qs as oe,ti as x,ul as se,vc as S,zs as ce}from"./app-startup-BjOeDaTH.js";import{t as le}from"./power.css-B95FOfg4.js";import{i as ue,n as C,r as de,t as w}from"./groupWrite-CZsEYgme.js";var T=!1;function fe(){if(T||typeof document>`u`)return;T=!0;let e=document.createElement(`style`);e.textContent=E,document.head.appendChild(e)}var E=`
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
`;async function D(e,n,r,i=Date.now()){if(n?.error||!n&&!e.meshAll)return n;try{let a=e.meshState?.node??0,o=await x.get((e.meshState?.meshId??0)>>>0);if(!o||!a)return n;let s=o.members.filter(e=>e.node!==a&&e.label!==`Splanc bridge`&&!o.revoked.includes(e.keyHash)),c=n??new w;n||c.add({members:[]},a);for(let e of s)c.has(e.node)||c.miss(e.node,e.label);for(let e of s){if(!e.deviceId)continue;let n=c.rows().find(t=>t.node===e.node);n?.missed?await t.record(d(e.deviceId,r,i)):n?.ok&&await t.drop(e.deviceId,p(e.deviceId,r))}return!n&&c.allOk?null:c}catch{return n}}var O=!1;function pe(){if(O||typeof document>`u`)return;O=!0;let e=document.createElement(`style`);e.textContent=k,document.head.appendChild(e)}var k=`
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
`,me=e({DURATIONS:()=>j,LoopBuilder:()=>z,durationIndex:()=>P,loopCompile:()=>L,loopLibrary:()=>R,loopScenes:()=>he,memberList:()=>B,openLoopBuilderSheet:()=>V,setLoopCompiler:()=>I,storePlan:()=>_e});async function he(){let{sceneStore:e}=await l(async()=>{let{sceneStore:e}=await import(`./app-startup-BjOeDaTH.js`).then(e=>e.St);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var A=[`effects`,`timing`,`order`,`review`],j=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],M=60,N=32;function ge(e){let t=e.trim();for(;new TextEncoder().encode(t).length>N;)t=[...t].slice(0,-1).join(``);return t}function P(e){let t=0;for(let[n,r]of j.entries())Math.abs(r-e)<Math.abs(j[t]-e)&&(t=n);return t}function _e(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var F=null;function I(e){F=e}async function L(e){return F?F(e):{ok:!1}}async function R(){let{effectStore:e}=await l(async()=>{let{effectStore:e}=await import(`./app-startup-BjOeDaTH.js`).then(e=>e.gn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function z(e){le(),fe(),pe();let t=e.client,l=document.createElement(`div`);l.className=`lp-builder`;let d=e.loop!==null,p=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:te(n(e.usedIds.map(e=>({id:e})))),x=p.entries[0]?.durationS??300,T=`effects`,E=null,O=new Map,k=new Map,me=()=>(t.welcome?.features??[]).includes(ae),N=!1,F=``,I=!1,z=null,V=!1,ve=!1,H=ue(t),ye=e=>E?.effects.find(t=>t.effectId===e)?.name||O.get(e)?.name||e,U=e=>E?.effects.some(t=>t.effectId===e)??!1,be=e=>k.get(e)?.name||e,W=e=>e.sceneId?`Scene ${be(e.sceneId)}`:ye(e.effectId),G=()=>_e(p.entries,E??{effects:[],capacity:16},O);function K(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function q(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${d?`Editing a loop`:`New loop`} · step ${A.indexOf(T)+1} of ${A.length}`,e}function J(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function Y(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(s({label:n,variant:`quiet`,disabled:N,onClick:t})),e&&r.append(e),r}function xe(e){T=e,F=``,$(),l.scrollIntoView?.({block:`start`})}function X(e=`Next`,t=!1){return s({label:e,variant:`primary`,disabled:N||t,onClick:()=>xe(A[A.indexOf(T)+1]??`review`)})}function Z(){let t=A.indexOf(T);t<=0?e.onDone(null):xe(A[t-1])}function Se(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=H.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=E?.capacity||16,i=E?.effects.length??0,o=G(),s=document.createElement(`span`);s.className=`lp-store-used`,s.style.width=`${Math.min(100,i/r*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!o.fits),c.style.left=`${Math.min(100,i/r*100)}%`,c.style.width=`${Math.min(100-i/r*100,o.ids.length/r*100)}%`,n.append(s,c),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,a(i,r));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=E===null?`Reading the lamp's effect store…`:a(i,r);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,l,u),o.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!o.fits),t.textContent=o.fits?`Saving stores ${o.ids.length} more (${o.free-o.ids.length} left after).`:`This loop needs ${o.ids.length} more places, and only ${o.free} ${o.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Ce(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=W(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:U(e.effectId)?`Stored on the lamp`:O.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==x&&c.push(`plays ${f(e.durationS)}`),e.crossfadeMs>0&&c.push(`${S(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:U(e.effectId)?`stored`:O.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>je(t)),n}function we(){let e=[q(),...K(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Se()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,p.entries.forEach((e,n)=>t.append(Ce(e,n))),p.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=p.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(s({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:N||n||!E,onClick:()=>Ne()}),s({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>Fe()})),me()&&r.append(s({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>Pe()})),e.push(r),n&&e.push(J(`A loop holds up to 16 effects.`));let i=G();return i.missing.length>0&&e.push(J(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(Y(X(`Next`,p.entries.length===0||!i.fits),Z,d?`Cancel`:`Back`)),e}function Te(){let e=[q(),...K(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=o(Math.min(...p.entries.map(e=>e.durationS),x)),r=y({label:`Each effect plays for`,min:0,max:j.length-1,step:1,value:P(x),format:e=>f(j[e]??300),onInput:e=>{let t=j[e]??300;for(let e of p.entries)e.durationS===x&&(e.durationS=t);x=t},onChange:()=>$()}),i=Math.round(ie(p,{crossfadeMs:0})/1e3),a=y({label:`Crossfade`,min:1,max:M,step:1,value:Math.max(1,Math.min(M,i)),format:e=>S(e*1e3),onInput:e=>{p.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=h({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(p.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),t.append(r.el,a.el,s.el),e.push(t);let l=c({...p,name:p.name||`x`});return l&&/crossfade/.test(l)&&e.push(J(`${l} (at most ${S(n)} here).`,!0)),e.push(Y(X(`Next`,!!l),Z)),e}function Ee(){let e=[q(),...K(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!p.shuffle,()=>p.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,p.shuffle,()=>p.shuffle=!0)),e.push(n,Y(X(),Z)),e}function De(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${p.entries.map(e=>`${W(e)} ${f(e.durationS)}`).join(`, `)}`);for(let t of oe(p)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?W(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${f(i(p))}, then round again`,t.append(n,r);let a=document.createElement(`div`);return a.className=`lp-timeline-wrap`,a.append(e,t),a}function Oe(){let e=[q(),...K(d?`Check and save the loop`:`Name and save the loop`)],t=h({label:`Name`,value:p.name,placeholder:`e.g. Evening`,onInput:e=>{p.name=_(e),r.disabled=N||!p.name}});t.input.maxLength=24,e.push(t.el,J(ee(p)),De()),H.kind===`mesh`&&e.push(J(`Saved on ${de(H)}: every fixture plays it in step.`));let n=G();n.ids.length>0&&e.push(J(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${H.kind===`mesh`?`s`:``}.`)),F&&e.push(J(F,I));let r=s({label:N?`Saving…`:`Save loop`,variant:`primary`,disabled:N||!p.name||!n.fits,onClick:()=>void ze(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(s({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:N||!p.name||!n.fits,onClick:()=>void ze(!0)})),V&&i.append(s({label:`Stop`,variant:`quiet`,disabled:N,onClick:()=>void Be()})),e.push(i,Y(r,Z)),d){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(s({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:N,onClick:()=>void Ve()})),e.push(t)}return e}function ke(){return[...K(`Saving the loop…`),J(F||`Working…`)]}function Ae(){let t=z,n=[...K(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(B(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(s({label:`Done`,variant:`primary`,onClick:()=>e.onDone(p)})),n.push(r),n}function je(e){let n=p.entries[e];if(!n)return;let r=b(W(n),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=p.entries.indexOf(n);r.body.replaceChildren();let t=n.durationS!==x,c=y({label:`Plays for`,min:0,max:j.length-1,step:1,value:P(n.durationS),format:e=>`${f(j[e]??x)}${(j[e]??x)===x?` (like the others)`:``}`,onInput:e=>n.durationS=j[e]??x}),l=Math.round(n.crossfadeMs/1e3),u=y({label:`Fades in over`,min:0,max:M,step:1,value:Math.min(M,l),format:e=>e===0?`The loop's (${S(ie(p,{crossfadeMs:0}))})`:S(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),ee=y({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(c.el,u.el,ee.el),r.body.append(d),t&&r.body.append(J(`Plays longer or shorter than the others (${f(x)}).`));let m=document.createElement(`div`);m.className=`pw-section-title`,m.textContent=`Saved look`;let h=document.createElement(`div`);h.className=`pw-list`;let te=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,a()}),r};if(h.append(te(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=U(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,h.append(e)}else{for(let e of i)h.append(te(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,h.append(e)}}n.sceneId||r.body.append(m,h);let g=document.createElement(`div`);g.className=`pw-actions`,g.append(s({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>o(e,-1)}),s({label:`Play later`,variant:`quiet`,disabled:e>=p.entries.length-1,onClick:()=>o(e,1)}));let _=s({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{p.entries.splice(p.entries.indexOf(n),1),r.close()}}),ne=s({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),v=document.createElement(`div`);v.className=`lp-sheet-stack`,v.append(g,ne,_),r.body.append(v)},o=(e,t)=>{let n=e+t;if(n<0||n>=p.entries.length)return;let[r]=p.entries.splice(e,1);p.entries.splice(n,0,r),a()};a(),!n.sceneId&&U(n.effectId)&&t.listKeypoints&&t.listKeypoints(0,n.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function Me(e,t,n){let r=b(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{p.entries.push(u(e.id,x)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Ne(){Me(`Add from the lamp`,(E?.effects??[]).map(e=>({id:e.effectId,name:e.name||O.get(e.effectId)?.name||e.effectId,hint:p.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Pe(){let e=b(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of k.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{p.entries.push(ce(n.id,x)),e.close()}),t.append(r)}if(k.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Fe(){let e=G();Me(`Add from your library`,[...O.values()].filter(e=>!U(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>H.kind===`mesh`&&typeof t.meshSend==`function`;async function Ie(n){let r=G().ids,i=e.compile??L;for(let[e,a]of r.entries()){let o=O.get(a);F=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${r.length})…`,$();let s=await i(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=ge(o.name);if(Q()&&t.meshStoreEffect){let{mesh:e}=await t.meshStoreEffect(a,c,s.bytecode);n?.add(e,t.meshState?.node??0)}else await t.storeEffect(a,c,s.bytecode)}r.length>0&&(E=g(await t.listStoredEffects()))}async function Le(e){if(F=`Writing the loop…`,$(),Q()){let n=c(p);if(n)throw Error(n);for(let n of v(p,1))await C(t,{type:`set_loop`,...n},e)}else await ne(t,p,8)}async function Re(e){F=`Starting it…`,$();let n=re(`play`,{loopId:p.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await C(t,{type:`loop_control`,...n},e);else{let e=m((await t.loopControl(n)).result);if(e)throw Error(e)}V=!0}async function ze(n){if(N)return;p.name=_(p.name);let i=c(p);if(i){F=i,I=!0,$();return}N=!0,I=!1,T=`saving`;let a=Q()?new w:null;try{await Ie(a),await Le(a),n&&await Re(a);let r=await D(t,a,{item:`loop`,itemId:p.id,name:p.name});N=!1,r?(z=r,xe(`result`)):e.onDone(p)}catch(e){N=!1,F=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,I=!0,T=`review`,$()}}async function Be(){N=!0,$();try{let e=re(`stop`);Q()?await C(t,{type:`loop_control`,...e},new w):await t.loopControl(e),V=!1,F=`Stopped. The lamp stays on the effect it was showing.`,I=!1}catch(e){F=`Couldn't stop it: ${r(e)}`,I=!0}finally{N=!1,$()}}async function Ve(){if(await se({title:`Delete this loop?`,message:`“${p.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){N=!0,$();try{let n=Q()?new w:null;if(n)await C(t,{type:`delete_loop`,id:p.id},n);else{let e=await t.deleteLoop({id:p.id}),n=m(e.result);if(n&&e.result!==`not_found`)throw Error(n)}await D(t,n,{item:`loop`,itemId:p.id,name:p.name,deleted:!0}),N=!1,e.onDone(null)}catch(e){N=!1,F=`Couldn't delete it: ${r(e)}`,I=!0,$()}}}function $(){if(ve)return;let e;switch(T){case`timing`:e=Te();break;case`order`:e=Ee();break;case`review`:e=Oe();break;case`saving`:e=ke();break;case`result`:e=Ae();break;default:e=we()}l.replaceChildren(...e)}return $(),(async()=>{let[n,r,i,a]=await Promise.all([t.listStoredEffects().then(g).catch(()=>g({effects:[],capacity:16})),(e.library??R)().catch(()=>[]),t.getLoops(0).catch(()=>null),me()?(e.scenes??he)().catch(()=>[]):Promise.resolve([])]);E=n;for(let e of a)k.set(e.id,e);for(let e of r)O.set(e.id,e);V=d&&i?.now.loopId===p.id,$()})(),{el:l,destroy:()=>{ve=!0}}}function B(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function V(e){let t=!1,n=b(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=z({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{B as a,D as c,R as i,fe as l,me as n,V as o,L as r,pe as s,z as t};