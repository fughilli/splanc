const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-D7Ag3Ieq.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-CRirO-yw.js","./app-startup-YwIq5f6_.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$r as t,Ac as n,Au as r,D as i,Dc as a,E as o,Ec as s,Gs as c,Jl as l,Kl as u,Nu as d,Pu as f,Ql as p,Sc as m,Tc as h,au as g,bc as ee,cc as _,dc as te,di as v,el as y,fi as ne,gc as b,hi as re,kc as ie,mc as ae,mi as oe,nu as x,pc as se,pi as S,sc as ce,uc as C,ui as w,uu as le,vc as ue,xc as de,yc as fe}from"./app-startup-D7Ag3Ieq.js";import{t as pe}from"./power.css-B95FOfg4.js";var T=!1;function me(){if(T||typeof document>`u`)return;T=!0;let e=document.createElement(`style`);e.textContent=E,document.head.appendChild(e)}var E=`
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
`;async function he(e,t,n,i=Date.now()){if(t?.error||!t&&!e.meshAll)return t;try{let a=e.meshState?.node??0,o=await w.get((e.meshState?.meshId??0)>>>0);if(!o||!a)return t;let s=o.members.filter(e=>e.node!==a&&e.label!==`Splanc bridge`&&!o.revoked.includes(e.keyHash)),c=t??new v;t||c.add({members:[]},a);for(let e of s)c.has(e.node)||c.miss(e.node,e.label);for(let e of s){if(!e.deviceId)continue;let t=c.rows().find(t=>t.node===e.node);t?.missed?await r.record(d(e.deviceId,n,i)):t?.ok&&await r.drop(e.deviceId,f(e.deviceId,n))}return!t&&c.allOk?null:c}catch{return t}}var D=!1;function ge(){if(D||typeof document>`u`)return;D=!0;let e=document.createElement(`style`);e.textContent=O,document.head.appendChild(e)}var O=`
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
`,_e=e({DURATIONS:()=>A,LoopBuilder:()=>R,durationIndex:()=>N,loopCompile:()=>I,loopLibrary:()=>L,loopScenes:()=>ve,memberList:()=>z,openLoopBuilderSheet:()=>B,setLoopCompiler:()=>F,storePlan:()=>be});async function ve(){let{sceneStore:e}=await u(async()=>{let{sceneStore:e}=await import(`./app-startup-D7Ag3Ieq.js`).then(e=>e.wt);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var k=[`effects`,`timing`,`order`,`review`],A=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],j=60,M=32;function ye(e){let t=e.trim();for(;new TextEncoder().encode(t).length>M;)t=[...t].slice(0,-1).join(``);return t}function N(e){let t=0;for(let[n,r]of A.entries())Math.abs(r-e)<Math.abs(A[t]-e)&&(t=n);return t}function be(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var P=null;function F(e){P=e}async function I(e){return P?P(e):{ok:!1}}async function L(){let{effectStore:e}=await u(async()=>{let{effectStore:e}=await import(`./app-startup-D7Ag3Ieq.js`).then(e=>e.wn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function R(e){pe(),me(),ge();let r=e.client,u=document.createElement(`div`);u.className=`lp-builder`;let d=e.loop!==null,f=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:ee(m(e.usedIds.map(e=>({id:e})))),w=f.entries[0]?.durationS??300,T=`effects`,E=null,D=new Map,O=new Map,_e=()=>(r.welcome?.features??[]).includes(c),M=!1,P=``,F=!1,R=null,B=null,V=!1,H=!1,xe=!1,U=re(r),Se=e=>E?.effects.find(t=>t.effectId===e)?.name||D.get(e)?.name||e,W=e=>E?.effects.some(t=>t.effectId===e)??!1,Ce=e=>O.get(e)?.name||e,G=e=>e.sceneId?`Scene ${Ce(e.sceneId)}`:Se(e.effectId),K=()=>be(f.entries,E??{effects:[],capacity:16},D);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${d?`Editing a loop`:`New loop`} · step ${k.indexOf(T)+1} of ${k.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(l({label:n,variant:`quiet`,disabled:M,onClick:t})),e&&r.append(e),r}function we(e){T=e,P=``,$(),u.scrollIntoView?.({block:`start`})}function Te(e=`Next`,t=!1){return l({label:e,variant:`primary`,disabled:M||t,onClick:()=>we(k[k.indexOf(T)+1]??`review`)})}function Z(){let t=k.indexOf(T);t<=0?e.onDone(null):we(k[t-1])}function Ee(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=E?.capacity||16,i=E?.effects.length??0,o=K(),s=document.createElement(`span`);s.className=`lp-store-used`,s.style.width=`${Math.min(100,i/r*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!o.fits),c.style.left=`${Math.min(100,i/r*100)}%`,c.style.width=`${Math.min(100-i/r*100,o.ids.length/r*100)}%`,n.append(s,c),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,a(i,r));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=E===null?`Reading the lamp's effect store…`:a(i,r);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,l,u),o.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!o.fits),t.textContent=o.fits?`Saving stores ${o.ids.length} more (${o.free-o.ids.length} left after).`:`This loop needs ${o.ids.length} more places, and only ${o.free} ${o.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function De(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=G(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:D.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==w&&c.push(`plays ${C(e.durationS)}`),e.crossfadeMs>0&&c.push(`${y(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:D.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Fe(t)),n}function Oe(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),Ee()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,f.entries.forEach((e,n)=>t.append(De(e,n))),f.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=f.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(l({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:M||n||!E,onClick:()=>Le()}),l({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>ze()})),_e()&&r.append(l({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:M||n,onClick:()=>Re()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(Te(`Next`,f.entries.length===0||!i.fits),Z,d?`Cancel`:`Back`)),e}function ke(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let r=ue(Math.min(...f.entries.map(e=>e.durationS),w)),i=g({label:`Each effect plays for`,min:0,max:A.length-1,step:1,value:N(w),format:e=>C(A[e]??300),onInput:e=>{let t=A[e]??300;for(let e of f.entries)e.durationS===w&&(e.durationS=t);w=t},onChange:()=>$()}),a=Math.round(te(f,{crossfadeMs:0})/1e3),o=g({label:`Crossfade`,min:1,max:j,step:1,value:Math.max(1,Math.min(j,a)),format:e=>y(e*1e3),onInput:e=>{f.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=p({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(a),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(f.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),t.append(i.el,o.el,s.el),e.push(t);let c=n({...f,name:f.name||`x`});return c&&/crossfade/.test(c)&&e.push(Y(`${c} (at most ${y(r)} here).`,!0)),e.push(X(Te(`Next`,!!c),Z)),e}function Ae(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!f.shuffle,()=>f.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,f.shuffle,()=>f.shuffle=!0)),e.push(n,X(Te(),Z)),e}function je(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${f.entries.map(e=>`${G(e)} ${C(e.durationS)}`).join(`, `)}`);for(let t of ie(f)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${C(_(f))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function Me(){let e=[J(),...q(d?`Check and save the loop`:`Name and save the loop`)],t=p({label:`Name`,value:f.name,placeholder:`e.g. Evening`,onInput:e=>{f.name=ce(e),r.disabled=M||!f.name}});t.input.maxLength=24,e.push(t.el,Y(ae(f)),je()),U.kind===`mesh`&&e.push(Y(`Saved on ${oe(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),P&&e.push(Y(P,F));let r=l({label:M&&!H?`Saving…`:`Save loop`,variant:`primary`,disabled:M||!f.name||!n.fits,onClick:()=>void We(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(l({label:Q()?`Save and play now on all lamps`:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:M||!f.name||!n.fits,onClick:()=>void We(!0)})),V&&i.append(l({label:H?`Stopping…`:`Stop`,variant:`quiet`,disabled:M,onClick:()=>void Ge()})),e.push(i,X(r,Z)),d){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(l({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:M,onClick:()=>void Ke()})),e.push(t)}return e}function Ne(){return[...q(`Saving the loop…`),Y(P||`Working…`)]}function Pe(){let t=R,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];B&&n.push(Y(`${B.actionLine(`Playing`,He)}.`,!B.allOk)),n.push(z(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(l({label:`Done`,variant:`primary`,onClick:()=>e.onDone(f)})),n.push(r),n}function Fe(e){let t=f.entries[e];if(!t)return;let n=x(G(t),{onClose:()=>$()});n.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=f.entries.indexOf(t);n.body.replaceChildren();let r=t.durationS!==w,s=g({label:`Plays for`,min:0,max:A.length-1,step:1,value:N(t.durationS),format:e=>`${C(A[e]??w)}${(A[e]??w)===w?` (like the others)`:``}`,onInput:e=>t.durationS=A[e]??w}),c=Math.round(t.crossfadeMs/1e3),u=g({label:`Fades in over`,min:0,max:j,step:1,value:Math.min(j,c),format:e=>e===0?`The loop's (${y(te(f,{crossfadeMs:0}))})`:y(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),d=g({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),p=document.createElement(`div`);p.className=`pw-summary`,p.append(s.el,u.el,d.el),n.body.append(p),r&&n.body.append(Y(`Plays longer or shorter than the others (${C(w)}).`));let m=document.createElement(`div`);m.className=`pw-section-title`,m.textContent=`Saved look`;let h=document.createElement(`div`);h.className=`pw-list`;let ee=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{t.keypoint=n,a()}),r};if(h.append(ee(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,h.append(e)}else{for(let e of i)h.append(ee(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,h.append(e)}}t.sceneId||n.body.append(m,h);let _=document.createElement(`div`);_.className=`pw-actions`,_.append(l({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>o(e,-1)}),l({label:`Play later`,variant:`quiet`,disabled:e>=f.entries.length-1,onClick:()=>o(e,1)}));let v=l({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{f.entries.splice(f.entries.indexOf(t),1),n.close()}}),ne=l({label:`Done`,variant:`primary`,block:!0,onClick:()=>n.close()}),b=document.createElement(`div`);b.className=`lp-sheet-stack`,b.append(_,ne,v),n.body.append(b)},o=(e,t)=>{let n=e+t;if(n<0||n>=f.entries.length)return;let[r]=f.entries.splice(e,1);f.entries.splice(n,0,r),a()};a(),!t.sceneId&&W(t.effectId)&&r.listKeypoints&&r.listKeypoints(0,t.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function Ie(e,t,n){let r=x(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{f.entries.push(fe(e.id,w)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Le(){Ie(`Add from the lamp`,(E?.effects??[]).map(e=>({id:e.effectId,name:e.name||D.get(e.effectId)?.name||e.effectId,hint:f.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Re(){let e=x(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of O.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{f.entries.push(de(n.id,w)),e.close()}),t.append(r)}if(O.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function ze(){let e=K();Ie(`Add from your library`,[...D.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof r.meshSend==`function`;async function Be(t){let n=K().ids,i=e.compile??I;for(let[e,a]of n.entries()){let o=D.get(a);P=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let s=await i(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=ye(o.name);if(Q()&&r.meshStoreEffect){let{mesh:e}=await r.meshStoreEffect(a,c,s.bytecode);t?.add(e,r.meshState?.node??0)}else await r.storeEffect(a,c,s.bytecode)}n.length>0&&(E=o(await r.listStoredEffects()))}async function Ve(e){if(P=`Writing the loop…`,$(),Q()){let t=n(f);if(t)throw Error(t);for(let t of s(f,1))await S(r,{type:`set_loop`,...t},e)}else await h(r,f,8)}let He=n=>e.memberName?.(n)??t(n);async function Ue(){P=`Starting it…`,$();let e=se(`play`,{loopId:f.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q()){let t=r;B=new v,await S(t,{type:`loop_control`,...e},B),B.missRest(t.meshState)}else{let t=b((await r.loopControl(e)).result);if(t)throw Error(t)}V=!0}async function We(t){if(M)return;f.name=ce(f.name);let a=n(f);if(a){P=a,F=!0,$();return}M=!0,F=!1,T=`saving`,P=``,$();let o=Q()?new v:null;B=null;try{e.lamp&&(r=await e.lamp()),o&&await ne(r),await Be(o),await Ve(o),t&&await Ue();let n=await he(r,o,{item:`loop`,itemId:f.id,name:f.name});M=!1,n?(R=n,we(`result`)):e.onDone(f)}catch(e){M=!1,P=`Couldn't save: ${e instanceof Error?i(e):String(e)}`,F=!0,T=`review`,$()}}async function Ge(){if(!M){M=!0,H=!0,$();try{e.lamp&&(r=await e.lamp());let t=se(`stop`),n=`Stopped. The lamp stays on the effect it was showing.`,i=!1;if(Q()){let e=r,a=new v;await S(e,{type:`loop_control`,...t},a),a.missRest(e.meshState),n=`${a.actionLine(`Stopped`,He)}. They stay on the effect they were showing.`,i=!a.allOk}else await r.loopControl(t);V=!1,P=n,F=i}catch(e){P=`Couldn't stop it: ${i(e)}`,F=!0}finally{M=!1,H=!1,$()}}}async function Ke(){if(await le({title:`Delete this loop?`,message:`“${f.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){M=!0,$();try{e.lamp&&(r=await e.lamp());let t=Q()?new v:null;if(t)await S(r,{type:`delete_loop`,id:f.id},t);else{let e=await r.deleteLoop({id:f.id}),t=b(e.result);if(t&&e.result!==`not_found`)throw Error(t)}await he(r,t,{item:`loop`,itemId:f.id,name:f.name,deleted:!0}),M=!1,e.onDone(null)}catch(e){M=!1,P=`Couldn't delete it: ${i(e)}`,F=!0,$()}}}function $(){if(xe)return;let e;switch(T){case`timing`:e=ke();break;case`order`:e=Ae();break;case`review`:e=Me();break;case`saving`:e=Ne();break;case`result`:e=Pe();break;default:e=Oe()}u.replaceChildren(...e)}return $(),(async()=>{let[t,n,i,a]=await Promise.all([r.listStoredEffects().then(o).catch(()=>o({effects:[],capacity:16})),(e.library??L)().catch(()=>[]),r.getLoops(0).catch(()=>null),_e()?(e.scenes??ve)().catch(()=>[]):Promise.resolve([])]);E=t;for(let e of a)O.set(e.id,e);for(let e of n)D.set(e.id,e);V=d&&i?.now.loopId===f.id,$()})(),{el:u,destroy:()=>{xe=!0}}}function z(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=r.name??t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function B(e){let t=!1,n=x(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=R({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{z as a,he as c,L as i,me as l,_e as n,B as o,I as r,ge as s,R as t};