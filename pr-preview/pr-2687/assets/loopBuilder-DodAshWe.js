const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-CcbzeEVE.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-DyYCl_wz.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$l as t,Bl as n,Cc as r,D as i,Du as a,E as o,Hl as s,Jc as c,Kl as l,Ou as u,Xl as d,Xr as ee,ac as te,bc as ne,cc as f,ci as p,di as m,fc as h,fi as g,gc as re,hc as ie,ic as _,iu as v,li as ae,mc as oe,nc as se,pc as ce,sc as le,si as y,tc as ue,uc as de,ui as b,wc as x,wu as S,xc as fe,yc as pe,zs as me}from"./app-startup-CcbzeEVE.js";import{t as he}from"./power.css-B95FOfg4.js";var C=!1;function ge(){if(C||typeof document>`u`)return;C=!0;let e=document.createElement(`style`);e.textContent=w,document.head.appendChild(e)}var w=`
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
`;async function T(e,t,n,r=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let i=e.meshState?.node??0,o=await y.get((e.meshState?.meshId??0)>>>0);if(!o||!i)return t;let s=o.members.filter(e=>e.node!==i&&e.label!==`Splanc bridge`&&!o.revoked.includes(e.keyHash)),c=t??new p;t||c.add({members:[]},i);for(let e of s)c.has(e.node)||c.miss(e.node,e.label);for(let e of s){if(!e.deviceId)continue;let t=c.rows().find(t=>t.node===e.node);t?.missed?await S.record(a(e.deviceId,n,r)):t?.ok&&await S.drop(e.deviceId,u(e.deviceId,n))}return!t&&c.allOk?null:c}catch{return t}}var E=!1;function _e(){if(E||typeof document>`u`)return;E=!0;let e=document.createElement(`style`);e.textContent=D,document.head.appendChild(e)}var D=`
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
`,O=e({DURATIONS:()=>A,LoopBuilder:()=>R,durationIndex:()=>N,loopCompile:()=>I,loopLibrary:()=>L,loopScenes:()=>ve,memberList:()=>z,openLoopBuilderSheet:()=>B,setLoopCompiler:()=>F,storePlan:()=>be});async function ve(){let{sceneStore:e}=await n(async()=>{let{sceneStore:e}=await import(`./app-startup-CcbzeEVE.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var k=[`effects`,`timing`,`order`,`review`],A=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],j=60,M=32;function ye(e){let t=e.trim();for(;new TextEncoder().encode(t).length>M;)t=[...t].slice(0,-1).join(``);return t}function N(e){let t=0;for(let[n,r]of A.entries())Math.abs(r-e)<Math.abs(A[t]-e)&&(t=n);return t}function be(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var P=null;function F(e){P=e}async function I(e){return P?P(e):{ok:!1}}async function L(){let{effectStore:e}=await n(async()=>{let{effectStore:e}=await import(`./app-startup-CcbzeEVE.js`).then(e=>e.Cn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function R(e){he(),ge(),_e();let n=e.client,a=document.createElement(`div`);a.className=`lp-builder`;let u=e.loop!==null,y=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:oe(re(e.usedIds.map(e=>({id:e})))),S=y.entries[0]?.durationS??300,C=`effects`,w=null,E=new Map,D=new Map,O=()=>(n.welcome?.features??[]).includes(me),M=!1,P=``,F=!1,R=null,B=null,V=!1,H=!1,xe=!1,U=g(n),Se=e=>w?.effects.find(t=>t.effectId===e)?.name||E.get(e)?.name||e,W=e=>w?.effects.some(t=>t.effectId===e)??!1,Ce=e=>D.get(e)?.name||e,G=e=>e.sceneId?`Scene ${Ce(e.sceneId)}`:Se(e.effectId),K=()=>be(y.entries,w??{effects:[],capacity:16},E);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${u?`Editing a loop`:`New loop`} · step ${k.indexOf(C)+1} of ${k.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(s({label:n,variant:`quiet`,disabled:M,onClick:t})),e&&r.append(e),r}function we(e){C=e,P=``,$(),a.scrollIntoView?.({block:`start`})}function Te(e=`Next`,t=!1){return s({label:e,variant:`primary`,disabled:M||t,onClick:()=>we(k[k.indexOf(C)+1]??`review`)})}function Z(){let t=k.indexOf(C);t<=0?e.onDone(null):we(k[t-1])}function Ee(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=w?.capacity||16,i=w?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,fe(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=w===null?`Reading the lamp's effect store…`:fe(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function De(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=G(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:E.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,l=[];return e.durationS!==S&&l.push(`plays ${_(e.durationS)}`),e.crossfadeMs>0&&l.push(`${c(e.crossfadeMs)} fade in`),e.keypoint&&l.push(`look “${e.keypoint}”`),e.brightness>0&&l.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...l].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:E.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Fe(t)),n}function Oe(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Ee()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,y.entries.forEach((e,n)=>t.append(De(e,n))),y.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=y.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(s({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:M||n||!w,onClick:()=>Le()}),s({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>ze()})),O()&&r.append(s({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>Re()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(Te(`Next`,y.entries.length===0||!i.fits),Z,u?`Cancel`:`Back`)),e}function ke(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],n=document.createElement(`div`);n.className=`pw-summary`;let r=h(Math.min(...y.entries.map(e=>e.durationS),S)),i=t({label:`Each effect plays for`,min:0,max:A.length-1,step:1,value:N(S),format:e=>_(A[e]??300),onInput:e=>{let t=A[e]??300;for(let e of y.entries)e.durationS===S&&(e.durationS=t);S=t},onChange:()=>$()}),a=Math.round(te(y,{crossfadeMs:0})/1e3),o=t({label:`Crossfade`,min:1,max:j,step:1,value:Math.max(1,Math.min(j,a)),format:e=>c(e*1e3),onInput:e=>{y.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=l({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(a),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(y.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),n.append(i.el,o.el,s.el),e.push(n);let u=x({...y,name:y.name||`x`});return u&&/crossfade/.test(u)&&e.push(Y(`${u} (at most ${c(r)} here).`,!0)),e.push(X(Te(`Next`,!!u),Z)),e}function Ae(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!y.shuffle,()=>y.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,y.shuffle,()=>y.shuffle=!0)),e.push(n,X(Te(),Z)),e}function je(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${y.entries.map(e=>`${G(e)} ${_(e.durationS)}`).join(`, `)}`);for(let t of r(y)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let i=document.createElement(`span`);i.textContent=`${_(se(y))}, then round again`,t.append(n,i);let a=document.createElement(`div`);return a.className=`lp-timeline-wrap`,a.append(e,t),a}function Me(){let e=[J(),...q(u?`Check and save the loop`:`Name and save the loop`)],t=l({label:`Name`,value:y.name,placeholder:`e.g. Evening`,onInput:e=>{y.name=ue(e),r.disabled=M||!y.name}});t.input.maxLength=24,e.push(t.el,Y(f(y)),je()),U.kind===`mesh`&&e.push(Y(`Saved on ${m(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),P&&e.push(Y(P,F));let r=s({label:M&&!H?`Saving…`:`Save loop`,variant:`primary`,disabled:M||!y.name||!n.fits,onClick:()=>void We(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(s({label:Q()?`Save and play now on all lamps`:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:M||!y.name||!n.fits,onClick:()=>void We(!0)})),V&&i.append(s({label:H?`Stopping…`:`Stop`,variant:`quiet`,disabled:M,onClick:()=>void Ge()})),e.push(i,X(r,Z)),u){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(s({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:M,onClick:()=>void Ke()})),e.push(t)}return e}function Ne(){return[...q(`Saving the loop…`),Y(P||`Working…`)]}function Pe(){let t=R,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];B&&n.push(Y(`${B.actionLine(`Playing`,He)}.`,!B.allOk)),n.push(z(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(s({label:`Done`,variant:`primary`,onClick:()=>e.onDone(y)})),n.push(r),n}function Fe(e){let r=y.entries[e];if(!r)return;let i=d(G(r),{onClose:()=>$()});i.body.classList.add(`lp-entry-sheet`);let a=null,o=()=>{let e=y.entries.indexOf(r);i.body.replaceChildren();let n=r.durationS!==S,u=t({label:`Plays for`,min:0,max:A.length-1,step:1,value:N(r.durationS),format:e=>`${_(A[e]??S)}${(A[e]??S)===S?` (like the others)`:``}`,onInput:e=>r.durationS=A[e]??S}),d=Math.round(r.crossfadeMs/1e3),ee=t({label:`Fades in over`,min:0,max:j,step:1,value:Math.min(j,d),format:e=>e===0?`The loop's (${c(te(y,{crossfadeMs:0}))})`:c(e*1e3),onInput:e=>r.crossfadeMs=Math.round(e)*1e3}),ne=t({label:`Brightness`,min:0,max:100,step:1,value:Math.round(r.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>r.brightness=e/100}),f=document.createElement(`div`);f.className=`pw-summary`,f.append(u.el,ee.el,ne.el),i.body.append(f),n&&i.body.append(Y(`Plays longer or shorter than the others (${_(S)}).`));let p=document.createElement(`div`);p.className=`pw-section-title`,p.textContent=`Saved look`;let m=document.createElement(`div`);m.className=`pw-list`;let h=(e,t)=>{let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile`,n.setAttribute(`aria-pressed`,String(r.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,n.append(i),n.addEventListener(`click`,()=>{r.keypoint=t,o()}),n};if(m.append(h(`Its own defaults`,``)),a===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(r.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,m.append(e)}else{for(let e of a)m.append(h(e,e));if(a.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,m.append(e)}}r.sceneId||i.body.append(p,m);let g=document.createElement(`div`);g.className=`pw-actions`,g.append(s({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>l(e,-1)}),s({label:`Play later`,variant:`quiet`,disabled:e>=y.entries.length-1,onClick:()=>l(e,1)}));let re=s({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{y.entries.splice(y.entries.indexOf(r),1),i.close()}}),ie=s({label:`Done`,variant:`primary`,block:!0,onClick:()=>i.close()}),v=document.createElement(`div`);v.className=`lp-sheet-stack`,v.append(g,ie,re),i.body.append(v)},l=(e,t)=>{let n=e+t;if(n<0||n>=y.entries.length)return;let[r]=y.entries.splice(e,1);y.entries.splice(n,0,r),o()};o(),!r.sceneId&&W(r.effectId)&&n.listKeypoints&&n.listKeypoints(0,r.effectId).then(e=>{a=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>a=[]).then(o)}function Ie(e,t,n){let r=d(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{y.entries.push(ce(e.id,S)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Le(){Ie(`Add from the lamp`,(w?.effects??[]).map(e=>({id:e.effectId,name:e.name||E.get(e.effectId)?.name||e.effectId,hint:y.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Re(){let e=d(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of D.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{y.entries.push(ie(n.id,S)),e.close()}),t.append(r)}if(D.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function ze(){let e=K();Ie(`Add from your library`,[...E.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof n.meshSend==`function`;async function Be(t){let r=K().ids,i=e.compile??I;for(let[e,a]of r.entries()){let o=E.get(a);P=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${r.length})…`,$();let s=await i(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=ye(o.name);if(Q()&&n.meshStoreEffect){let{mesh:e}=await n.meshStoreEffect(a,c,s.bytecode);t?.add(e,n.meshState?.node??0)}else await n.storeEffect(a,c,s.bytecode)}r.length>0&&(w=o(await n.listStoredEffects()))}async function Ve(e){if(P=`Writing the loop…`,$(),Q()){let t=x(y);if(t)throw Error(t);for(let t of ne(y,1))await b(n,{type:`set_loop`,...t},e)}else await pe(n,y,8)}let He=t=>e.memberName?.(t)??ee(t);async function Ue(){P=`Starting it…`,$();let e=le(`play`,{loopId:y.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q()){let t=n;B=new p,await b(t,{type:`loop_control`,...e},B),B.missRest(t.meshState)}else{let t=de((await n.loopControl(e)).result);if(t)throw Error(t)}V=!0}async function We(t){if(M)return;y.name=ue(y.name);let r=x(y);if(r){P=r,F=!0,$();return}M=!0,F=!1,C=`saving`,P=``,$();let a=Q()?new p:null;B=null;try{a&&await ae(n),await Be(a),await Ve(a),t&&await Ue();let r=await T(n,a,{item:`loop`,itemId:y.id,name:y.name});M=!1,r?(R=r,we(`result`)):e.onDone(y)}catch(e){M=!1,P=`Couldn't save: ${e instanceof Error?i(e):String(e)}`,F=!0,C=`review`,$()}}async function Ge(){if(!M){M=!0,H=!0,$();try{let e=le(`stop`),t=`Stopped. The lamp stays on the effect it was showing.`,r=!1;if(Q()){let i=n,a=new p;await b(i,{type:`loop_control`,...e},a),a.missRest(i.meshState),t=`${a.actionLine(`Stopped`,He)}. They stay on the effect they were showing.`,r=!a.allOk}else await n.loopControl(e);V=!1,P=t,F=r}catch(e){P=`Couldn't stop it: ${i(e)}`,F=!0}finally{M=!1,H=!1,$()}}}async function Ke(){if(await v({title:`Delete this loop?`,message:`“${y.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){M=!0,$();try{let t=Q()?new p:null;if(t)await b(n,{type:`delete_loop`,id:y.id},t);else{let e=await n.deleteLoop({id:y.id}),t=de(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await T(n,t,{item:`loop`,itemId:y.id,name:y.name,deleted:!0}),M=!1,e.onDone(null)}catch(e){M=!1,P=`Couldn't delete it: ${i(e)}`,F=!0,$()}}}function $(){if(xe)return;let e;switch(C){case`timing`:e=ke();break;case`order`:e=Ae();break;case`review`:e=Me();break;case`saving`:e=Ne();break;case`result`:e=Pe();break;default:e=Oe()}a.replaceChildren(...e)}return $(),(async()=>{let[t,r,i,a]=await Promise.all([n.listStoredEffects().then(o).catch(()=>o({effects:[],capacity:16})),(e.library??L)().catch(()=>[]),n.getLoops(0).catch(()=>null),O()?(e.scenes??ve)().catch(()=>[]):Promise.resolve([])]);w=t;for(let e of a)D.set(e.id,e);for(let e of r)E.set(e.id,e);V=u&&i?.now.loopId===y.id,$()})(),{el:a,destroy:()=>{xe=!0}}}function z(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function B(e){let t=!1,n=d(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=R({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{z as a,T as c,L as i,ge as l,O as n,B as o,I as r,_e as s,R as t};