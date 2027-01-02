const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-DA5kGsiA.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-YwIq5f6_.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$c as t,$r as n,D as r,E as i,Ec as a,Gl as o,Mu as s,Nu as c,Oc as l,Tc as u,Ws as ee,Zl as d,_c as f,bc as p,di as m,fc as h,fi as te,hc as g,hi as _,iu as v,kc as y,ku as b,lc as x,lu as ne,mi as re,oc as ie,pc as ae,pi as S,ql as C,sc as oe,tu as w,uc as se,ui as T,vc as ce,wc as le,xc as ue,yc as de}from"./app-startup-DA5kGsiA.js";import{t as fe}from"./power.css-B95FOfg4.js";var E=!1;function pe(){if(E||typeof document>`u`)return;E=!0;let e=document.createElement(`style`);e.textContent=D,document.head.appendChild(e)}var D=`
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
`;async function me(e,t,n,r=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let i=e.meshState?.node??0,a=await T.get((e.meshState?.meshId??0)>>>0);if(!a||!i)return t;let o=a.members.filter(e=>e.node!==i&&e.label!==`Splanc bridge`&&!a.revoked.includes(e.keyHash)),l=t??new m;t||l.add({members:[]},i);for(let e of o)l.has(e.node)||l.miss(e.node,e.label);for(let e of o){if(!e.deviceId)continue;let t=l.rows().find(t=>t.node===e.node);t?.missed?await b.record(s(e.deviceId,n,r)):t?.ok&&await b.drop(e.deviceId,c(e.deviceId,n))}return!t&&l.allOk?null:l}catch{return t}}var O=!1;function he(){if(O||typeof document>`u`)return;O=!0;let e=document.createElement(`style`);e.textContent=k,document.head.appendChild(e)}var k=`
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
.lp-loop-row .k-btn { flex: 0 0 auto; white-space: nowrap; }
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
`,ge=e({DURATIONS:()=>j,LoopBuilder:()=>z,durationIndex:()=>P,loopCompile:()=>L,loopLibrary:()=>R,loopScenes:()=>_e,memberList:()=>be,openLoopBuilderSheet:()=>B,setLoopCompiler:()=>I,storePlan:()=>ye});async function _e(){let{sceneStore:e}=await o(async()=>{let{sceneStore:e}=await import(`./app-startup-DA5kGsiA.js`).then(e=>e.wt);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var A=[`effects`,`timing`,`order`,`review`],j=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],M=60,N=32;function ve(e){let t=e.trim();for(;new TextEncoder().encode(t).length>N;)t=[...t].slice(0,-1).join(``);return t}function P(e){let t=0;for(let[n,r]of j.entries())Math.abs(r-e)<Math.abs(j[t]-e)&&(t=n);return t}function ye(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var F=null;function I(e){F=e}async function L(e){return F?F(e):{ok:!1}}async function R(){let{effectStore:e}=await o(async()=>{let{effectStore:e}=await import(`./app-startup-DA5kGsiA.js`).then(e=>e.wn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function z(e){fe(),pe(),he();let o=e.client,s=document.createElement(`div`);s.className=`lp-builder`;let c=e.loop!==null,b=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:de(ue(e.usedIds.map(e=>({id:e})))),T=b.entries[0]?.durationS??300,E=`effects`,D=null,O=new Map,k=new Map,ge=()=>(o.welcome?.features??[]).includes(ee),N=!1,F=``,I=!1,z=null,B=null,V=!1,H=!1,xe=!1,U=_(o),Se=e=>D?.effects.find(t=>t.effectId===e)?.name||O.get(e)?.name||e,W=e=>D?.effects.some(t=>t.effectId===e)??!1,Ce=e=>k.get(e)?.name||e,G=e=>e.sceneId?`Scene ${Ce(e.sceneId)}`:Se(e.effectId),K=()=>ye(b.entries,D??{effects:[],capacity:16},O);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${c?`Editing a loop`:`New loop`} · step ${A.indexOf(E)+1} of ${A.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(C({label:n,variant:`quiet`,disabled:N,onClick:t})),e&&r.append(e),r}function we(e){E=e,F=``,$(),s.scrollIntoView?.({block:`start`})}function Te(e=`Next`,t=!1){return C({label:e,variant:`primary`,disabled:N||t,onClick:()=>we(A[A.indexOf(E)+1]??`review`)})}function Z(){let t=A.indexOf(E);t<=0?e.onDone(null):we(A[t-1])}function Ee(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=D?.capacity||16,i=D?.effects.length??0,o=K(),s=document.createElement(`span`);s.className=`lp-store-used`,s.style.width=`${Math.min(100,i/r*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!o.fits),c.style.left=`${Math.min(100,i/r*100)}%`,c.style.width=`${Math.min(100-i/r*100,o.ids.length/r*100)}%`,n.append(s,c),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,a(i,r));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=D===null?`Reading the lamp's effect store…`:a(i,r);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,l,u),o.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!o.fits),t.textContent=o.fits?`Saving stores ${o.ids.length} more (${o.free-o.ids.length} left after).`:`This loop needs ${o.ids.length} more places, and only ${o.free} ${o.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function De(e,n){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile lp-entry`;let i=document.createElement(`span`);i.className=`lp-entry-num`,i.textContent=String(n+1);let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=G(e);let s=document.createElement(`span`);s.className=`pw-tile-hint`;let c=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:O.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,l=[];return e.durationS!==T&&l.push(`plays ${x(e.durationS)}`),e.crossfadeMs>0&&l.push(`${t(e.crossfadeMs)} fade in`),e.keypoint&&l.push(`look “${e.keypoint}”`),e.brightness>0&&l.push(`${Math.round(e.brightness*100)}%`),s.textContent=[c,...l].join(` · `),a.append(o,s),r.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:O.has(e.effectId)?`library`:`missing`,r.append(i,a),r.addEventListener(`click`,()=>Fe(n)),r}function Oe(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Ee()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,b.entries.forEach((e,n)=>t.append(De(e,n))),b.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=b.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(C({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:N||n||!D,onClick:()=>Le()}),C({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>ze()})),ge()&&r.append(C({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:N||n,onClick:()=>Re()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(Te(`Next`,b.entries.length===0||!i.fits),Z,c?`Cancel`:`Back`)),e}function ke(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],n=document.createElement(`div`);n.className=`pw-summary`;let r=f(Math.min(...b.entries.map(e=>e.durationS),T)),i=v({label:`Each effect plays for`,min:0,max:j.length-1,step:1,value:P(T),format:e=>x(j[e]??300),onInput:e=>{let t=j[e]??300;for(let e of b.entries)e.durationS===T&&(e.durationS=t);T=t},onChange:()=>$()}),a=Math.round(se(b,{crossfadeMs:0})/1e3),o=v({label:`Crossfade`,min:1,max:M,step:1,value:Math.max(1,Math.min(M,a)),format:e=>t(e*1e3),onInput:e=>{b.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=d({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(a),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(b.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),n.append(i.el,o.el,s.el),e.push(n);let c=y({...b,name:b.name||`x`});return c&&/crossfade/.test(c)&&e.push(Y(`${c} (at most ${t(r)} here).`,!0)),e.push(X(Te(`Next`,!!c),Z)),e}function Ae(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!b.shuffle,()=>b.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,b.shuffle,()=>b.shuffle=!0)),e.push(n,X(Te(),Z)),e}function je(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${b.entries.map(e=>`${G(e)} ${x(e.durationS)}`).join(`, `)}`);for(let t of l(b)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${x(oe(b))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Me(){let e=[J(),...q(c?`Check and save the loop`:`Name and save the loop`)],t=d({label:`Name`,value:b.name,placeholder:`e.g. Evening`,onInput:e=>{b.name=ie(e),r.disabled=N||!b.name}});t.input.maxLength=24,e.push(t.el,Y(ae(b)),je()),U.kind===`mesh`&&e.push(Y(`Saved on ${re(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),F&&e.push(Y(F,I));let r=C({label:N&&!H?`Saving…`:`Save loop`,variant:`primary`,disabled:N||!b.name||!n.fits,onClick:()=>void We(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(C({label:Q()?`Save and play now on all lamps`:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:N||!b.name||!n.fits,onClick:()=>void We(!0)})),V&&i.append(C({label:H?`Stopping…`:`Stop`,variant:`quiet`,disabled:N,onClick:()=>void Ge()})),e.push(i,X(r,Z)),c){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(C({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:N,onClick:()=>void Ke()})),e.push(t)}return e}function Ne(){return[...q(`Saving the loop…`),Y(F||`Working…`)]}function Pe(){let t=z,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];B&&n.push(Y(`${B.actionLine(`Playing`,He)}.`,!B.allOk)),n.push(be(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(C({label:`Done`,variant:`primary`,onClick:()=>e.onDone(b)})),n.push(r),n}function Fe(e){let n=b.entries[e];if(!n)return;let r=w(G(n),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=b.entries.indexOf(n);r.body.replaceChildren();let o=n.durationS!==T,c=v({label:`Plays for`,min:0,max:j.length-1,step:1,value:P(n.durationS),format:e=>`${x(j[e]??T)}${(j[e]??T)===T?` (like the others)`:``}`,onInput:e=>n.durationS=j[e]??T}),l=Math.round(n.crossfadeMs/1e3),u=v({label:`Fades in over`,min:0,max:M,step:1,value:Math.min(M,l),format:e=>e===0?`The loop's (${t(se(b,{crossfadeMs:0}))})`:t(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),ee=v({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(c.el,u.el,ee.el),r.body.append(d),o&&r.body.append(Y(`Plays longer or shorter than the others (${x(T)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let p=document.createElement(`div`);p.className=`pw-list`;let m=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,a()}),r};if(p.append(m(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,p.append(e)}else{for(let e of i)p.append(m(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,p.append(e)}}n.sceneId||r.body.append(f,p);let h=document.createElement(`div`);h.className=`pw-actions`,h.append(C({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),C({label:`Play later`,variant:`quiet`,disabled:e>=b.entries.length-1,onClick:()=>s(e,1)}));let te=C({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{b.entries.splice(b.entries.indexOf(n),1),r.close()}}),g=C({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),_=document.createElement(`div`);_.className=`lp-sheet-stack`,_.append(h,g,te),r.body.append(_)},s=(e,t)=>{let n=e+t;if(n<0||n>=b.entries.length)return;let[r]=b.entries.splice(e,1);b.entries.splice(n,0,r),a()};a(),!n.sceneId&&W(n.effectId)&&o.listKeypoints&&o.listKeypoints(0,n.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function Ie(e,t,n){let r=w(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{b.entries.push(ce(e.id,T)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Le(){Ie(`Add from the lamp`,(D?.effects??[]).map(e=>({id:e.effectId,name:e.name||O.get(e.effectId)?.name||e.effectId,hint:b.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Re(){let e=w(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of k.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{b.entries.push(p(n.id,T)),e.close()}),t.append(r)}if(k.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function ze(){let e=K();Ie(`Add from your library`,[...O.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof o.meshSend==`function`;async function Be(t){let n=K().ids,r=e.compile??L;for(let[e,i]of n.entries()){let a=O.get(i);F=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let s=await r(a.source);if(!s.ok||!s.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let c=ve(a.name);if(Q()&&o.meshStoreEffect){let{mesh:e}=await o.meshStoreEffect(i,c,s.bytecode);t?.add(e,o.meshState?.node??0)}else await o.storeEffect(i,c,s.bytecode)}n.length>0&&(D=i(await o.listStoredEffects()))}async function Ve(e){if(F=`Writing the loop…`,$(),Q()){let t=y(b);if(t)throw Error(t);for(let t of u(b,1))await S(o,{type:`set_loop`,...t},e)}else await le(o,b,8)}let He=t=>e.memberName?.(t)??n(t);async function Ue(){F=`Starting it…`,$();let e=h(`play`,{loopId:b.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q()){let t=o;B=new m,await S(t,{type:`loop_control`,...e},B),B.missRest(t.meshState)}else{let t=g((await o.loopControl(e)).result);if(t)throw Error(t)}V=!0}async function We(t){if(N)return;b.name=ie(b.name);let n=y(b);if(n){F=n,I=!0,$();return}N=!0,I=!1,E=`saving`,F=``,$();let i=Q()?new m:null;B=null;try{i&&await te(o),await Be(i),await Ve(i),t&&await Ue();let n=await me(o,i,{item:`loop`,itemId:b.id,name:b.name});N=!1,n?(z=n,we(`result`)):e.onDone(b)}catch(e){N=!1,F=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,I=!0,E=`review`,$()}}async function Ge(){if(!N){N=!0,H=!0,$();try{let e=h(`stop`),t=`Stopped. The lamp stays on the effect it was showing.`,n=!1;if(Q()){let r=o,i=new m;await S(r,{type:`loop_control`,...e},i),i.missRest(r.meshState),t=`${i.actionLine(`Stopped`,He)}. They stay on the effect they were showing.`,n=!i.allOk}else await o.loopControl(e);V=!1,F=t,I=n}catch(e){F=`Couldn't stop it: ${r(e)}`,I=!0}finally{N=!1,H=!1,$()}}}async function Ke(){if(await ne({title:`Delete this loop?`,message:`“${b.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){N=!0,$();try{let t=Q()?new m:null;if(t)await S(o,{type:`delete_loop`,id:b.id},t);else{let e=await o.deleteLoop({id:b.id}),t=g(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await me(o,t,{item:`loop`,itemId:b.id,name:b.name,deleted:!0}),N=!1,e.onDone(null)}catch(e){N=!1,F=`Couldn't delete it: ${r(e)}`,I=!0,$()}}}function $(){if(xe)return;let e;switch(E){case`timing`:e=ke();break;case`order`:e=Ae();break;case`review`:e=Me();break;case`saving`:e=Ne();break;case`result`:e=Pe();break;default:e=Oe()}s.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,a]=await Promise.all([o.listStoredEffects().then(i).catch(()=>i({effects:[],capacity:16})),(e.library??R)().catch(()=>[]),o.getLoops(0).catch(()=>null),ge()?(e.scenes??_e)().catch(()=>[]):Promise.resolve([])]);D=t;for(let e of a)k.set(e.id,e);for(let e of n)O.set(e.id,e);V=c&&r?.now.loopId===b.id,$()})(),{el:s,destroy:()=>{xe=!0}}}function be(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function B(e){let t=!1,n=w(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=z({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{be as a,me as c,R as i,pe as l,ge as n,B as o,L as r,he as s,z as t};