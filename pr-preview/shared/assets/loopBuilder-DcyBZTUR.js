const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-DZGUCt18.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-BUkzAVha.js","./app-startup-CxB3XXaE.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$s as t,Bs as n,D as r,E as i,Gl as a,Jl as o,Ks as s,Nc as c,Qs as l,Tl as ee,Us as u,Vs as te,Ws as ne,Yl as d,Ys as f,Zs as p,_l as m,ac as h,bl as g,cc as re,ec as ie,ic as _,lc as v,ll as y,ni as b,oc as ae,pl as oe,qs as se,sl as x,tc as ce,ws as le}from"./app-startup-DZGUCt18.js";import{t as ue}from"./power.css-B95FOfg4.js";import{i as de,n as S,r as fe,t as C}from"./groupWrite-DiJNRFKu.js";var w=!1;function pe(){if(w||typeof document>`u`)return;w=!0;let e=document.createElement(`style`);e.textContent=T,document.head.appendChild(e)}var T=`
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
`;async function E(e,t,n,r=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let i=e.meshState?.node??0,s=await b.get((e.meshState?.meshId??0)>>>0);if(!s||!i)return t;let c=s.members.filter(e=>e.node!==i&&e.label!==`Splanc bridge`&&!s.revoked.includes(e.keyHash)),l=t??new C;t||l.add({members:[]},i);for(let e of c)l.has(e.node)||l.miss(e.node,e.label);for(let e of c){if(!e.deviceId)continue;let t=l.rows().find(t=>t.node===e.node);t?.missed?await a.record(o(e.deviceId,n,r)):t?.ok&&await a.drop(e.deviceId,d(e.deviceId,n))}return!t&&l.allOk?null:l}catch{return t}}var D=!1;function me(){if(D||typeof document>`u`)return;D=!0;let e=document.createElement(`style`);e.textContent=O,document.head.appendChild(e)}var O=`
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
`,he=e({DURATIONS:()=>A,LoopBuilder:()=>R,durationIndex:()=>N,loopCompile:()=>I,loopLibrary:()=>L,loopScenes:()=>ge,memberList:()=>z,openLoopBuilderSheet:()=>B,setLoopCompiler:()=>F,storePlan:()=>ve});async function ge(){let{sceneStore:e}=await x(async()=>{let{sceneStore:e}=await import(`./app-startup-DZGUCt18.js`).then(e=>e.Tt);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var k=[`effects`,`timing`,`order`,`review`],A=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],j=60,M=32;function _e(e){let t=e.trim();for(;new TextEncoder().encode(t).length>M;)t=[...t].slice(0,-1).join(``);return t}function N(e){let t=0;for(let[n,r]of A.entries())Math.abs(r-e)<Math.abs(A[t]-e)&&(t=n);return t}function ve(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var P=null;function F(e){P=e}async function I(e){return P?P(e):{ok:!1}}async function L(){let{effectStore:e}=await x(async()=>{let{effectStore:e}=await import(`./app-startup-DZGUCt18.js`).then(e=>e.bn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function R(e){ue(),pe(),me();let a=e.client,o=document.createElement(`div`);o.className=`lp-builder`;let d=e.loop!==null,b=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:t(ce(e.usedIds.map(e=>({id:e})))),x=b.entries[0]?.durationS??300,w=`effects`,T=null,D=new Map,O=new Map,he=()=>(a.welcome?.features??[]).includes(le),M=!1,P=``,F=!1,R=null,B=!1,ye=!1,V=de(a),be=e=>T?.effects.find(t=>t.effectId===e)?.name||D.get(e)?.name||e,H=e=>T?.effects.some(t=>t.effectId===e)??!1,xe=e=>O.get(e)?.name||e,U=e=>e.sceneId?`Scene ${xe(e.sceneId)}`:be(e.effectId),W=()=>ve(b.entries,T??{effects:[],capacity:16},D);function G(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function K(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${d?`Editing a loop`:`New loop`} · step ${k.indexOf(w)+1} of ${k.length}`,e}function q(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function J(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(y({label:n,variant:`quiet`,disabled:M,onClick:t})),e&&r.append(e),r}function Y(e){w=e,P=``,$(),o.scrollIntoView?.({block:`start`})}function X(e=`Next`,t=!1){return y({label:e,variant:`primary`,disabled:M||t,onClick:()=>Y(k[k.indexOf(w)+1]??`review`)})}function Z(){let t=k.indexOf(w);t<=0?e.onDone(null):Y(k[t-1])}function Se(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=V.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=T?.capacity||16,i=T?.effects.length??0,a=W(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,ae(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=T===null?`Reading the lamp's effect store…`:ae(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Ce(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=U(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:H(e.effectId)?`Stored on the lamp`:D.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,l=[];return e.durationS!==x&&l.push(`plays ${u(e.durationS)}`),e.crossfadeMs>0&&l.push(`${c(e.crossfadeMs)} fade in`),e.keypoint&&l.push(`look “${e.keypoint}”`),e.brightness>0&&l.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...l].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:H(e.effectId)?`stored`:D.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>je(t)),n}function we(){let e=[K(),...G(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Se()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,b.entries.forEach((e,n)=>t.append(Ce(e,n))),b.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=b.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(y({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:M||n||!T,onClick:()=>Ne()}),y({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>Fe()})),he()&&r.append(y({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>Pe()})),e.push(r),n&&e.push(q(`A loop holds up to 16 effects.`));let i=W();return i.missing.length>0&&e.push(q(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(J(X(`Next`,b.entries.length===0||!i.fits),Z,d?`Cancel`:`Back`)),e}function Te(){let e=[K(),...G(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=p(Math.min(...b.entries.map(e=>e.durationS),x)),r=g({label:`Each effect plays for`,min:0,max:A.length-1,step:1,value:N(x),format:e=>u(A[e]??300),onInput:e=>{let t=A[e]??300;for(let e of b.entries)e.durationS===x&&(e.durationS=t);x=t},onChange:()=>$()}),i=Math.round(ne(b,{crossfadeMs:0})/1e3),a=g({label:`Crossfade`,min:1,max:j,step:1,value:Math.max(1,Math.min(j,i)),format:e=>c(e*1e3),onInput:e=>{b.crossfadeMs=Math.round(e)*1e3,o.input.value=String(Math.round(e))},onChange:()=>$()}),o=oe({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(b.crossfadeMs=t*1e3)}});o.input.inputMode=`numeric`,o.input.addEventListener(`change`,()=>$()),t.append(r.el,a.el,o.el),e.push(t);let s=v({...b,name:b.name||`x`});return s&&/crossfade/.test(s)&&e.push(q(`${s} (at most ${c(n)} here).`,!0)),e.push(J(X(`Next`,!!s),Z)),e}function Ee(){let e=[K(),...G(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!b.shuffle,()=>b.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,b.shuffle,()=>b.shuffle=!0)),e.push(n,J(X(),Z)),e}function De(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${b.entries.map(e=>`${U(e)} ${u(e.durationS)}`).join(`, `)}`);for(let t of re(b)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?U(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${u(te(b))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Oe(){let e=[K(),...G(d?`Check and save the loop`:`Name and save the loop`)],t=oe({label:`Name`,value:b.name,placeholder:`e.g. Evening`,onInput:e=>{b.name=n(e),i.disabled=M||!b.name}});t.input.maxLength=24,e.push(t.el,q(se(b)),De()),V.kind===`mesh`&&e.push(q(`Saved on ${fe(V)}: every fixture plays it in step.`));let r=W();r.ids.length>0&&e.push(q(`Saving first stores ${r.ids.length} effect${r.ids.length===1?``:`s`} from your library on the lamp${V.kind===`mesh`?`s`:``}.`)),P&&e.push(q(P,F));let i=y({label:M?`Saving…`:`Save loop`,variant:`primary`,disabled:M||!b.name||!r.fits,onClick:()=>void ze(!1)}),a=document.createElement(`div`);if(a.className=`pw-actions`,a.append(y({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:M||!b.name||!r.fits,onClick:()=>void ze(!0)})),B&&a.append(y({label:`Stop`,variant:`quiet`,disabled:M,onClick:()=>void Be()})),e.push(a,J(i,Z)),d){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(y({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:M,onClick:()=>void Ve()})),e.push(t)}return e}function ke(){return[...G(`Saving the loop…`),q(P||`Working…`)]}function Ae(){let t=R,n=[...G(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(z(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(y({label:`Done`,variant:`primary`,onClick:()=>e.onDone(b)})),n.push(r),n}function je(e){let t=b.entries[e];if(!t)return;let n=m(U(t),{onClose:()=>$()});n.body.classList.add(`lp-entry-sheet`);let r=null,i=()=>{let e=b.entries.indexOf(t);n.body.replaceChildren();let a=t.durationS!==x,s=g({label:`Plays for`,min:0,max:A.length-1,step:1,value:N(t.durationS),format:e=>`${u(A[e]??x)}${(A[e]??x)===x?` (like the others)`:``}`,onInput:e=>t.durationS=A[e]??x}),l=Math.round(t.crossfadeMs/1e3),ee=g({label:`Fades in over`,min:0,max:j,step:1,value:Math.min(j,l),format:e=>e===0?`The loop's (${c(ne(b,{crossfadeMs:0}))})`:c(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),te=g({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(s.el,ee.el,te.el),n.body.append(d),a&&n.body.append(q(`Plays longer or shorter than the others (${u(x)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let p=document.createElement(`div`);p.className=`pw-list`;let m=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let a=document.createElement(`span`);return a.className=`pw-tile-name`,a.textContent=e,r.append(a),r.addEventListener(`click`,()=>{t.keypoint=n,i()}),r};if(p.append(m(`Its own defaults`,``)),r===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=H(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,p.append(e)}else{for(let e of r)p.append(m(e,e));if(r.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,p.append(e)}}t.sceneId||n.body.append(f,p);let h=document.createElement(`div`);h.className=`pw-actions`,h.append(y({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>o(e,-1)}),y({label:`Play later`,variant:`quiet`,disabled:e>=b.entries.length-1,onClick:()=>o(e,1)}));let re=y({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{b.entries.splice(b.entries.indexOf(t),1),n.close()}}),ie=y({label:`Done`,variant:`primary`,block:!0,onClick:()=>n.close()}),_=document.createElement(`div`);_.className=`lp-sheet-stack`,_.append(h,ie,re),n.body.append(_)},o=(e,t)=>{let n=e+t;if(n<0||n>=b.entries.length)return;let[r]=b.entries.splice(e,1);b.entries.splice(n,0,r),i()};i(),!t.sceneId&&H(t.effectId)&&a.listKeypoints&&a.listKeypoints(0,t.effectId).then(e=>{r=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>r=[]).then(i)}function Me(e,t,n){let r=m(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{b.entries.push(l(e.id,x)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Ne(){Me(`Add from the lamp`,(T?.effects??[]).map(e=>({id:e.effectId,name:e.name||D.get(e.effectId)?.name||e.effectId,hint:b.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Pe(){let e=m(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of O.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{b.entries.push(ie(n.id,x)),e.close()}),t.append(r)}if(O.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Fe(){let e=W();Me(`Add from your library`,[...D.values()].filter(e=>!H(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>V.kind===`mesh`&&typeof a.meshSend==`function`;async function Ie(t){let n=W().ids,r=e.compile??I;for(let[e,i]of n.entries()){let o=D.get(i);P=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let s=await r(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=_e(o.name);if(Q()&&a.meshStoreEffect){let{mesh:e}=await a.meshStoreEffect(i,c,s.bytecode);t?.add(e,a.meshState?.node??0)}else await a.storeEffect(i,c,s.bytecode)}n.length>0&&(T=i(await a.listStoredEffects()))}async function Le(e){if(P=`Writing the loop…`,$(),Q()){let t=v(b);if(t)throw Error(t);for(let t of h(b,1))await S(a,{type:`set_loop`,...t},e)}else await _(a,b,8)}async function Re(e){P=`Starting it…`,$();let t=s(`play`,{loopId:b.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await S(a,{type:`loop_control`,...t},e);else{let e=f((await a.loopControl(t)).result);if(e)throw Error(e)}B=!0}async function ze(t){if(M)return;b.name=n(b.name);let i=v(b);if(i){P=i,F=!0,$();return}M=!0,F=!1,w=`saving`;let o=Q()?new C:null;try{await Ie(o),await Le(o),t&&await Re(o);let n=await E(a,o,{item:`loop`,itemId:b.id,name:b.name});M=!1,n?(R=n,Y(`result`)):e.onDone(b)}catch(e){M=!1,P=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,F=!0,w=`review`,$()}}async function Be(){M=!0,$();try{let e=s(`stop`);Q()?await S(a,{type:`loop_control`,...e},new C):await a.loopControl(e),B=!1,P=`Stopped. The lamp stays on the effect it was showing.`,F=!1}catch(e){P=`Couldn't stop it: ${r(e)}`,F=!0}finally{M=!1,$()}}async function Ve(){if(await ee({title:`Delete this loop?`,message:`“${b.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){M=!0,$();try{let t=Q()?new C:null;if(t)await S(a,{type:`delete_loop`,id:b.id},t);else{let e=await a.deleteLoop({id:b.id}),t=f(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await E(a,t,{item:`loop`,itemId:b.id,name:b.name,deleted:!0}),M=!1,e.onDone(null)}catch(e){M=!1,P=`Couldn't delete it: ${r(e)}`,F=!0,$()}}}function $(){if(ye)return;let e;switch(w){case`timing`:e=Te();break;case`order`:e=Ee();break;case`review`:e=Oe();break;case`saving`:e=ke();break;case`result`:e=Ae();break;default:e=we()}o.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,o]=await Promise.all([a.listStoredEffects().then(i).catch(()=>i({effects:[],capacity:16})),(e.library??L)().catch(()=>[]),a.getLoops(0).catch(()=>null),he()?(e.scenes??ge)().catch(()=>[]):Promise.resolve([])]);T=t;for(let e of o)O.set(e.id,e);for(let e of n)D.set(e.id,e);B=d&&r?.now.loopId===b.id,$()})(),{el:o,destroy:()=>{ye=!0}}}function z(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function B(e){let t=!1,n=m(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=R({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{z as a,E as c,L as i,pe as l,he as n,B as o,I as r,me as s,R as t};