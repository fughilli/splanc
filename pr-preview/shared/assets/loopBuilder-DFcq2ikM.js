const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-BD5gkG3N.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-DnE68GS0.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$s as t,D as n,Dl as r,E as i,Gs as a,Hs as o,Ml as s,Ql as c,Qs as l,Rs as u,Ss as ee,Vs as d,Ws as f,Xs as p,Ys as m,Zs as h,ai as g,bl as _,gl as v,ic as y,jc as b,ml as x,nc as S,nu as C,oc as te,qs as ne,rc as re,sc as ie,tu as w,wl as T,zs as ae}from"./app-startup-BD5gkG3N.js";import{t as oe}from"./power.css-B95FOfg4.js";import{i as se,n as E,r as ce,t as D}from"./groupWrite-C5TM7Wti.js";var O=!1;function le(){if(O||typeof document>`u`)return;O=!0;let e=document.createElement(`style`);e.textContent=k,document.head.appendChild(e)}var k=`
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
`;async function ue(e,t,n,r=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let i=e.meshState?.node??0,a=await g.get((e.meshState?.meshId??0)>>>0);if(!a||!i)return t;let o=a.members.filter(e=>e.node!==i&&e.label!==`Splanc bridge`&&!a.revoked.includes(e.keyHash)),s=t??new D;t||s.add({members:[]},i);for(let e of o)s.has(e.node)||s.miss(e.node,e.label);for(let e of o){if(!e.deviceId)continue;let t=s.rows().find(t=>t.node===e.node);t?.missed?await c.record(w(e.deviceId,n,r)):t?.ok&&await c.drop(e.deviceId,C(e.deviceId,n))}return!t&&s.allOk?null:s}catch{return t}}var A=!1;function de(){if(A||typeof document>`u`)return;A=!0;let e=document.createElement(`style`);e.textContent=j,document.head.appendChild(e)}var j=`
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
`,fe=e({DURATIONS:()=>N,LoopBuilder:()=>V,durationIndex:()=>I,loopCompile:()=>z,loopLibrary:()=>B,loopScenes:()=>pe,memberList:()=>ge,openLoopBuilderSheet:()=>H,setLoopCompiler:()=>R,storePlan:()=>he});async function pe(){let{sceneStore:e}=await x(async()=>{let{sceneStore:e}=await import(`./app-startup-BD5gkG3N.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var M=[`effects`,`timing`,`order`,`review`],N=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],P=60,F=32;function me(e){let t=e.trim();for(;new TextEncoder().encode(t).length>F;)t=[...t].slice(0,-1).join(``);return t}function I(e){let t=0;for(let[n,r]of N.entries())Math.abs(r-e)<Math.abs(N[t]-e)&&(t=n);return t}function he(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var L=null;function R(e){L=e}async function z(e){return L?L(e):{ok:!1}}async function B(){let{effectStore:e}=await x(async()=>{let{effectStore:e}=await import(`./app-startup-BD5gkG3N.js`).then(e=>e.Cn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function V(e){oe(),le(),de();let c=e.client,g=document.createElement(`div`);g.className=`lp-builder`;let x=e.loop!==null,C=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:h(t(e.usedIds.map(e=>({id:e})))),w=C.entries[0]?.durationS??300,O=`effects`,k=null,A=new Map,j=new Map,fe=()=>(c.welcome?.features??[]).includes(ee),F=!1,L=``,R=!1,V=null,H=!1,_e=!1,U=se(c),ve=e=>k?.effects.find(t=>t.effectId===e)?.name||A.get(e)?.name||e,W=e=>k?.effects.some(t=>t.effectId===e)??!1,ye=e=>j.get(e)?.name||e,G=e=>e.sceneId?`Scene ${ye(e.sceneId)}`:ve(e.effectId),K=()=>he(C.entries,k??{effects:[],capacity:16},A);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${x?`Editing a loop`:`New loop`} · step ${M.indexOf(O)+1} of ${M.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(v({label:n,variant:`quiet`,disabled:F,onClick:t})),e&&r.append(e),r}function be(e){O=e,L=``,$(),g.scrollIntoView?.({block:`start`})}function xe(e=`Next`,t=!1){return v({label:e,variant:`primary`,disabled:F||t,onClick:()=>be(M[M.indexOf(O)+1]??`review`)})}function Z(){let t=M.indexOf(O);t<=0?e.onDone(null):be(M[t-1])}function Se(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=k?.capacity||16,i=k?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,y(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=k===null?`Reading the lamp's effect store…`:y(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Ce(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=G(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:A.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==w&&c.push(`plays ${d(e.durationS)}`),e.crossfadeMs>0&&c.push(`${b(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:A.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>je(t)),n}function we(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Se()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,C.entries.forEach((e,n)=>t.append(Ce(e,n))),C.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=C.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(v({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:F||n||!k,onClick:()=>Ne()}),v({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:F||n,onClick:()=>Fe()})),fe()&&r.append(v({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:F||n,onClick:()=>Pe()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(xe(`Next`,C.entries.length===0||!i.fits),Z,x?`Cancel`:`Back`)),e}function Te(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=m(Math.min(...C.entries.map(e=>e.durationS),w)),i=r({label:`Each effect plays for`,min:0,max:N.length-1,step:1,value:I(w),format:e=>d(N[e]??300),onInput:e=>{let t=N[e]??300;for(let e of C.entries)e.durationS===w&&(e.durationS=t);w=t},onChange:()=>$()}),a=Math.round(o(C,{crossfadeMs:0})/1e3),s=r({label:`Crossfade`,min:1,max:P,step:1,value:Math.max(1,Math.min(P,a)),format:e=>b(e*1e3),onInput:e=>{C.crossfadeMs=Math.round(e)*1e3,c.input.value=String(Math.round(e))},onChange:()=>$()}),c=_({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(a),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(C.crossfadeMs=t*1e3)}});c.input.inputMode=`numeric`,c.input.addEventListener(`change`,()=>$()),t.append(i.el,s.el,c.el),e.push(t);let l=ie({...C,name:C.name||`x`});return l&&/crossfade/.test(l)&&e.push(Y(`${l} (at most ${b(n)} here).`,!0)),e.push(X(xe(`Next`,!!l),Z)),e}function Ee(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!C.shuffle,()=>C.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,C.shuffle,()=>C.shuffle=!0)),e.push(n,X(xe(),Z)),e}function De(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${C.entries.map(e=>`${G(e)} ${d(e.durationS)}`).join(`, `)}`);for(let t of te(C)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${d(ae(C))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Oe(){let e=[J(),...q(x?`Check and save the loop`:`Name and save the loop`)],t=_({label:`Name`,value:C.name,placeholder:`e.g. Evening`,onInput:e=>{C.name=u(e),r.disabled=F||!C.name}});t.input.maxLength=24,e.push(t.el,Y(a(C)),De()),U.kind===`mesh`&&e.push(Y(`Saved on ${ce(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),L&&e.push(Y(L,R));let r=v({label:F?`Saving…`:`Save loop`,variant:`primary`,disabled:F||!C.name||!n.fits,onClick:()=>void ze(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(v({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:F||!C.name||!n.fits,onClick:()=>void ze(!0)})),H&&i.append(v({label:`Stop`,variant:`quiet`,disabled:F,onClick:()=>void Be()})),e.push(i,X(r,Z)),x){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(v({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:F,onClick:()=>void Ve()})),e.push(t)}return e}function ke(){return[...q(`Saving the loop…`),Y(L||`Working…`)]}function Ae(){let t=V,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(ge(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(v({label:`Done`,variant:`primary`,onClick:()=>e.onDone(C)})),n.push(r),n}function je(e){let t=C.entries[e];if(!t)return;let n=T(G(t),{onClose:()=>$()});n.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=C.entries.indexOf(t);n.body.replaceChildren();let c=t.durationS!==w,l=r({label:`Plays for`,min:0,max:N.length-1,step:1,value:I(t.durationS),format:e=>`${d(N[e]??w)}${(N[e]??w)===w?` (like the others)`:``}`,onInput:e=>t.durationS=N[e]??w}),u=Math.round(t.crossfadeMs/1e3),ee=r({label:`Fades in over`,min:0,max:P,step:1,value:Math.min(P,u),format:e=>e===0?`The loop's (${b(o(C,{crossfadeMs:0}))})`:b(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),f=r({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),p=document.createElement(`div`);p.className=`pw-summary`,p.append(l.el,ee.el,f.el),n.body.append(p),c&&n.body.append(Y(`Plays longer or shorter than the others (${d(w)}).`));let m=document.createElement(`div`);m.className=`pw-section-title`,m.textContent=`Saved look`;let h=document.createElement(`div`);h.className=`pw-list`;let g=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{t.keypoint=n,a()}),r};if(h.append(g(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,h.append(e)}else{for(let e of i)h.append(g(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,h.append(e)}}t.sceneId||n.body.append(m,h);let _=document.createElement(`div`);_.className=`pw-actions`,_.append(v({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),v({label:`Play later`,variant:`quiet`,disabled:e>=C.entries.length-1,onClick:()=>s(e,1)}));let y=v({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{C.entries.splice(C.entries.indexOf(t),1),n.close()}}),x=v({label:`Done`,variant:`primary`,block:!0,onClick:()=>n.close()}),S=document.createElement(`div`);S.className=`lp-sheet-stack`,S.append(_,x,y),n.body.append(S)},s=(e,t)=>{let n=e+t;if(n<0||n>=C.entries.length)return;let[r]=C.entries.splice(e,1);C.entries.splice(n,0,r),a()};a(),!t.sceneId&&W(t.effectId)&&c.listKeypoints&&c.listKeypoints(0,t.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function Me(e,t,n){let r=T(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{C.entries.push(p(e.id,w)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Ne(){Me(`Add from the lamp`,(k?.effects??[]).map(e=>({id:e.effectId,name:e.name||A.get(e.effectId)?.name||e.effectId,hint:C.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Pe(){let e=T(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of j.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{C.entries.push(l(n.id,w)),e.close()}),t.append(r)}if(j.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Fe(){let e=K();Me(`Add from your library`,[...A.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof c.meshSend==`function`;async function Ie(t){let n=K().ids,r=e.compile??z;for(let[e,i]of n.entries()){let a=A.get(i);L=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let o=await r(a.source);if(!o.ok||!o.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let s=me(a.name);if(Q()&&c.meshStoreEffect){let{mesh:e}=await c.meshStoreEffect(i,s,o.bytecode);t?.add(e,c.meshState?.node??0)}else await c.storeEffect(i,s,o.bytecode)}n.length>0&&(k=i(await c.listStoredEffects()))}async function Le(e){if(L=`Writing the loop…`,$(),Q()){let t=ie(C);if(t)throw Error(t);for(let t of re(C,1))await E(c,{type:`set_loop`,...t},e)}else await S(c,C,8)}async function Re(e){L=`Starting it…`,$();let t=f(`play`,{loopId:C.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await E(c,{type:`loop_control`,...t},e);else{let e=ne((await c.loopControl(t)).result);if(e)throw Error(e)}H=!0}async function ze(t){if(F)return;C.name=u(C.name);let r=ie(C);if(r){L=r,R=!0,$();return}F=!0,R=!1,O=`saving`;let i=Q()?new D:null;try{await Ie(i),await Le(i),t&&await Re(i);let n=await ue(c,i,{item:`loop`,itemId:C.id,name:C.name});F=!1,n?(V=n,be(`result`)):e.onDone(C)}catch(e){F=!1,L=`Couldn't save: ${e instanceof Error?n(e):String(e)}`,R=!0,O=`review`,$()}}async function Be(){F=!0,$();try{let e=f(`stop`);Q()?await E(c,{type:`loop_control`,...e},new D):await c.loopControl(e),H=!1,L=`Stopped. The lamp stays on the effect it was showing.`,R=!1}catch(e){L=`Couldn't stop it: ${n(e)}`,R=!0}finally{F=!1,$()}}async function Ve(){if(await s({title:`Delete this loop?`,message:`“${C.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){F=!0,$();try{let t=Q()?new D:null;if(t)await E(c,{type:`delete_loop`,id:C.id},t);else{let e=await c.deleteLoop({id:C.id}),t=ne(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await ue(c,t,{item:`loop`,itemId:C.id,name:C.name,deleted:!0}),F=!1,e.onDone(null)}catch(e){F=!1,L=`Couldn't delete it: ${n(e)}`,R=!0,$()}}}function $(){if(_e)return;let e;switch(O){case`timing`:e=Te();break;case`order`:e=Ee();break;case`review`:e=Oe();break;case`saving`:e=ke();break;case`result`:e=Ae();break;default:e=we()}g.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,a]=await Promise.all([c.listStoredEffects().then(i).catch(()=>i({effects:[],capacity:16})),(e.library??B)().catch(()=>[]),c.getLoops(0).catch(()=>null),fe()?(e.scenes??pe)().catch(()=>[]):Promise.resolve([])]);k=t;for(let e of a)j.set(e.id,e);for(let e of n)A.set(e.id,e);H=x&&r?.now.loopId===C.id,$()})(),{el:g,destroy:()=>{_e=!0}}}function ge(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function H(e){let t=!1,n=T(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=V({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{ge as a,ue as c,B as i,le as l,fe as n,H as o,z as r,de as s,V as t};