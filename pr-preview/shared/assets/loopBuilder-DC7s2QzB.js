const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-BMiDKRmP.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-BUkzAVha.js","./app-startup-CxB3XXaE.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bs as t,E as n,Gl as r,Gs as i,Hs as a,Is as o,Js as s,Ls as c,T as l,Us as ee,Vl as u,Wl as d,Xs as f,Ys as p,Zs as m,ac as h,al as g,bs as te,ec as ne,gl as _,ic as v,kc as y,ll as re,nc as ie,pl as b,qs as ae,rl as x,tc as oe,ti as S,xl as se,zs as C}from"./app-startup-BMiDKRmP.js";import{t as ce}from"./power.css-B95FOfg4.js";import{i as le,n as w,r as ue,t as T}from"./groupWrite-BiG9Pd5x.js";var E=!1;function de(){if(E||typeof document>`u`)return;E=!0;let e=document.createElement(`style`);e.textContent=D,document.head.appendChild(e)}var D=`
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
`;async function O(e,t,n,i=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let a=e.meshState?.node??0,o=await S.get((e.meshState?.meshId??0)>>>0);if(!o||!a)return t;let s=o.members.filter(e=>e.node!==a&&e.label!==`Splanc bridge`&&!o.revoked.includes(e.keyHash)),c=t??new T;t||c.add({members:[]},a);for(let e of s)c.has(e.node)||c.miss(e.node,e.label);for(let e of s){if(!e.deviceId)continue;let t=c.rows().find(t=>t.node===e.node);t?.missed?await u.record(d(e.deviceId,n,i)):t?.ok&&await u.drop(e.deviceId,r(e.deviceId,n))}return!t&&c.allOk?null:c}catch{return t}}var k=!1;function fe(){if(k||typeof document>`u`)return;k=!0;let e=document.createElement(`style`);e.textContent=A,document.head.appendChild(e)}var A=`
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
`,pe=e({DURATIONS:()=>M,LoopBuilder:()=>B,durationIndex:()=>F,loopCompile:()=>R,loopLibrary:()=>z,loopScenes:()=>me,memberList:()=>V,openLoopBuilderSheet:()=>H,setLoopCompiler:()=>L,storePlan:()=>ge});async function me(){let{sceneStore:e}=await x(async()=>{let{sceneStore:e}=await import(`./app-startup-BMiDKRmP.js`).then(e=>e.wt);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var j=[`effects`,`timing`,`order`,`review`],M=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],N=60,P=32;function he(e){let t=e.trim();for(;new TextEncoder().encode(t).length>P;)t=[...t].slice(0,-1).join(``);return t}function F(e){let t=0;for(let[n,r]of M.entries())Math.abs(r-e)<Math.abs(M[t]-e)&&(t=n);return t}function ge(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var I=null;function L(e){I=e}async function R(e){return I?I(e):{ok:!1}}async function z(){let{effectStore:e}=await x(async()=>{let{effectStore:e}=await import(`./app-startup-BMiDKRmP.js`).then(e=>e.yn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function B(e){ce(),de(),fe();let r=e.client,u=document.createElement(`div`);u.className=`lp-builder`;let d=e.loop!==null,x=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:p(m(e.usedIds.map(e=>({id:e})))),S=x.entries[0]?.durationS??300,E=`effects`,D=null,k=new Map,A=new Map,pe=()=>(r.welcome?.features??[]).includes(te),P=!1,I=``,L=!1,B=null,H=!1,_e=!1,U=le(r),ve=e=>D?.effects.find(t=>t.effectId===e)?.name||k.get(e)?.name||e,W=e=>D?.effects.some(t=>t.effectId===e)??!1,ye=e=>A.get(e)?.name||e,G=e=>e.sceneId?`Scene ${ye(e.sceneId)}`:ve(e.effectId),K=()=>ge(x.entries,D??{effects:[],capacity:16},k);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${d?`Editing a loop`:`New loop`} · step ${j.indexOf(E)+1} of ${j.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(g({label:n,variant:`quiet`,disabled:P,onClick:t})),e&&r.append(e),r}function be(e){E=e,I=``,$(),u.scrollIntoView?.({block:`start`})}function xe(e=`Next`,t=!1){return g({label:e,variant:`primary`,disabled:P||t,onClick:()=>be(j[j.indexOf(E)+1]??`review`)})}function Z(){let t=j.indexOf(E);t<=0?e.onDone(null):be(j[t-1])}function Se(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=D?.capacity||16,i=D?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,ie(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=D===null?`Reading the lamp's effect store…`:ie(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Ce(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=G(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:k.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==S&&c.push(`plays ${C(e.durationS)}`),e.crossfadeMs>0&&c.push(`${y(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:k.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>je(t)),n}function we(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Se()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,x.entries.forEach((e,n)=>t.append(Ce(e,n))),x.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=x.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(g({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:P||n||!D,onClick:()=>Ne()}),g({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:P||n,onClick:()=>Fe()})),pe()&&r.append(g({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:P||n,onClick:()=>Pe()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(xe(`Next`,x.entries.length===0||!i.fits),Z,d?`Cancel`:`Back`)),e}function Te(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],n=document.createElement(`div`);n.className=`pw-summary`;let r=ae(Math.min(...x.entries.map(e=>e.durationS),S)),i=_({label:`Each effect plays for`,min:0,max:M.length-1,step:1,value:F(S),format:e=>C(M[e]??300),onInput:e=>{let t=M[e]??300;for(let e of x.entries)e.durationS===S&&(e.durationS=t);S=t},onChange:()=>$()}),a=Math.round(t(x,{crossfadeMs:0})/1e3),o=_({label:`Crossfade`,min:1,max:N,step:1,value:Math.max(1,Math.min(N,a)),format:e=>y(e*1e3),onInput:e=>{x.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=re({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(a),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(x.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),n.append(i.el,o.el,s.el),e.push(n);let c=h({...x,name:x.name||`x`});return c&&/crossfade/.test(c)&&e.push(Y(`${c} (at most ${y(r)} here).`,!0)),e.push(X(xe(`Next`,!!c),Z)),e}function Ee(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!x.shuffle,()=>x.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,x.shuffle,()=>x.shuffle=!0)),e.push(n,X(xe(),Z)),e}function De(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${x.entries.map(e=>`${G(e)} ${C(e.durationS)}`).join(`, `)}`);for(let t of v(x)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${C(c(x))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Oe(){let e=[J(),...q(d?`Check and save the loop`:`Name and save the loop`)],t=re({label:`Name`,value:x.name,placeholder:`e.g. Evening`,onInput:e=>{x.name=o(e),r.disabled=P||!x.name}});t.input.maxLength=24,e.push(t.el,Y(ee(x)),De()),U.kind===`mesh`&&e.push(Y(`Saved on ${ue(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),I&&e.push(Y(I,L));let r=g({label:P?`Saving…`:`Save loop`,variant:`primary`,disabled:P||!x.name||!n.fits,onClick:()=>void ze(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(g({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:P||!x.name||!n.fits,onClick:()=>void ze(!0)})),H&&i.append(g({label:`Stop`,variant:`quiet`,disabled:P,onClick:()=>void Be()})),e.push(i,X(r,Z)),d){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(g({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:P,onClick:()=>void Ve()})),e.push(t)}return e}function ke(){return[...q(`Saving the loop…`),Y(I||`Working…`)]}function Ae(){let t=B,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(V(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(g({label:`Done`,variant:`primary`,onClick:()=>e.onDone(x)})),n.push(r),n}function je(e){let n=x.entries[e];if(!n)return;let i=b(G(n),{onClose:()=>$()});i.body.classList.add(`lp-entry-sheet`);let a=null,o=()=>{let e=x.entries.indexOf(n);i.body.replaceChildren();let r=n.durationS!==S,c=_({label:`Plays for`,min:0,max:M.length-1,step:1,value:F(n.durationS),format:e=>`${C(M[e]??S)}${(M[e]??S)===S?` (like the others)`:``}`,onInput:e=>n.durationS=M[e]??S}),l=Math.round(n.crossfadeMs/1e3),ee=_({label:`Fades in over`,min:0,max:N,step:1,value:Math.min(N,l),format:e=>e===0?`The loop's (${y(t(x,{crossfadeMs:0}))})`:y(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),u=_({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(c.el,ee.el,u.el),i.body.append(d),r&&i.body.append(Y(`Plays longer or shorter than the others (${C(S)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let p=document.createElement(`div`);p.className=`pw-list`;let m=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,o()}),r};if(p.append(m(`Its own defaults`,``)),a===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,p.append(e)}else{for(let e of a)p.append(m(e,e));if(a.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,p.append(e)}}n.sceneId||i.body.append(f,p);let h=document.createElement(`div`);h.className=`pw-actions`,h.append(g({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),g({label:`Play later`,variant:`quiet`,disabled:e>=x.entries.length-1,onClick:()=>s(e,1)}));let te=g({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{x.entries.splice(x.entries.indexOf(n),1),i.close()}}),ne=g({label:`Done`,variant:`primary`,block:!0,onClick:()=>i.close()}),v=document.createElement(`div`);v.className=`lp-sheet-stack`,v.append(h,ne,te),i.body.append(v)},s=(e,t)=>{let n=e+t;if(n<0||n>=x.entries.length)return;let[r]=x.entries.splice(e,1);x.entries.splice(n,0,r),o()};o(),!n.sceneId&&W(n.effectId)&&r.listKeypoints&&r.listKeypoints(0,n.effectId).then(e=>{a=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>a=[]).then(o)}function Me(e,t,n){let r=b(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{x.entries.push(s(e.id,S)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Ne(){Me(`Add from the lamp`,(D?.effects??[]).map(e=>({id:e.effectId,name:e.name||k.get(e.effectId)?.name||e.effectId,hint:x.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Pe(){let e=b(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of A.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{x.entries.push(f(n.id,S)),e.close()}),t.append(r)}if(A.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Fe(){let e=K();Me(`Add from your library`,[...k.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof r.meshSend==`function`;async function Ie(t){let n=K().ids,i=e.compile??R;for(let[e,a]of n.entries()){let o=k.get(a);I=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let s=await i(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=he(o.name);if(Q()&&r.meshStoreEffect){let{mesh:e}=await r.meshStoreEffect(a,c,s.bytecode);t?.add(e,r.meshState?.node??0)}else await r.storeEffect(a,c,s.bytecode)}n.length>0&&(D=l(await r.listStoredEffects()))}async function Le(e){if(I=`Writing the loop…`,$(),Q()){let t=h(x);if(t)throw Error(t);for(let t of oe(x,1))await w(r,{type:`set_loop`,...t},e)}else await ne(r,x,8)}async function Re(e){I=`Starting it…`,$();let t=a(`play`,{loopId:x.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await w(r,{type:`loop_control`,...t},e);else{let e=i((await r.loopControl(t)).result);if(e)throw Error(e)}H=!0}async function ze(t){if(P)return;x.name=o(x.name);let i=h(x);if(i){I=i,L=!0,$();return}P=!0,L=!1,E=`saving`;let a=Q()?new T:null;try{await Ie(a),await Le(a),t&&await Re(a);let n=await O(r,a,{item:`loop`,itemId:x.id,name:x.name});P=!1,n?(B=n,be(`result`)):e.onDone(x)}catch(e){P=!1,I=`Couldn't save: ${e instanceof Error?n(e):String(e)}`,L=!0,E=`review`,$()}}async function Be(){P=!0,$();try{let e=a(`stop`);Q()?await w(r,{type:`loop_control`,...e},new T):await r.loopControl(e),H=!1,I=`Stopped. The lamp stays on the effect it was showing.`,L=!1}catch(e){I=`Couldn't stop it: ${n(e)}`,L=!0}finally{P=!1,$()}}async function Ve(){if(await se({title:`Delete this loop?`,message:`“${x.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){P=!0,$();try{let t=Q()?new T:null;if(t)await w(r,{type:`delete_loop`,id:x.id},t);else{let e=await r.deleteLoop({id:x.id}),t=i(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await O(r,t,{item:`loop`,itemId:x.id,name:x.name,deleted:!0}),P=!1,e.onDone(null)}catch(e){P=!1,I=`Couldn't delete it: ${n(e)}`,L=!0,$()}}}function $(){if(_e)return;let e;switch(E){case`timing`:e=Te();break;case`order`:e=Ee();break;case`review`:e=Oe();break;case`saving`:e=ke();break;case`result`:e=Ae();break;default:e=we()}u.replaceChildren(...e)}return $(),(async()=>{let[t,n,i,a]=await Promise.all([r.listStoredEffects().then(l).catch(()=>l({effects:[],capacity:16})),(e.library??z)().catch(()=>[]),r.getLoops(0).catch(()=>null),pe()?(e.scenes??me)().catch(()=>[]):Promise.resolve([])]);D=t;for(let e of a)A.set(e.id,e);for(let e of n)k.set(e.id,e);H=d&&i?.now.loopId===x.id,$()})(),{el:u,destroy:()=>{_e=!0}}}function V(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function H(e){let t=!1,n=b(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=B({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{V as a,O as c,z as i,de as l,pe as n,H as o,R as r,fe as s,B as t};