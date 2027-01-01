const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-xj91mweG.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-BhGFLqB-.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$s as t,D as n,E as r,Fl as i,Hc as a,Kl as o,Nl as s,Ns as c,Qs as l,Ul as u,Xs as d,Ys as f,Zl as ee,_c as te,_u as p,bu as m,cc as h,hc as g,ic as _,lc as v,mc as ne,nc as re,oc as y,oi as b,pc as ie,sc as ae,tc as oe,uc as se,vc as x,xu as S,zl as ce}from"./app-startup-xj91mweG.js";import{t as le}from"./power.css-B95FOfg4.js";import{i as ue,n as C,r as de,t as w}from"./groupWrite-DASYY4OL.js";var T=!1;function fe(){if(T||typeof document>`u`)return;T=!0;let e=document.createElement(`style`);e.textContent=E,document.head.appendChild(e)}var E=`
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
`;async function D(e,t,n,r=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let i=e.meshState?.node??0,a=await b.get((e.meshState?.meshId??0)>>>0);if(!a||!i)return t;let o=a.members.filter(e=>e.node!==i&&e.label!==`Splanc bridge`&&!a.revoked.includes(e.keyHash)),s=t??new w;t||s.add({members:[]},i);for(let e of o)s.has(e.node)||s.miss(e.node,e.label);for(let e of o){if(!e.deviceId)continue;let t=s.rows().find(t=>t.node===e.node);t?.missed?await p.record(m(e.deviceId,n,r)):t?.ok&&await p.drop(e.deviceId,S(e.deviceId,n))}return!t&&s.allOk?null:s}catch{return t}}var O=!1;function pe(){if(O||typeof document>`u`)return;O=!0;let e=document.createElement(`style`);e.textContent=k,document.head.appendChild(e)}var k=`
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
`,A=e({DURATIONS:()=>M,LoopBuilder:()=>B,durationIndex:()=>F,loopCompile:()=>R,loopLibrary:()=>z,loopScenes:()=>me,memberList:()=>V,openLoopBuilderSheet:()=>H,setLoopCompiler:()=>L,storePlan:()=>ge});async function me(){let{sceneStore:e}=await s(async()=>{let{sceneStore:e}=await import(`./app-startup-xj91mweG.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var j=[`effects`,`timing`,`order`,`review`],M=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],N=60,P=32;function he(e){let t=e.trim();for(;new TextEncoder().encode(t).length>P;)t=[...t].slice(0,-1).join(``);return t}function F(e){let t=0;for(let[n,r]of M.entries())Math.abs(r-e)<Math.abs(M[t]-e)&&(t=n);return t}function ge(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var I=null;function L(e){I=e}async function R(e){return I?I(e):{ok:!1}}async function z(){let{effectStore:e}=await s(async()=>{let{effectStore:e}=await import(`./app-startup-xj91mweG.js`).then(e=>e.Cn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function B(e){le(),fe(),pe();let s=e.client,p=document.createElement(`div`);p.className=`lp-builder`;let m=e.loop!==null,b=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:h(se(e.usedIds.map(e=>({id:e})))),S=b.entries[0]?.durationS??300,T=`effects`,E=null,O=new Map,k=new Map,A=()=>(s.welcome?.features??[]).includes(c),P=!1,I=``,L=!1,B=null,H=!1,_e=!1,U=ue(s),ve=e=>E?.effects.find(t=>t.effectId===e)?.name||O.get(e)?.name||e,W=e=>E?.effects.some(t=>t.effectId===e)??!1,ye=e=>k.get(e)?.name||e,G=e=>e.sceneId?`Scene ${ye(e.sceneId)}`:ve(e.effectId),K=()=>ge(b.entries,E??{effects:[],capacity:16},O);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${m?`Editing a loop`:`New loop`} · step ${j.indexOf(T)+1} of ${j.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(i({label:n,variant:`quiet`,disabled:P,onClick:t})),e&&r.append(e),r}function be(e){T=e,I=``,$(),p.scrollIntoView?.({block:`start`})}function xe(e=`Next`,t=!1){return i({label:e,variant:`primary`,disabled:P||t,onClick:()=>be(j[j.indexOf(T)+1]??`review`)})}function Z(){let t=j.indexOf(T);t<=0?e.onDone(null):be(j[t-1])}function Se(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=E?.capacity||16,i=E?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,g(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=E===null?`Reading the lamp's effect store…`:g(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Ce(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=G(e);let s=document.createElement(`span`);s.className=`pw-tile-hint`;let c=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:O.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,u=[];return e.durationS!==S&&u.push(`plays ${l(e.durationS)}`),e.crossfadeMs>0&&u.push(`${a(e.crossfadeMs)} fade in`),e.keypoint&&u.push(`look “${e.keypoint}”`),e.brightness>0&&u.push(`${Math.round(e.brightness*100)}%`),s.textContent=[c,...u].join(` · `),i.append(o,s),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:O.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>je(t)),n}function we(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Se()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,b.entries.forEach((e,n)=>t.append(Ce(e,n))),b.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=b.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(i({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:P||n||!E,onClick:()=>Ne()}),i({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:P||n,onClick:()=>Fe()})),A()&&r.append(i({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:P||n,onClick:()=>Pe()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let a=K();return a.missing.length>0&&e.push(Y(`${a.missing.length===1?`One effect isn't`:`${a.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${a.missing.length===1?`it`:`them`}.`,!0)),e.push(X(xe(`Next`,b.entries.length===0||!a.fits),Z,m?`Cancel`:`Back`)),e}function Te(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],n=document.createElement(`div`);n.className=`pw-summary`;let r=y(Math.min(...b.entries.map(e=>e.durationS),S)),i=o({label:`Each effect plays for`,min:0,max:M.length-1,step:1,value:F(S),format:e=>l(M[e]??300),onInput:e=>{let t=M[e]??300;for(let e of b.entries)e.durationS===S&&(e.durationS=t);S=t},onChange:()=>$()}),s=Math.round(t(b,{crossfadeMs:0})/1e3),c=o({label:`Crossfade`,min:1,max:N,step:1,value:Math.max(1,Math.min(N,s)),format:e=>a(e*1e3),onInput:e=>{b.crossfadeMs=Math.round(e)*1e3,u.input.value=String(Math.round(e))},onChange:()=>$()}),u=ce({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(s),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(b.crossfadeMs=t*1e3)}});u.input.inputMode=`numeric`,u.input.addEventListener(`change`,()=>$()),n.append(i.el,c.el,u.el),e.push(n);let d=x({...b,name:b.name||`x`});return d&&/crossfade/.test(d)&&e.push(Y(`${d} (at most ${a(r)} here).`,!0)),e.push(X(xe(`Next`,!!d),Z)),e}function Ee(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!b.shuffle,()=>b.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,b.shuffle,()=>b.shuffle=!0)),e.push(n,X(xe(),Z)),e}function De(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${b.entries.map(e=>`${G(e)} ${l(e.durationS)}`).join(`, `)}`);for(let t of te(b)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${l(d(b))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Oe(){let e=[J(),...q(m?`Check and save the loop`:`Name and save the loop`)],t=ce({label:`Name`,value:b.name,placeholder:`e.g. Evening`,onInput:e=>{b.name=f(e),r.disabled=P||!b.name}});t.input.maxLength=24,e.push(t.el,Y(re(b)),De()),U.kind===`mesh`&&e.push(Y(`Saved on ${de(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),I&&e.push(Y(I,L));let r=i({label:P?`Saving…`:`Save loop`,variant:`primary`,disabled:P||!b.name||!n.fits,onClick:()=>void ze(!1)}),a=document.createElement(`div`);if(a.className=`pw-actions`,a.append(i({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:P||!b.name||!n.fits,onClick:()=>void ze(!0)})),H&&a.append(i({label:`Stop`,variant:`quiet`,disabled:P,onClick:()=>void Be()})),e.push(a,X(r,Z)),m){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(i({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:P,onClick:()=>void Ve()})),e.push(t)}return e}function ke(){return[...q(`Saving the loop…`),Y(I||`Working…`)]}function Ae(){let t=B,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(V(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(i({label:`Done`,variant:`primary`,onClick:()=>e.onDone(b)})),n.push(r),n}function je(e){let n=b.entries[e];if(!n)return;let r=u(G(n),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let c=null,d=()=>{let e=b.entries.indexOf(n);r.body.replaceChildren();let s=n.durationS!==S,u=o({label:`Plays for`,min:0,max:M.length-1,step:1,value:F(n.durationS),format:e=>`${l(M[e]??S)}${(M[e]??S)===S?` (like the others)`:``}`,onInput:e=>n.durationS=M[e]??S}),ee=Math.round(n.crossfadeMs/1e3),te=o({label:`Fades in over`,min:0,max:N,step:1,value:Math.min(N,ee),format:e=>e===0?`The loop's (${a(t(b,{crossfadeMs:0}))})`:a(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),p=o({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),m=document.createElement(`div`);m.className=`pw-summary`,m.append(u.el,te.el,p.el),r.body.append(m),s&&r.body.append(Y(`Plays longer or shorter than the others (${l(S)}).`));let h=document.createElement(`div`);h.className=`pw-section-title`,h.textContent=`Saved look`;let g=document.createElement(`div`);g.className=`pw-list`;let _=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,d()}),r};if(g.append(_(`Its own defaults`,``)),c===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,g.append(e)}else{for(let e of c)g.append(_(e,e));if(c.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,g.append(e)}}n.sceneId||r.body.append(h,g);let v=document.createElement(`div`);v.className=`pw-actions`,v.append(i({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>f(e,-1)}),i({label:`Play later`,variant:`quiet`,disabled:e>=b.entries.length-1,onClick:()=>f(e,1)}));let ne=i({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{b.entries.splice(b.entries.indexOf(n),1),r.close()}}),re=i({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),y=document.createElement(`div`);y.className=`lp-sheet-stack`,y.append(v,re,ne),r.body.append(y)},f=(e,t)=>{let n=e+t;if(n<0||n>=b.entries.length)return;let[r]=b.entries.splice(e,1);b.entries.splice(n,0,r),d()};d(),!n.sceneId&&W(n.effectId)&&s.listKeypoints&&s.listKeypoints(0,n.effectId).then(e=>{c=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>c=[]).then(d)}function Me(e,t,n){let r=u(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{b.entries.push(ae(e.id,S)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Ne(){Me(`Add from the lamp`,(E?.effects??[]).map(e=>({id:e.effectId,name:e.name||O.get(e.effectId)?.name||e.effectId,hint:b.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Pe(){let e=u(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of k.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{b.entries.push(v(n.id,S)),e.close()}),t.append(r)}if(k.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Fe(){let e=K();Me(`Add from your library`,[...O.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof s.meshSend==`function`;async function Ie(t){let n=K().ids,i=e.compile??R;for(let[e,r]of n.entries()){let a=O.get(r);I=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let o=await i(a.source);if(!o.ok||!o.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let c=he(a.name);if(Q()&&s.meshStoreEffect){let{mesh:e}=await s.meshStoreEffect(r,c,o.bytecode);t?.add(e,s.meshState?.node??0)}else await s.storeEffect(r,c,o.bytecode)}n.length>0&&(E=r(await s.listStoredEffects()))}async function Le(e){if(I=`Writing the loop…`,$(),Q()){let t=x(b);if(t)throw Error(t);for(let t of ne(b,1))await C(s,{type:`set_loop`,...t},e)}else await ie(s,b,8)}async function Re(e){I=`Starting it…`,$();let t=oe(`play`,{loopId:b.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await C(s,{type:`loop_control`,...t},e);else{let e=_((await s.loopControl(t)).result);if(e)throw Error(e)}H=!0}async function ze(t){if(P)return;b.name=f(b.name);let r=x(b);if(r){I=r,L=!0,$();return}P=!0,L=!1,T=`saving`;let i=Q()?new w:null;try{await Ie(i),await Le(i),t&&await Re(i);let n=await D(s,i,{item:`loop`,itemId:b.id,name:b.name});P=!1,n?(B=n,be(`result`)):e.onDone(b)}catch(e){P=!1,I=`Couldn't save: ${e instanceof Error?n(e):String(e)}`,L=!0,T=`review`,$()}}async function Be(){P=!0,$();try{let e=oe(`stop`);Q()?await C(s,{type:`loop_control`,...e},new w):await s.loopControl(e),H=!1,I=`Stopped. The lamp stays on the effect it was showing.`,L=!1}catch(e){I=`Couldn't stop it: ${n(e)}`,L=!0}finally{P=!1,$()}}async function Ve(){if(await ee({title:`Delete this loop?`,message:`“${b.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){P=!0,$();try{let t=Q()?new w:null;if(t)await C(s,{type:`delete_loop`,id:b.id},t);else{let e=await s.deleteLoop({id:b.id}),t=_(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await D(s,t,{item:`loop`,itemId:b.id,name:b.name,deleted:!0}),P=!1,e.onDone(null)}catch(e){P=!1,I=`Couldn't delete it: ${n(e)}`,L=!0,$()}}}function $(){if(_e)return;let e;switch(T){case`timing`:e=Te();break;case`order`:e=Ee();break;case`review`:e=Oe();break;case`saving`:e=ke();break;case`result`:e=Ae();break;default:e=we()}p.replaceChildren(...e)}return $(),(async()=>{let[t,n,i,a]=await Promise.all([s.listStoredEffects().then(r).catch(()=>r({effects:[],capacity:16})),(e.library??z)().catch(()=>[]),s.getLoops(0).catch(()=>null),A()?(e.scenes??me)().catch(()=>[]):Promise.resolve([])]);E=t;for(let e of a)k.set(e.id,e);for(let e of n)O.set(e.id,e);H=m&&i?.now.loopId===b.id,$()})(),{el:p,destroy:()=>{_e=!0}}}function V(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function H(e){let t=!1,n=u(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=B({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{V as a,D as c,z as i,fe as l,A as n,H as o,R as r,pe as s,B as t};