const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-CM0NYBQ7.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-BUkzAVha.js","./app-startup-DnE68GS0.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$l as t,$s as n,D as r,E as i,Fs as a,Hs as o,Is as s,Js as c,Ks as l,Oc as u,Ql as d,Rs as f,Vs as p,Ws as m,Xs as h,Yl as g,Ys as _,_l as v,dl as y,ec as ee,ic as b,kl as te,ni as x,pl as S,qs as ne,rc as re,tc as ie,wl as C,xl as w,ys as ae,zs as oe}from"./app-startup-CM0NYBQ7.js";import{t as se}from"./power.css-B95FOfg4.js";import{i as ce,n as T,r as le,t as E}from"./groupWrite-B22sCyJx.js";var D=!1;function ue(){if(D||typeof document>`u`)return;D=!0;let e=document.createElement(`style`);e.textContent=O,document.head.appendChild(e)}var O=`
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
`;async function de(e,n,r,i=Date.now()){if(n?.error||!n&&!e.meshAll)return n;try{let a=e.meshState?.node??0,o=await x.get((e.meshState?.meshId??0)>>>0);if(!o||!a)return n;let s=o.members.filter(e=>e.node!==a&&e.label!==`Splanc bridge`&&!o.revoked.includes(e.keyHash)),c=n??new E;n||c.add({members:[]},a);for(let e of s)c.has(e.node)||c.miss(e.node,e.label);for(let e of s){if(!e.deviceId)continue;let n=c.rows().find(t=>t.node===e.node);n?.missed?await g.record(d(e.deviceId,r,i)):n?.ok&&await g.drop(e.deviceId,t(e.deviceId,r))}return!n&&c.allOk?null:c}catch{return n}}var k=!1;function fe(){if(k||typeof document>`u`)return;k=!0;let e=document.createElement(`style`);e.textContent=A,document.head.appendChild(e)}var A=`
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
`,pe=e({DURATIONS:()=>M,LoopBuilder:()=>B,durationIndex:()=>F,loopCompile:()=>R,loopLibrary:()=>z,loopScenes:()=>me,memberList:()=>V,openLoopBuilderSheet:()=>H,setLoopCompiler:()=>L,storePlan:()=>ge});async function me(){let{sceneStore:e}=await y(async()=>{let{sceneStore:e}=await import(`./app-startup-CM0NYBQ7.js`).then(e=>e.Tt);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var j=[`effects`,`timing`,`order`,`review`],M=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],N=60,P=32;function he(e){let t=e.trim();for(;new TextEncoder().encode(t).length>P;)t=[...t].slice(0,-1).join(``);return t}function F(e){let t=0;for(let[n,r]of M.entries())Math.abs(r-e)<Math.abs(M[t]-e)&&(t=n);return t}function ge(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var I=null;function L(e){I=e}async function R(e){return I?I(e):{ok:!1}}async function z(){let{effectStore:e}=await y(async()=>{let{effectStore:e}=await import(`./app-startup-CM0NYBQ7.js`).then(e=>e.bn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function B(e){se(),ue(),fe();let t=e.client,d=document.createElement(`div`);d.className=`lp-builder`;let g=e.loop!==null,y=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:c(h(e.usedIds.map(e=>({id:e})))),x=y.entries[0]?.durationS??300,D=`effects`,O=null,k=new Map,A=new Map,pe=()=>(t.welcome?.features??[]).includes(ae),P=!1,I=``,L=!1,B=null,H=!1,_e=!1,U=ce(t),ve=e=>O?.effects.find(t=>t.effectId===e)?.name||k.get(e)?.name||e,W=e=>O?.effects.some(t=>t.effectId===e)??!1,ye=e=>A.get(e)?.name||e,G=e=>e.sceneId?`Scene ${ye(e.sceneId)}`:ve(e.effectId),K=()=>ge(y.entries,O??{effects:[],capacity:16},k);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${g?`Editing a loop`:`New loop`} · step ${j.indexOf(D)+1} of ${j.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(S({label:n,variant:`quiet`,disabled:P,onClick:t})),e&&r.append(e),r}function be(e){D=e,I=``,$(),d.scrollIntoView?.({block:`start`})}function xe(e=`Next`,t=!1){return S({label:e,variant:`primary`,disabled:P||t,onClick:()=>be(j[j.indexOf(D)+1]??`review`)})}function Z(){let t=j.indexOf(D);t<=0?e.onDone(null):be(j[t-1])}function Se(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=O?.capacity||16,i=O?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,ie(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=O===null?`Reading the lamp's effect store…`:ie(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Ce(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=G(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:k.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==x&&c.push(`plays ${f(e.durationS)}`),e.crossfadeMs>0&&c.push(`${u(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:k.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>je(t)),n}function we(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Se()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,y.entries.forEach((e,n)=>t.append(Ce(e,n))),y.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=y.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(S({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:P||n||!O,onClick:()=>Ne()}),S({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:P||n,onClick:()=>Fe()})),pe()&&r.append(S({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:P||n,onClick:()=>Pe()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(xe(`Next`,y.entries.length===0||!i.fits),Z,g?`Cancel`:`Back`)),e}function Te(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=l(Math.min(...y.entries.map(e=>e.durationS),x)),r=C({label:`Each effect plays for`,min:0,max:M.length-1,step:1,value:F(x),format:e=>f(M[e]??300),onInput:e=>{let t=M[e]??300;for(let e of y.entries)e.durationS===x&&(e.durationS=t);x=t},onChange:()=>$()}),i=Math.round(oe(y,{crossfadeMs:0})/1e3),a=C({label:`Crossfade`,min:1,max:N,step:1,value:Math.max(1,Math.min(N,i)),format:e=>u(e*1e3),onInput:e=>{y.crossfadeMs=Math.round(e)*1e3,o.input.value=String(Math.round(e))},onChange:()=>$()}),o=v({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(y.crossfadeMs=t*1e3)}});o.input.inputMode=`numeric`,o.input.addEventListener(`change`,()=>$()),t.append(r.el,a.el,o.el),e.push(t);let s=b({...y,name:y.name||`x`});return s&&/crossfade/.test(s)&&e.push(Y(`${s} (at most ${u(n)} here).`,!0)),e.push(X(xe(`Next`,!!s),Z)),e}function Ee(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!y.shuffle,()=>y.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,y.shuffle,()=>y.shuffle=!0)),e.push(n,X(xe(),Z)),e}function De(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${y.entries.map(e=>`${G(e)} ${f(e.durationS)}`).join(`, `)}`);for(let t of re(y)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${f(s(y))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Oe(){let e=[J(),...q(g?`Check and save the loop`:`Name and save the loop`)],t=v({label:`Name`,value:y.name,placeholder:`e.g. Evening`,onInput:e=>{y.name=a(e),r.disabled=P||!y.name}});t.input.maxLength=24,e.push(t.el,Y(o(y)),De()),U.kind===`mesh`&&e.push(Y(`Saved on ${le(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),I&&e.push(Y(I,L));let r=S({label:P?`Saving…`:`Save loop`,variant:`primary`,disabled:P||!y.name||!n.fits,onClick:()=>void ze(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(S({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:P||!y.name||!n.fits,onClick:()=>void ze(!0)})),H&&i.append(S({label:`Stop`,variant:`quiet`,disabled:P,onClick:()=>void Be()})),e.push(i,X(r,Z)),g){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(S({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:P,onClick:()=>void Ve()})),e.push(t)}return e}function ke(){return[...q(`Saving the loop…`),Y(I||`Working…`)]}function Ae(){let t=B,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(V(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(S({label:`Done`,variant:`primary`,onClick:()=>e.onDone(y)})),n.push(r),n}function je(e){let n=y.entries[e];if(!n)return;let r=w(G(n),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=y.entries.indexOf(n);r.body.replaceChildren();let t=n.durationS!==x,s=C({label:`Plays for`,min:0,max:M.length-1,step:1,value:F(n.durationS),format:e=>`${f(M[e]??x)}${(M[e]??x)===x?` (like the others)`:``}`,onInput:e=>n.durationS=M[e]??x}),c=Math.round(n.crossfadeMs/1e3),l=C({label:`Fades in over`,min:0,max:N,step:1,value:Math.min(N,c),format:e=>e===0?`The loop's (${u(oe(y,{crossfadeMs:0}))})`:u(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),d=C({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),p=document.createElement(`div`);p.className=`pw-summary`,p.append(s.el,l.el,d.el),r.body.append(p),t&&r.body.append(Y(`Plays longer or shorter than the others (${f(x)}).`));let m=document.createElement(`div`);m.className=`pw-section-title`,m.textContent=`Saved look`;let h=document.createElement(`div`);h.className=`pw-list`;let g=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,a()}),r};if(h.append(g(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,h.append(e)}else{for(let e of i)h.append(g(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,h.append(e)}}n.sceneId||r.body.append(m,h);let _=document.createElement(`div`);_.className=`pw-actions`,_.append(S({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>o(e,-1)}),S({label:`Play later`,variant:`quiet`,disabled:e>=y.entries.length-1,onClick:()=>o(e,1)}));let v=S({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{y.entries.splice(y.entries.indexOf(n),1),r.close()}}),ee=S({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),b=document.createElement(`div`);b.className=`lp-sheet-stack`,b.append(_,ee,v),r.body.append(b)},o=(e,t)=>{let n=e+t;if(n<0||n>=y.entries.length)return;let[r]=y.entries.splice(e,1);y.entries.splice(n,0,r),a()};a(),!n.sceneId&&W(n.effectId)&&t.listKeypoints&&t.listKeypoints(0,n.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function Me(e,t,n){let r=w(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{y.entries.push(ne(e.id,x)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Ne(){Me(`Add from the lamp`,(O?.effects??[]).map(e=>({id:e.effectId,name:e.name||k.get(e.effectId)?.name||e.effectId,hint:y.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Pe(){let e=w(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of A.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{y.entries.push(_(n.id,x)),e.close()}),t.append(r)}if(A.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Fe(){let e=K();Me(`Add from your library`,[...k.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof t.meshSend==`function`;async function Ie(n){let r=K().ids,a=e.compile??R;for(let[e,i]of r.entries()){let o=k.get(i);I=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${r.length})…`,$();let s=await a(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=he(o.name);if(Q()&&t.meshStoreEffect){let{mesh:e}=await t.meshStoreEffect(i,c,s.bytecode);n?.add(e,t.meshState?.node??0)}else await t.storeEffect(i,c,s.bytecode)}r.length>0&&(O=i(await t.listStoredEffects()))}async function Le(e){if(I=`Writing the loop…`,$(),Q()){let n=b(y);if(n)throw Error(n);for(let n of ee(y,1))await T(t,{type:`set_loop`,...n},e)}else await n(t,y,8)}async function Re(e){I=`Starting it…`,$();let n=p(`play`,{loopId:y.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await T(t,{type:`loop_control`,...n},e);else{let e=m((await t.loopControl(n)).result);if(e)throw Error(e)}H=!0}async function ze(n){if(P)return;y.name=a(y.name);let i=b(y);if(i){I=i,L=!0,$();return}P=!0,L=!1,D=`saving`;let o=Q()?new E:null;try{await Ie(o),await Le(o),n&&await Re(o);let r=await de(t,o,{item:`loop`,itemId:y.id,name:y.name});P=!1,r?(B=r,be(`result`)):e.onDone(y)}catch(e){P=!1,I=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,L=!0,D=`review`,$()}}async function Be(){P=!0,$();try{let e=p(`stop`);Q()?await T(t,{type:`loop_control`,...e},new E):await t.loopControl(e),H=!1,I=`Stopped. The lamp stays on the effect it was showing.`,L=!1}catch(e){I=`Couldn't stop it: ${r(e)}`,L=!0}finally{P=!1,$()}}async function Ve(){if(await te({title:`Delete this loop?`,message:`“${y.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){P=!0,$();try{let n=Q()?new E:null;if(n)await T(t,{type:`delete_loop`,id:y.id},n);else{let e=await t.deleteLoop({id:y.id}),n=m(e.result);if(n&&e.result!==`not_found`)throw Error(n)}await de(t,n,{item:`loop`,itemId:y.id,name:y.name,deleted:!0}),P=!1,e.onDone(null)}catch(e){P=!1,I=`Couldn't delete it: ${r(e)}`,L=!0,$()}}}function $(){if(_e)return;let e;switch(D){case`timing`:e=Te();break;case`order`:e=Ee();break;case`review`:e=Oe();break;case`saving`:e=ke();break;case`result`:e=Ae();break;default:e=we()}d.replaceChildren(...e)}return $(),(async()=>{let[n,r,a,o]=await Promise.all([t.listStoredEffects().then(i).catch(()=>i({effects:[],capacity:16})),(e.library??z)().catch(()=>[]),t.getLoops(0).catch(()=>null),pe()?(e.scenes??me)().catch(()=>[]):Promise.resolve([])]);O=n;for(let e of o)A.set(e.id,e);for(let e of r)k.set(e.id,e);H=g&&a?.now.loopId===y.id,$()})(),{el:d,destroy:()=>{_e=!0}}}function V(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function H(e){let t=!1,n=w(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=B({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{V as a,de as c,z as i,ue as l,pe as n,H as o,R as r,fe as s,B as t};