const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-kl6g09Ht.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-BhGFLqB-.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bl as t,Bs as n,D as r,E as i,Eu as a,Jl as o,Rl as s,Sc as c,Su as l,Tc as u,Tu as d,Wl as f,Yc as p,Zl as m,_c as h,ac as g,bc as _,cc as v,ci as y,dc as b,di as ee,gc as te,hc as x,lc as ne,li as S,mc as re,nc as ie,nu as ae,oc as oe,oi as C,pc as se,rc as ce,si as w,ui as le,wc as ue,xc as de}from"./app-startup-kl6g09Ht.js";import{t as fe}from"./power.css-B95FOfg4.js";var T=!1;function pe(){if(T||typeof document>`u`)return;T=!0;let e=document.createElement(`style`);e.textContent=E,document.head.appendChild(e)}var E=`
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
`;async function D(e,t,n,r=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let i=e.meshState?.node??0,o=await C.get((e.meshState?.meshId??0)>>>0);if(!o||!i)return t;let s=o.members.filter(e=>e.node!==i&&e.label!==`Splanc bridge`&&!o.revoked.includes(e.keyHash)),c=t??new w;t||c.add({members:[]},i);for(let e of s)c.has(e.node)||c.miss(e.node,e.label);for(let e of s){if(!e.deviceId)continue;let t=c.rows().find(t=>t.node===e.node);t?.missed?await l.record(d(e.deviceId,n,r)):t?.ok&&await l.drop(e.deviceId,a(e.deviceId,n))}return!t&&c.allOk?null:c}catch{return t}}var O=!1;function me(){if(O||typeof document>`u`)return;O=!0;let e=document.createElement(`style`);e.textContent=k,document.head.appendChild(e)}var k=`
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
`,A=e({DURATIONS:()=>M,LoopBuilder:()=>B,durationIndex:()=>F,loopCompile:()=>R,loopLibrary:()=>z,loopScenes:()=>he,memberList:()=>V,openLoopBuilderSheet:()=>H,setLoopCompiler:()=>L,storePlan:()=>_e});async function he(){let{sceneStore:e}=await s(async()=>{let{sceneStore:e}=await import(`./app-startup-kl6g09Ht.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var j=[`effects`,`timing`,`order`,`review`],M=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],N=60,P=32;function ge(e){let t=e.trim();for(;new TextEncoder().encode(t).length>P;)t=[...t].slice(0,-1).join(``);return t}function F(e){let t=0;for(let[n,r]of M.entries())Math.abs(r-e)<Math.abs(M[t]-e)&&(t=n);return t}function _e(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var I=null;function L(e){I=e}async function R(e){return I?I(e):{ok:!1}}async function z(){let{effectStore:e}=await s(async()=>{let{effectStore:e}=await import(`./app-startup-kl6g09Ht.js`).then(e=>e.Cn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function B(e){fe(),pe(),me();let a=e.client,s=document.createElement(`div`);s.className=`lp-builder`;let l=e.loop!==null,d=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:x(h(e.usedIds.map(e=>({id:e})))),C=d.entries[0]?.durationS??300,T=`effects`,E=null,O=new Map,k=new Map,A=()=>(a.welcome?.features??[]).includes(n),P=!1,I=``,L=!1,B=null,H=!1,ve=!1,U=ee(a),ye=e=>E?.effects.find(t=>t.effectId===e)?.name||O.get(e)?.name||e,W=e=>E?.effects.some(t=>t.effectId===e)??!1,be=e=>k.get(e)?.name||e,G=e=>e.sceneId?`Scene ${be(e.sceneId)}`:ye(e.effectId),K=()=>_e(d.entries,E??{effects:[],capacity:16},O);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${l?`Editing a loop`:`New loop`} · step ${j.indexOf(T)+1} of ${j.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,n,r=`Back`){let i=document.createElement(`div`);return i.className=`pw-footer`,i.append(t({label:r,variant:`quiet`,disabled:P,onClick:n})),e&&i.append(e),i}function xe(e){T=e,I=``,$(),s.scrollIntoView?.({block:`start`})}function Se(e=`Next`,n=!1){return t({label:e,variant:`primary`,disabled:P||n,onClick:()=>xe(j[j.indexOf(T)+1]??`review`)})}function Z(){let t=j.indexOf(T);t<=0?e.onDone(null):xe(j[t-1])}function Ce(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=E?.capacity||16,i=E?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,c(i,r));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=E===null?`Reading the lamp's effect store…`:c(i,r);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,l,u),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function we(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=G(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:O.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==C&&c.push(`plays ${g(e.durationS)}`),e.crossfadeMs>0&&c.push(`${p(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:O.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Me(t)),n}function Te(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Ce()],n=document.createElement(`div`);if(n.className=`pw-list lp-entries`,d.entries.forEach((e,t)=>n.append(we(e,t))),d.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,n.append(e)}e.push(n);let r=d.entries.length>=16,i=document.createElement(`div`);i.className=`pw-actions`,i.append(t({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:P||r||!E,onClick:()=>Pe()}),t({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:P||r,onClick:()=>Ie()})),A()&&i.append(t({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:P||r,onClick:()=>Fe()})),e.push(i),r&&e.push(Y(`A loop holds up to 16 effects.`));let a=K();return a.missing.length>0&&e.push(Y(`${a.missing.length===1?`One effect isn't`:`${a.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${a.missing.length===1?`it`:`them`}.`,!0)),e.push(X(Se(`Next`,d.entries.length===0||!a.fits),Z,l?`Cancel`:`Back`)),e}function Ee(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=se(Math.min(...d.entries.map(e=>e.durationS),C)),r=m({label:`Each effect plays for`,min:0,max:M.length-1,step:1,value:F(C),format:e=>g(M[e]??300),onInput:e=>{let t=M[e]??300;for(let e of d.entries)e.durationS===C&&(e.durationS=t);C=t},onChange:()=>$()}),i=Math.round(oe(d,{crossfadeMs:0})/1e3),a=m({label:`Crossfade`,min:1,max:N,step:1,value:Math.max(1,Math.min(N,i)),format:e=>p(e*1e3),onInput:e=>{d.crossfadeMs=Math.round(e)*1e3,o.input.value=String(Math.round(e))},onChange:()=>$()}),o=f({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(d.crossfadeMs=t*1e3)}});o.input.inputMode=`numeric`,o.input.addEventListener(`change`,()=>$()),t.append(r.el,a.el,o.el),e.push(t);let s=u({...d,name:d.name||`x`});return s&&/crossfade/.test(s)&&e.push(Y(`${s} (at most ${p(n)} here).`,!0)),e.push(X(Se(`Next`,!!s),Z)),e}function De(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!d.shuffle,()=>d.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,d.shuffle,()=>d.shuffle=!0)),e.push(n,X(Se(),Z)),e}function Oe(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${d.entries.map(e=>`${G(e)} ${g(e.durationS)}`).join(`, `)}`);for(let t of ue(d)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${g(ce(d))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function ke(){let e=[J(),...q(l?`Check and save the loop`:`Name and save the loop`)],n=f({label:`Name`,value:d.name,placeholder:`e.g. Evening`,onInput:e=>{d.name=ie(e),i.disabled=P||!d.name}});n.input.maxLength=24,e.push(n.el,Y(ne(d)),Oe()),U.kind===`mesh`&&e.push(Y(`Saved on ${le(U)}: every fixture plays it in step.`));let r=K();r.ids.length>0&&e.push(Y(`Saving first stores ${r.ids.length} effect${r.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),I&&e.push(Y(I,L));let i=t({label:P?`Saving…`:`Save loop`,variant:`primary`,disabled:P||!d.name||!r.fits,onClick:()=>void Be(!1)}),a=document.createElement(`div`);if(a.className=`pw-actions`,a.append(t({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:P||!d.name||!r.fits,onClick:()=>void Be(!0)})),H&&a.append(t({label:`Stop`,variant:`quiet`,disabled:P,onClick:()=>void Ve()})),e.push(a,X(i,Z)),l){let n=document.createElement(`div`);n.className=`sc-danger`,n.append(t({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:P,onClick:()=>void He()})),e.push(n)}return e}function Ae(){return[...q(`Saving the loop…`),Y(I||`Working…`)]}function je(){let n=B,r=[...q(n.allOk?`Loop saved`:`Saved, with problems`,n.line())];r.push(V(n.rows(),e.memberName));let i=document.createElement(`div`);return i.className=`pw-footer`,i.append(t({label:`Done`,variant:`primary`,onClick:()=>e.onDone(d)})),r.push(i),r}function Me(e){let n=d.entries[e];if(!n)return;let r=o(G(n),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let i=null,s=()=>{let e=d.entries.indexOf(n);r.body.replaceChildren();let a=n.durationS!==C,o=m({label:`Plays for`,min:0,max:M.length-1,step:1,value:F(n.durationS),format:e=>`${g(M[e]??C)}${(M[e]??C)===C?` (like the others)`:``}`,onInput:e=>n.durationS=M[e]??C}),l=Math.round(n.crossfadeMs/1e3),u=m({label:`Fades in over`,min:0,max:N,step:1,value:Math.min(N,l),format:e=>e===0?`The loop's (${p(oe(d,{crossfadeMs:0}))})`:p(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),f=m({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),h=document.createElement(`div`);h.className=`pw-summary`,h.append(o.el,u.el,f.el),r.body.append(h),a&&r.body.append(Y(`Plays longer or shorter than the others (${g(C)}).`));let _=document.createElement(`div`);_.className=`pw-section-title`,_.textContent=`Saved look`;let v=document.createElement(`div`);v.className=`pw-list`;let y=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,s()}),r};if(v.append(y(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,v.append(e)}else{for(let e of i)v.append(y(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,v.append(e)}}n.sceneId||r.body.append(_,v);let b=document.createElement(`div`);b.className=`pw-actions`,b.append(t({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>c(e,-1)}),t({label:`Play later`,variant:`quiet`,disabled:e>=d.entries.length-1,onClick:()=>c(e,1)}));let ee=t({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{d.entries.splice(d.entries.indexOf(n),1),r.close()}}),te=t({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),x=document.createElement(`div`);x.className=`lp-sheet-stack`,x.append(b,te,ee),r.body.append(x)},c=(e,t)=>{let n=e+t;if(n<0||n>=d.entries.length)return;let[r]=d.entries.splice(e,1);d.entries.splice(n,0,r),s()};s(),!n.sceneId&&W(n.effectId)&&a.listKeypoints&&a.listKeypoints(0,n.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(s)}function Ne(e,t,n){let r=o(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{d.entries.push(re(e.id,C)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Pe(){Ne(`Add from the lamp`,(E?.effects??[]).map(e=>({id:e.effectId,name:e.name||O.get(e.effectId)?.name||e.effectId,hint:d.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Fe(){let e=o(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of k.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{d.entries.push(te(n.id,C)),e.close()}),t.append(r)}if(k.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Ie(){let e=K();Ne(`Add from your library`,[...O.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof a.meshSend==`function`;async function Le(t){let n=K().ids,r=e.compile??R;for(let[e,i]of n.entries()){let o=O.get(i);I=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let s=await r(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=ge(o.name);if(Q()&&a.meshStoreEffect){let{mesh:e}=await a.meshStoreEffect(i,c,s.bytecode);t?.add(e,a.meshState?.node??0)}else await a.storeEffect(i,c,s.bytecode)}n.length>0&&(E=i(await a.listStoredEffects()))}async function Re(e){if(I=`Writing the loop…`,$(),Q()){let t=u(d);if(t)throw Error(t);for(let t of de(d,1))await S(a,{type:`set_loop`,...t},e)}else await _(a,d,8)}async function ze(e){I=`Starting it…`,$();let t=v(`play`,{loopId:d.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await S(a,{type:`loop_control`,...t},e);else{let e=b((await a.loopControl(t)).result);if(e)throw Error(e)}H=!0}async function Be(t){if(P)return;d.name=ie(d.name);let n=u(d);if(n){I=n,L=!0,$();return}P=!0,L=!1,T=`saving`,I=``,$();let i=Q()?new w:null;try{i&&await y(a),await Le(i),await Re(i),t&&await ze(i);let n=await D(a,i,{item:`loop`,itemId:d.id,name:d.name});P=!1,n?(B=n,xe(`result`)):e.onDone(d)}catch(e){P=!1,I=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,L=!0,T=`review`,$()}}async function Ve(){P=!0,$();try{let e=v(`stop`);Q()?await S(a,{type:`loop_control`,...e},new w):await a.loopControl(e),H=!1,I=`Stopped. The lamp stays on the effect it was showing.`,L=!1}catch(e){I=`Couldn't stop it: ${r(e)}`,L=!0}finally{P=!1,$()}}async function He(){if(await ae({title:`Delete this loop?`,message:`“${d.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){P=!0,$();try{let t=Q()?new w:null;if(t)await S(a,{type:`delete_loop`,id:d.id},t);else{let e=await a.deleteLoop({id:d.id}),t=b(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await D(a,t,{item:`loop`,itemId:d.id,name:d.name,deleted:!0}),P=!1,e.onDone(null)}catch(e){P=!1,I=`Couldn't delete it: ${r(e)}`,L=!0,$()}}}function $(){if(ve)return;let e;switch(T){case`timing`:e=Ee();break;case`order`:e=De();break;case`review`:e=ke();break;case`saving`:e=Ae();break;case`result`:e=je();break;default:e=Te()}s.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,o]=await Promise.all([a.listStoredEffects().then(i).catch(()=>i({effects:[],capacity:16})),(e.library??z)().catch(()=>[]),a.getLoops(0).catch(()=>null),A()?(e.scenes??he)().catch(()=>[]):Promise.resolve([])]);E=t;for(let e of o)k.set(e.id,e);for(let e of n)O.set(e.id,e);H=l&&r?.now.loopId===d.id,$()})(),{el:s,destroy:()=>{ve=!0}}}function V(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function H(e){let t=!1,n=o(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=B({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{V as a,D as c,z as i,pe as l,A as n,H as o,R as r,me as s,B as t};