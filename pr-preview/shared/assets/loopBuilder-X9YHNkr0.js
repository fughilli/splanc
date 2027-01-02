const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-CL7XF6ks.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-DyYCl_wz.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Au as t,Cc as n,D as r,E as i,Ec as a,Eu as o,Hl as s,Jl as c,Ql as l,Sc as u,Tc as d,Vs as f,Wl as p,Xc as m,_c as h,ci as g,di as _,fc as v,fi as ee,gc as y,hc as te,ic as ne,ku as b,lc as re,li as ie,mc as ae,oc as x,ou as oe,rc as se,sc as ce,si as S,tu as C,uc as le,ui as w,vc as ue,xc as de}from"./app-startup-CL7XF6ks.js";import{t as fe}from"./power.css-B95FOfg4.js";var T=!1;function pe(){if(T||typeof document>`u`)return;T=!0;let e=document.createElement(`style`);e.textContent=E,document.head.appendChild(e)}var E=`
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
`;async function D(e,n,r,i=Date.now()){if(n?.error||!n&&!e.meshAll)return n;try{let a=e.meshState?.node??0,s=await S.get((e.meshState?.meshId??0)>>>0);if(!s||!a)return n;let c=s.members.filter(e=>e.node!==a&&e.label!==`Splanc bridge`&&!s.revoked.includes(e.keyHash)),l=n??new g;n||l.add({members:[]},a);for(let e of c)l.has(e.node)||l.miss(e.node,e.label);for(let e of c){if(!e.deviceId)continue;let n=l.rows().find(t=>t.node===e.node);n?.missed?await o.record(b(e.deviceId,r,i)):n?.ok&&await o.drop(e.deviceId,t(e.deviceId,r))}return!n&&l.allOk?null:l}catch{return n}}var O=!1;function me(){if(O||typeof document>`u`)return;O=!0;let e=document.createElement(`style`);e.textContent=k,document.head.appendChild(e)}var k=`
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
`,he=e({DURATIONS:()=>j,LoopBuilder:()=>z,durationIndex:()=>P,loopCompile:()=>L,loopLibrary:()=>R,loopScenes:()=>ge,memberList:()=>B,openLoopBuilderSheet:()=>V,setLoopCompiler:()=>I,storePlan:()=>ve});async function ge(){let{sceneStore:e}=await s(async()=>{let{sceneStore:e}=await import(`./app-startup-CL7XF6ks.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var A=[`effects`,`timing`,`order`,`review`],j=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],M=60,N=32;function _e(e){let t=e.trim();for(;new TextEncoder().encode(t).length>N;)t=[...t].slice(0,-1).join(``);return t}function P(e){let t=0;for(let[n,r]of j.entries())Math.abs(r-e)<Math.abs(j[t]-e)&&(t=n);return t}function ve(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var F=null;function I(e){F=e}async function L(e){return F?F(e):{ok:!1}}async function R(){let{effectStore:e}=await s(async()=>{let{effectStore:e}=await import(`./app-startup-CL7XF6ks.js`).then(e=>e.Cn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function z(e){fe(),pe(),me();let t=e.client,o=document.createElement(`div`);o.className=`lp-builder`;let s=e.loop!==null,b=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:y(ue(e.usedIds.map(e=>({id:e})))),S=b.entries[0]?.durationS??300,T=`effects`,E=null,O=new Map,k=new Map,he=()=>(t.welcome?.features??[]).includes(f),N=!1,F=``,I=!1,z=null,V=!1,ye=!1,H=ee(t),be=e=>E?.effects.find(t=>t.effectId===e)?.name||O.get(e)?.name||e,U=e=>E?.effects.some(t=>t.effectId===e)??!1,xe=e=>k.get(e)?.name||e,W=e=>e.sceneId?`Scene ${xe(e.sceneId)}`:be(e.effectId),G=()=>ve(b.entries,E??{effects:[],capacity:16},O);function K(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function q(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${s?`Editing a loop`:`New loop`} · step ${A.indexOf(T)+1} of ${A.length}`,e}function J(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function Y(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(p({label:n,variant:`quiet`,disabled:N,onClick:t})),e&&r.append(e),r}function Se(e){T=e,F=``,$(),o.scrollIntoView?.({block:`start`})}function X(e=`Next`,t=!1){return p({label:e,variant:`primary`,disabled:N||t,onClick:()=>Se(A[A.indexOf(T)+1]??`review`)})}function Z(){let t=A.indexOf(T);t<=0?e.onDone(null):Se(A[t-1])}function Ce(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=H.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let r=document.createElement(`div`);r.className=`lp-store-bar`;let i=E?.capacity||16,a=E?.effects.length??0,o=G(),s=document.createElement(`span`);s.className=`lp-store-used`,s.style.width=`${Math.min(100,a/i*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!o.fits),c.style.left=`${Math.min(100,a/i*100)}%`,c.style.width=`${Math.min(100-a/i*100,o.ids.length/i*100)}%`,r.append(s,c),r.setAttribute(`role`,`img`),r.setAttribute(`aria-label`,n(a,i));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=E===null?`Reading the lamp's effect store…`:n(a,i);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${i} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,r,l,u),o.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!o.fits),t.textContent=o.fits?`Saving stores ${o.ids.length} more (${o.free-o.ids.length} left after).`:`This loop needs ${o.ids.length} more places, and only ${o.free} ${o.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function we(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=W(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:U(e.effectId)?`Stored on the lamp`:O.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==S&&c.push(`plays ${x(e.durationS)}`),e.crossfadeMs>0&&c.push(`${m(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:U(e.effectId)?`stored`:O.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Me(t)),n}function Te(){let e=[q(),...K(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Ce()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,b.entries.forEach((e,n)=>t.append(we(e,n))),b.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=b.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(p({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:N||n||!E,onClick:()=>Pe()}),p({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>Ie()})),he()&&r.append(p({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>Fe()})),e.push(r),n&&e.push(J(`A loop holds up to 16 effects.`));let i=G();return i.missing.length>0&&e.push(J(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(Y(X(`Next`,b.entries.length===0||!i.fits),Z,s?`Cancel`:`Back`)),e}function Ee(){let e=[q(),...K(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=ae(Math.min(...b.entries.map(e=>e.durationS),S)),r=C({label:`Each effect plays for`,min:0,max:j.length-1,step:1,value:P(S),format:e=>x(j[e]??300),onInput:e=>{let t=j[e]??300;for(let e of b.entries)e.durationS===S&&(e.durationS=t);S=t},onChange:()=>$()}),i=Math.round(ce(b,{crossfadeMs:0})/1e3),o=C({label:`Crossfade`,min:1,max:M,step:1,value:Math.max(1,Math.min(M,i)),format:e=>m(e*1e3),onInput:e=>{b.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=c({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(b.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),t.append(r.el,o.el,s.el),e.push(t);let l=a({...b,name:b.name||`x`});return l&&/crossfade/.test(l)&&e.push(J(`${l} (at most ${m(n)} here).`,!0)),e.push(Y(X(`Next`,!!l),Z)),e}function De(){let e=[q(),...K(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!b.shuffle,()=>b.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,b.shuffle,()=>b.shuffle=!0)),e.push(n,Y(X(),Z)),e}function Oe(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${b.entries.map(e=>`${W(e)} ${x(e.durationS)}`).join(`, `)}`);for(let t of d(b)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?W(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${x(ne(b))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function ke(){let e=[q(),...K(s?`Check and save the loop`:`Name and save the loop`)],t=c({label:`Name`,value:b.name,placeholder:`e.g. Evening`,onInput:e=>{b.name=se(e),r.disabled=N||!b.name}});t.input.maxLength=24,e.push(t.el,J(le(b)),Oe()),H.kind===`mesh`&&e.push(J(`Saved on ${_(H)}: every fixture plays it in step.`));let n=G();n.ids.length>0&&e.push(J(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${H.kind===`mesh`?`s`:``}.`)),F&&e.push(J(F,I));let r=p({label:N?`Saving…`:`Save loop`,variant:`primary`,disabled:N||!b.name||!n.fits,onClick:()=>void Be(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(p({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:N||!b.name||!n.fits,onClick:()=>void Be(!0)})),V&&i.append(p({label:`Stop`,variant:`quiet`,disabled:N,onClick:()=>void Ve()})),e.push(i,Y(r,Z)),s){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(p({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:N,onClick:()=>void He()})),e.push(t)}return e}function Ae(){return[...K(`Saving the loop…`),J(F||`Working…`)]}function je(){let t=z,n=[...K(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(B(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(p({label:`Done`,variant:`primary`,onClick:()=>e.onDone(b)})),n.push(r),n}function Me(e){let n=b.entries[e];if(!n)return;let r=l(W(n),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=b.entries.indexOf(n);r.body.replaceChildren();let t=n.durationS!==S,s=C({label:`Plays for`,min:0,max:j.length-1,step:1,value:P(n.durationS),format:e=>`${x(j[e]??S)}${(j[e]??S)===S?` (like the others)`:``}`,onInput:e=>n.durationS=j[e]??S}),c=Math.round(n.crossfadeMs/1e3),l=C({label:`Fades in over`,min:0,max:M,step:1,value:Math.min(M,c),format:e=>e===0?`The loop's (${m(ce(b,{crossfadeMs:0}))})`:m(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),u=C({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(s.el,l.el,u.el),r.body.append(d),t&&r.body.append(J(`Plays longer or shorter than the others (${x(S)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let h=document.createElement(`div`);h.className=`pw-list`;let g=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,a()}),r};if(h.append(g(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=U(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,h.append(e)}else{for(let e of i)h.append(g(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,h.append(e)}}n.sceneId||r.body.append(f,h);let _=document.createElement(`div`);_.className=`pw-actions`,_.append(p({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>o(e,-1)}),p({label:`Play later`,variant:`quiet`,disabled:e>=b.entries.length-1,onClick:()=>o(e,1)}));let v=p({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{b.entries.splice(b.entries.indexOf(n),1),r.close()}}),ee=p({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),y=document.createElement(`div`);y.className=`lp-sheet-stack`,y.append(_,ee,v),r.body.append(y)},o=(e,t)=>{let n=e+t;if(n<0||n>=b.entries.length)return;let[r]=b.entries.splice(e,1);b.entries.splice(n,0,r),a()};a(),!n.sceneId&&U(n.effectId)&&t.listKeypoints&&t.listKeypoints(0,n.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function Ne(e,t,n){let r=l(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{b.entries.push(te(e.id,S)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Pe(){Ne(`Add from the lamp`,(E?.effects??[]).map(e=>({id:e.effectId,name:e.name||O.get(e.effectId)?.name||e.effectId,hint:b.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Fe(){let e=l(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of k.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{b.entries.push(h(n.id,S)),e.close()}),t.append(r)}if(k.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Ie(){let e=G();Ne(`Add from your library`,[...O.values()].filter(e=>!U(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>H.kind===`mesh`&&typeof t.meshSend==`function`;async function Le(n){let r=G().ids,a=e.compile??L;for(let[e,i]of r.entries()){let o=O.get(i);F=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${r.length})…`,$();let s=await a(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=_e(o.name);if(Q()&&t.meshStoreEffect){let{mesh:e}=await t.meshStoreEffect(i,c,s.bytecode);n?.add(e,t.meshState?.node??0)}else await t.storeEffect(i,c,s.bytecode)}r.length>0&&(E=i(await t.listStoredEffects()))}async function Re(e){if(F=`Writing the loop…`,$(),Q()){let n=a(b);if(n)throw Error(n);for(let n of u(b,1))await w(t,{type:`set_loop`,...n},e)}else await de(t,b,8)}async function ze(e){F=`Starting it…`,$();let n=re(`play`,{loopId:b.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await w(t,{type:`loop_control`,...n},e);else{let e=v((await t.loopControl(n)).result);if(e)throw Error(e)}V=!0}async function Be(n){if(N)return;b.name=se(b.name);let i=a(b);if(i){F=i,I=!0,$();return}N=!0,I=!1,T=`saving`,F=``,$();let o=Q()?new g:null;try{o&&await ie(t),await Le(o),await Re(o),n&&await ze(o);let r=await D(t,o,{item:`loop`,itemId:b.id,name:b.name});N=!1,r?(z=r,Se(`result`)):e.onDone(b)}catch(e){N=!1,F=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,I=!0,T=`review`,$()}}async function Ve(){N=!0,$();try{let e=re(`stop`);Q()?await w(t,{type:`loop_control`,...e},new g):await t.loopControl(e),V=!1,F=`Stopped. The lamp stays on the effect it was showing.`,I=!1}catch(e){F=`Couldn't stop it: ${r(e)}`,I=!0}finally{N=!1,$()}}async function He(){if(await oe({title:`Delete this loop?`,message:`“${b.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){N=!0,$();try{let n=Q()?new g:null;if(n)await w(t,{type:`delete_loop`,id:b.id},n);else{let e=await t.deleteLoop({id:b.id}),n=v(e.result);if(n&&e.result!==`not_found`)throw Error(n)}await D(t,n,{item:`loop`,itemId:b.id,name:b.name,deleted:!0}),N=!1,e.onDone(null)}catch(e){N=!1,F=`Couldn't delete it: ${r(e)}`,I=!0,$()}}}function $(){if(ye)return;let e;switch(T){case`timing`:e=Ee();break;case`order`:e=De();break;case`review`:e=ke();break;case`saving`:e=Ae();break;case`result`:e=je();break;default:e=Te()}o.replaceChildren(...e)}return $(),(async()=>{let[n,r,a,o]=await Promise.all([t.listStoredEffects().then(i).catch(()=>i({effects:[],capacity:16})),(e.library??R)().catch(()=>[]),t.getLoops(0).catch(()=>null),he()?(e.scenes??ge)().catch(()=>[]):Promise.resolve([])]);E=n;for(let e of o)k.set(e.id,e);for(let e of r)O.set(e.id,e);V=s&&a?.now.loopId===b.id,$()})(),{el:o,destroy:()=>{ye=!0}}}function B(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function V(e){let t=!1,n=l(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=z({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{B as a,D as c,R as i,pe as l,he as n,V as o,L as r,me as s,z as t};