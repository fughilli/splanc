const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-CV6tkwId.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-DyYCl_wz.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$l as t,Au as n,Cc as r,D as i,Dc as a,Du as o,E as s,Ec as c,Gl as l,Hs as u,Sc as ee,Ul as d,Yl as f,Zc as p,_c as m,ac as h,cc as te,ci as g,dc as ne,di as re,fi as _,gc as ie,hc as ae,ic as oe,ju as v,li as se,nu as y,pc as ce,sc as b,si as x,su as le,uc as ue,ui as S,vc as de,wc as fe,yc as pe}from"./app-startup-CV6tkwId.js";import{t as me}from"./power.css-B95FOfg4.js";var C=!1;function he(){if(C||typeof document>`u`)return;C=!0;let e=document.createElement(`style`);e.textContent=w,document.head.appendChild(e)}var w=`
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
`;async function T(e,t,r,i=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let a=e.meshState?.node??0,s=await x.get((e.meshState?.meshId??0)>>>0);if(!s||!a)return t;let c=s.members.filter(e=>e.node!==a&&e.label!==`Splanc bridge`&&!s.revoked.includes(e.keyHash)),l=t??new g;t||l.add({members:[]},a);for(let e of c)l.has(e.node)||l.miss(e.node,e.label);for(let e of c){if(!e.deviceId)continue;let t=l.rows().find(t=>t.node===e.node);t?.missed?await o.record(n(e.deviceId,r,i)):t?.ok&&await o.drop(e.deviceId,v(e.deviceId,r))}return!t&&l.allOk?null:l}catch{return t}}var E=!1;function ge(){if(E||typeof document>`u`)return;E=!0;let e=document.createElement(`style`);e.textContent=D,document.head.appendChild(e)}var D=`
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
`,O=e({DURATIONS:()=>A,LoopBuilder:()=>R,durationIndex:()=>N,loopCompile:()=>I,loopLibrary:()=>L,loopScenes:()=>_e,memberList:()=>z,openLoopBuilderSheet:()=>B,setLoopCompiler:()=>F,storePlan:()=>ye});async function _e(){let{sceneStore:e}=await d(async()=>{let{sceneStore:e}=await import(`./app-startup-CV6tkwId.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var k=[`effects`,`timing`,`order`,`review`],A=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],j=60,M=32;function ve(e){let t=e.trim();for(;new TextEncoder().encode(t).length>M;)t=[...t].slice(0,-1).join(``);return t}function N(e){let t=0;for(let[n,r]of A.entries())Math.abs(r-e)<Math.abs(A[t]-e)&&(t=n);return t}function ye(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var P=null;function F(e){P=e}async function I(e){return P?P(e):{ok:!1}}async function L(){let{effectStore:e}=await d(async()=>{let{effectStore:e}=await import(`./app-startup-CV6tkwId.js`).then(e=>e.Cn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function R(e){me(),he(),ge();let n=e.client,o=document.createElement(`div`);o.className=`lp-builder`;let d=e.loop!==null,v=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:m(pe(e.usedIds.map(e=>({id:e})))),x=v.entries[0]?.durationS??300,C=`effects`,w=null,E=new Map,D=new Map,O=()=>(n.welcome?.features??[]).includes(u),M=!1,P=``,F=!1,R=null,B=!1,be=!1,V=_(n),xe=e=>w?.effects.find(t=>t.effectId===e)?.name||E.get(e)?.name||e,H=e=>w?.effects.some(t=>t.effectId===e)??!1,Se=e=>D.get(e)?.name||e,U=e=>e.sceneId?`Scene ${Se(e.sceneId)}`:xe(e.effectId),W=()=>ye(v.entries,w??{effects:[],capacity:16},E);function G(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function K(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${d?`Editing a loop`:`New loop`} · step ${k.indexOf(C)+1} of ${k.length}`,e}function q(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function J(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(l({label:n,variant:`quiet`,disabled:M,onClick:t})),e&&r.append(e),r}function Y(e){C=e,P=``,$(),o.scrollIntoView?.({block:`start`})}function X(e=`Next`,t=!1){return l({label:e,variant:`primary`,disabled:M||t,onClick:()=>Y(k[k.indexOf(C)+1]??`review`)})}function Z(){let t=k.indexOf(C);t<=0?e.onDone(null):Y(k[t-1])}function Ce(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=V.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=w?.capacity||16,i=w?.effects.length??0,a=W(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,fe(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=w===null?`Reading the lamp's effect store…`:fe(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function we(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=U(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:H(e.effectId)?`Stored on the lamp`:E.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==x&&c.push(`plays ${b(e.durationS)}`),e.crossfadeMs>0&&c.push(`${p(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:H(e.effectId)?`stored`:E.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Me(t)),n}function Te(){let e=[K(),...G(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Ce()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,v.entries.forEach((e,n)=>t.append(we(e,n))),v.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=v.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(l({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:M||n||!w,onClick:()=>Pe()}),l({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>Ie()})),O()&&r.append(l({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>Fe()})),e.push(r),n&&e.push(q(`A loop holds up to 16 effects.`));let i=W();return i.missing.length>0&&e.push(q(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(J(X(`Next`,v.entries.length===0||!i.fits),Z,d?`Cancel`:`Back`)),e}function Ee(){let e=[K(),...G(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=ae(Math.min(...v.entries.map(e=>e.durationS),x)),r=y({label:`Each effect plays for`,min:0,max:A.length-1,step:1,value:N(x),format:e=>b(A[e]??300),onInput:e=>{let t=A[e]??300;for(let e of v.entries)e.durationS===x&&(e.durationS=t);x=t},onChange:()=>$()}),i=Math.round(te(v,{crossfadeMs:0})/1e3),o=y({label:`Crossfade`,min:1,max:j,step:1,value:Math.max(1,Math.min(j,i)),format:e=>p(e*1e3),onInput:e=>{v.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=f({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(v.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),t.append(r.el,o.el,s.el),e.push(t);let c=a({...v,name:v.name||`x`});return c&&/crossfade/.test(c)&&e.push(q(`${c} (at most ${p(n)} here).`,!0)),e.push(J(X(`Next`,!!c),Z)),e}function De(){let e=[K(),...G(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!v.shuffle,()=>v.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,v.shuffle,()=>v.shuffle=!0)),e.push(n,J(X(),Z)),e}function Oe(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${v.entries.map(e=>`${U(e)} ${b(e.durationS)}`).join(`, `)}`);for(let t of c(v)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?U(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${b(h(v))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function ke(){let e=[K(),...G(d?`Check and save the loop`:`Name and save the loop`)],t=f({label:`Name`,value:v.name,placeholder:`e.g. Evening`,onInput:e=>{v.name=oe(e),r.disabled=M||!v.name}});t.input.maxLength=24,e.push(t.el,q(ne(v)),Oe()),V.kind===`mesh`&&e.push(q(`Saved on ${re(V)}: every fixture plays it in step.`));let n=W();n.ids.length>0&&e.push(q(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${V.kind===`mesh`?`s`:``}.`)),P&&e.push(q(P,F));let r=l({label:M?`Saving…`:`Save loop`,variant:`primary`,disabled:M||!v.name||!n.fits,onClick:()=>void Be(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(l({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:M||!v.name||!n.fits,onClick:()=>void Be(!0)})),B&&i.append(l({label:`Stop`,variant:`quiet`,disabled:M,onClick:()=>void Ve()})),e.push(i,J(r,Z)),d){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(l({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:M,onClick:()=>void He()})),e.push(t)}return e}function Ae(){return[...G(`Saving the loop…`),q(P||`Working…`)]}function je(){let t=R,n=[...G(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(z(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(l({label:`Done`,variant:`primary`,onClick:()=>e.onDone(v)})),n.push(r),n}function Me(e){let r=v.entries[e];if(!r)return;let i=t(U(r),{onClose:()=>$()});i.body.classList.add(`lp-entry-sheet`);let a=null,o=()=>{let e=v.entries.indexOf(r);i.body.replaceChildren();let t=r.durationS!==x,n=y({label:`Plays for`,min:0,max:A.length-1,step:1,value:N(r.durationS),format:e=>`${b(A[e]??x)}${(A[e]??x)===x?` (like the others)`:``}`,onInput:e=>r.durationS=A[e]??x}),c=Math.round(r.crossfadeMs/1e3),u=y({label:`Fades in over`,min:0,max:j,step:1,value:Math.min(j,c),format:e=>e===0?`The loop's (${p(te(v,{crossfadeMs:0}))})`:p(e*1e3),onInput:e=>r.crossfadeMs=Math.round(e)*1e3}),ee=y({label:`Brightness`,min:0,max:100,step:1,value:Math.round(r.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>r.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(n.el,u.el,ee.el),i.body.append(d),t&&i.body.append(q(`Plays longer or shorter than the others (${b(x)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let m=document.createElement(`div`);m.className=`pw-list`;let h=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile`,n.setAttribute(`aria-pressed`,String(r.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,n.append(i),n.addEventListener(`click`,()=>{r.keypoint=t,o()}),n};if(m.append(h(`Its own defaults`,``)),a===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=H(r.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,m.append(e)}else{for(let e of a)m.append(h(e,e));if(a.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,m.append(e)}}r.sceneId||i.body.append(f,m);let g=document.createElement(`div`);g.className=`pw-actions`,g.append(l({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),l({label:`Play later`,variant:`quiet`,disabled:e>=v.entries.length-1,onClick:()=>s(e,1)}));let ne=l({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{v.entries.splice(v.entries.indexOf(r),1),i.close()}}),re=l({label:`Done`,variant:`primary`,block:!0,onClick:()=>i.close()}),_=document.createElement(`div`);_.className=`lp-sheet-stack`,_.append(g,re,ne),i.body.append(_)},s=(e,t)=>{let n=e+t;if(n<0||n>=v.entries.length)return;let[r]=v.entries.splice(e,1);v.entries.splice(n,0,r),o()};o(),!r.sceneId&&H(r.effectId)&&n.listKeypoints&&n.listKeypoints(0,r.effectId).then(e=>{a=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>a=[]).then(o)}function Ne(e,n,r){let i=t(e,{onClose:()=>$()}),a=document.createElement(`div`);a.className=`pw-list`;for(let e of n){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let r=document.createElement(`span`);r.className=`pw-tile-name`,r.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(r,o),t.append(n),t.addEventListener(`click`,()=>{v.entries.push(ie(e.id,x)),i.close()}),a.append(t)}if(n.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=r,a.append(e)}i.body.append(a)}function Pe(){Ne(`Add from the lamp`,(w?.effects??[]).map(e=>({id:e.effectId,name:e.name||E.get(e.effectId)?.name||e.effectId,hint:v.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Fe(){let e=t(`Cue a scene`,{onClose:()=>$()}),n=document.createElement(`div`);n.className=`pw-list`;for(let t of D.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=t.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${t.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{v.entries.push(de(t.id,x)),e.close()}),n.append(r)}if(D.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,n.append(e)}e.body.append(n)}function Ie(){let e=W();Ne(`Add from your library`,[...E.values()].filter(e=>!H(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>V.kind===`mesh`&&typeof n.meshSend==`function`;async function Le(t){let r=W().ids,i=e.compile??I;for(let[e,a]of r.entries()){let o=E.get(a);P=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${r.length})…`,$();let s=await i(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=ve(o.name);if(Q()&&n.meshStoreEffect){let{mesh:e}=await n.meshStoreEffect(a,c,s.bytecode);t?.add(e,n.meshState?.node??0)}else await n.storeEffect(a,c,s.bytecode)}r.length>0&&(w=s(await n.listStoredEffects()))}async function Re(e){if(P=`Writing the loop…`,$(),Q()){let t=a(v);if(t)throw Error(t);for(let t of r(v,1))await S(n,{type:`set_loop`,...t},e)}else await ee(n,v,8)}async function ze(e){P=`Starting it…`,$();let t=ue(`play`,{loopId:v.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await S(n,{type:`loop_control`,...t},e);else{let e=ce((await n.loopControl(t)).result);if(e)throw Error(e)}B=!0}async function Be(t){if(M)return;v.name=oe(v.name);let r=a(v);if(r){P=r,F=!0,$();return}M=!0,F=!1,C=`saving`,P=``,$();let o=Q()?new g:null;try{o&&await se(n),await Le(o),await Re(o),t&&await ze(o);let r=await T(n,o,{item:`loop`,itemId:v.id,name:v.name});M=!1,r?(R=r,Y(`result`)):e.onDone(v)}catch(e){M=!1,P=`Couldn't save: ${e instanceof Error?i(e):String(e)}`,F=!0,C=`review`,$()}}async function Ve(){M=!0,$();try{let e=ue(`stop`);Q()?await S(n,{type:`loop_control`,...e},new g):await n.loopControl(e),B=!1,P=`Stopped. The lamp stays on the effect it was showing.`,F=!1}catch(e){P=`Couldn't stop it: ${i(e)}`,F=!0}finally{M=!1,$()}}async function He(){if(await le({title:`Delete this loop?`,message:`“${v.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){M=!0,$();try{let t=Q()?new g:null;if(t)await S(n,{type:`delete_loop`,id:v.id},t);else{let e=await n.deleteLoop({id:v.id}),t=ce(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await T(n,t,{item:`loop`,itemId:v.id,name:v.name,deleted:!0}),M=!1,e.onDone(null)}catch(e){M=!1,P=`Couldn't delete it: ${i(e)}`,F=!0,$()}}}function $(){if(be)return;let e;switch(C){case`timing`:e=Ee();break;case`order`:e=De();break;case`review`:e=ke();break;case`saving`:e=Ae();break;case`result`:e=je();break;default:e=Te()}o.replaceChildren(...e)}return $(),(async()=>{let[t,r,i,a]=await Promise.all([n.listStoredEffects().then(s).catch(()=>s({effects:[],capacity:16})),(e.library??L)().catch(()=>[]),n.getLoops(0).catch(()=>null),O()?(e.scenes??_e)().catch(()=>[]):Promise.resolve([])]);w=t;for(let e of a)D.set(e.id,e);for(let e of r)E.set(e.id,e);B=d&&i?.now.loopId===v.id,$()})(),{el:o,destroy:()=>{be=!0}}}function z(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function B(e){let n=!1,r=t(e.loop?`Edit loop`:`New loop`,{onClose:()=>{i.destroy(),n||(n=!0,e.onDone(null))}});r.body.classList.add(`lp-sheet`);let i=R({...e,onDone:t=>{n||(n=!0,e.onDone(t),r.close())}});r.body.append(i.el)}export{z as a,T as c,L as i,he as l,O as n,B as o,I as r,ge as s,R as t};