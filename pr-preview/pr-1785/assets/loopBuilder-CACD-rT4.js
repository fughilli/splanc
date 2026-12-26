const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-BJlfzx3o.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-DKW09vmM.js","./app-startup-xWvdaMaE.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ao as t,Co as n,Do as r,E as i,Eo as a,Ls as o,Oo as s,So as c,T as l,Us as u,Xs as d,_o as f,bo as p,co as m,do as h,fo as ee,ho as g,jo as _,lo as te,mo as ne,qa as v,qs as y,tc as re,ts as b,xo as ie,yo as ae,zs as x}from"./app-startup-BJlfzx3o.js";import{t as oe}from"./power.css-BOrPGeZg.js";import{i as se,n as S,r as ce,t as le}from"./groupWrite-CbSpZQDQ.js";var C=!1;function ue(){if(C||typeof document>`u`)return;C=!0;let e=document.createElement(`style`);e.textContent=w,document.head.appendChild(e)}var w=`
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
`,T=!1;function de(){if(T||typeof document>`u`)return;T=!0;let e=document.createElement(`style`);e.textContent=E,document.head.appendChild(e)}var E=`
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
`,D=e({DURATIONS:()=>k,LoopBuilder:()=>L,durationIndex:()=>M,loopCompile:()=>F,loopLibrary:()=>I,loopScenes:()=>fe,memberList:()=>R,openLoopBuilderSheet:()=>z,setLoopCompiler:()=>P,storePlan:()=>me});async function fe(){let{sceneStore:e}=await o(async()=>{let{sceneStore:e}=await import(`./app-startup-BJlfzx3o.js`).then(e=>e.Rt);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var O=[`effects`,`timing`,`order`,`review`],k=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],A=60,j=32;function pe(e){let t=e.trim();for(;new TextEncoder().encode(t).length>j;)t=[...t].slice(0,-1).join(``);return t}function M(e){let t=0;for(let[n,r]of k.entries())Math.abs(r-e)<Math.abs(k[t]-e)&&(t=n);return t}function me(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var N=null;function P(e){N=e}async function F(e){return N?N(e):{ok:!1}}async function I(){let{effectStore:e}=await o(async()=>{let{effectStore:e}=await import(`./app-startup-BJlfzx3o.js`).then(e=>e.Mn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function L(e){oe(),ue(),de();let o=e.client,C=document.createElement(`div`);C.className=`lp-builder`;let w=e.loop!==null,T=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:ie(n(e.usedIds.map(e=>({id:e})))),E=T.entries[0]?.durationS??300,D=`effects`,j=null,N=new Map,P=new Map,L=()=>(o.welcome?.features??[]).includes(v),z=!1,B=``,V=!1,he=null,H=!1,ge=!1,U=se(o),_e=e=>j?.effects.find(t=>t.effectId===e)?.name||N.get(e)?.name||e,W=e=>j?.effects.some(t=>t.effectId===e)??!1,ve=e=>P.get(e)?.name||e,G=e=>e.sceneId?`Scene ${ve(e.sceneId)}`:_e(e.effectId),K=()=>me(T.entries,j??{effects:[],capacity:16},N);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${w?`Editing a loop`:`New loop`} · step ${O.indexOf(D)+1} of ${O.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(x({label:n,variant:`quiet`,disabled:z,onClick:t})),e&&r.append(e),r}function ye(e){D=e,B=``,$(),C.scrollIntoView?.({block:`start`})}function be(e=`Next`,t=!1){return x({label:e,variant:`primary`,disabled:z||t,onClick:()=>ye(O[O.indexOf(D)+1]??`review`)})}function Z(){let t=O.indexOf(D);t<=0?e.onDone(null):ye(O[t-1])}function xe(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=j?.capacity||16,i=j?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!a.fits),c.style.left=`${Math.min(100,i/r*100)}%`,c.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,c),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,s(i,r));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=j===null?`Reading the lamp's effect store…`:s(i,r);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,l,u),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Se(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=G(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:N.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==E&&c.push(`plays ${h(e.durationS)}`),e.crossfadeMs>0&&c.push(`${b(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:N.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Ae(t)),n}function Ce(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),xe()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,T.entries.forEach((e,n)=>t.append(Se(e,n))),T.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=T.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(x({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:z||n||!j,onClick:()=>Me()}),x({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:z||n,onClick:()=>Pe()})),L()&&r.append(x({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:z||n,onClick:()=>Ne()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(be(`Next`,T.entries.length===0||!i.fits),Z,w?`Cancel`:`Back`)),e}function we(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=ae(Math.min(...T.entries.map(e=>e.durationS),E)),r=d({label:`Each effect plays for`,min:0,max:k.length-1,step:1,value:M(E),format:e=>h(k[e]??300),onInput:e=>{let t=k[e]??300;for(let e of T.entries)e.durationS===E&&(e.durationS=t);E=t},onChange:()=>$()}),i=Math.round(ee(T,{crossfadeMs:0})/1e3),a=d({label:`Crossfade`,min:1,max:A,step:1,value:Math.max(1,Math.min(A,i)),format:e=>b(e*1e3),onInput:e=>{T.crossfadeMs=Math.round(e)*1e3,o.input.value=String(Math.round(e))},onChange:()=>$()}),o=u({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(T.crossfadeMs=t*1e3)}});o.input.inputMode=`numeric`,o.input.addEventListener(`change`,()=>$()),t.append(r.el,a.el,o.el),e.push(t);let s=_({...T,name:T.name||`x`});return s&&/crossfade/.test(s)&&e.push(Y(`${s} (at most ${b(n)} here).`,!0)),e.push(X(be(`Next`,!!s),Z)),e}function Te(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!T.shuffle,()=>T.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,T.shuffle,()=>T.shuffle=!0)),e.push(n,X(be(),Z)),e}function Ee(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${T.entries.map(e=>`${G(e)} ${h(e.durationS)}`).join(`, `)}`);for(let n of t(T)){let t=document.createElement(`div`);if(t.className=`lp-seg`,t.dataset.i=String(n.index%4),t.style.left=`${n.start*100}%`,t.style.width=`${n.width*100}%`,n.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${n.fade/n.width*100}%`,t.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=n.width>.12?G(n):String(n.index+1),t.append(r),e.append(t)}let n=document.createElement(`div`);n.className=`lp-scale`;let r=document.createElement(`span`);r.textContent=`0`;let i=document.createElement(`span`);i.textContent=`${h(te(T))}, then round again`,n.append(r,i);let a=document.createElement(`div`);return a.className=`lp-timeline-wrap`,a.append(e,n),a}function De(){let e=[J(),...q(w?`Check and save the loop`:`Name and save the loop`)],t=u({label:`Name`,value:T.name,placeholder:`e.g. Evening`,onInput:e=>{T.name=m(e),r.disabled=z||!T.name}});t.input.maxLength=24,e.push(t.el,Y(g(T)),Ee()),U.kind===`mesh`&&e.push(Y(`Saved on ${ce(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),B&&e.push(Y(B,V));let r=x({label:z?`Saving…`:`Save loop`,variant:`primary`,disabled:z||!T.name||!n.fits,onClick:()=>void Re(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(x({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:z||!T.name||!n.fits,onClick:()=>void Re(!0)})),H&&i.append(x({label:`Stop`,variant:`quiet`,disabled:z,onClick:()=>void ze()})),e.push(i,X(r,Z)),w){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(x({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:z,onClick:()=>void Be()})),e.push(t)}return e}function Oe(){return[...q(`Saving the loop…`),Y(B||`Working…`)]}function ke(){let t=he,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(R(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(x({label:`Done`,variant:`primary`,onClick:()=>e.onDone(T)})),n.push(r),n}function Ae(e){let t=T.entries[e];if(!t)return;let n=y(G(t),{onClose:()=>$()});n.body.classList.add(`lp-entry-sheet`);let r=null,i=()=>{let e=T.entries.indexOf(t);n.body.replaceChildren();let o=t.durationS!==E,s=d({label:`Plays for`,min:0,max:k.length-1,step:1,value:M(t.durationS),format:e=>`${h(k[e]??E)}${(k[e]??E)===E?` (like the others)`:``}`,onInput:e=>t.durationS=k[e]??E}),c=Math.round(t.crossfadeMs/1e3),l=d({label:`Fades in over`,min:0,max:A,step:1,value:Math.min(A,c),format:e=>e===0?`The loop's (${b(ee(T,{crossfadeMs:0}))})`:b(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),u=d({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),f=document.createElement(`div`);f.className=`pw-summary`,f.append(s.el,l.el,u.el),n.body.append(f),o&&n.body.append(Y(`Plays longer or shorter than the others (${h(E)}).`));let p=document.createElement(`div`);p.className=`pw-section-title`,p.textContent=`Saved look`;let m=document.createElement(`div`);m.className=`pw-list`;let g=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let a=document.createElement(`span`);return a.className=`pw-tile-name`,a.textContent=e,r.append(a),r.addEventListener(`click`,()=>{t.keypoint=n,i()}),r};if(m.append(g(`Its own defaults`,``)),r===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,m.append(e)}else{for(let e of r)m.append(g(e,e));if(r.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,m.append(e)}}t.sceneId||n.body.append(p,m);let _=document.createElement(`div`);_.className=`pw-actions`,_.append(x({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>a(e,-1)}),x({label:`Play later`,variant:`quiet`,disabled:e>=T.entries.length-1,onClick:()=>a(e,1)}));let te=x({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{T.entries.splice(T.entries.indexOf(t),1),n.close()}}),ne=x({label:`Done`,variant:`primary`,block:!0,onClick:()=>n.close()}),v=document.createElement(`div`);v.className=`lp-sheet-stack`,v.append(_,ne,te),n.body.append(v)},a=(e,t)=>{let n=e+t;if(n<0||n>=T.entries.length)return;let[r]=T.entries.splice(e,1);T.entries.splice(n,0,r),i()};i(),!t.sceneId&&W(t.effectId)&&o.listKeypoints&&o.listKeypoints(0,t.effectId).then(e=>{r=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>r=[]).then(i)}function je(e,t,n){let r=y(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{T.entries.push(p(e.id,E)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Me(){je(`Add from the lamp`,(j?.effects??[]).map(e=>({id:e.effectId,name:e.name||N.get(e.effectId)?.name||e.effectId,hint:T.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Ne(){let e=y(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of P.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{T.entries.push(c(n.id,E)),e.close()}),t.append(r)}if(P.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Pe(){let e=K();je(`Add from your library`,[...N.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof o.meshSend==`function`;async function Fe(t){let n=K().ids,r=e.compile??F;for(let[e,i]of n.entries()){let a=N.get(i);B=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let s=await r(a.source);if(!s.ok||!s.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let c=pe(a.name);if(Q()&&o.meshStoreEffect){let{mesh:e}=await o.meshStoreEffect(i,c,s.bytecode);t?.add(e,o.meshState?.node??0)}else await o.storeEffect(i,c,s.bytecode)}n.length>0&&(j=l(await o.listStoredEffects()))}async function Ie(e){if(B=`Writing the loop…`,$(),Q()){let t=_(T);if(t)throw Error(t);for(let t of r(T,1))await S(o,{type:`set_loop`,...t},e)}else await a(o,T,8)}async function Le(e){B=`Starting it…`,$();let t=ne(`play`,{loopId:T.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await S(o,{type:`loop_control`,...t},e);else{let e=f((await o.loopControl(t)).result);if(e)throw Error(e)}H=!0}async function Re(t){if(z)return;T.name=m(T.name);let n=_(T);if(n){B=n,V=!0,$();return}z=!0,V=!1,D=`saving`;let r=Q()?new le:null;try{await Fe(r),await Ie(r),t&&await Le(r),z=!1,r?(he=r,ye(`result`)):e.onDone(T)}catch(e){z=!1,B=`Couldn't save: ${e instanceof Error?i(e):String(e)}`,V=!0,D=`review`,$()}}async function ze(){z=!0,$();try{let e=ne(`stop`);Q()?await S(o,{type:`loop_control`,...e},new le):await o.loopControl(e),H=!1,B=`Stopped. The lamp stays on the effect it was showing.`,V=!1}catch(e){B=`Couldn't stop it: ${e instanceof Error?e.message:String(e)}`,V=!0}finally{z=!1,$()}}async function Be(){if(await re({title:`Delete this loop?`,message:`“${T.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){z=!0,$();try{if(Q())await S(o,{type:`delete_loop`,id:T.id},new le);else{let e=await o.deleteLoop({id:T.id}),t=f(e.result);if(t&&e.result!==`not_found`)throw Error(t)}z=!1,e.onDone(null)}catch(e){z=!1,B=`Couldn't delete it: ${e instanceof Error?e.message:String(e)}`,V=!0,$()}}}function $(){if(ge)return;let e;switch(D){case`timing`:e=we();break;case`order`:e=Te();break;case`review`:e=De();break;case`saving`:e=Oe();break;case`result`:e=ke();break;default:e=Ce()}C.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,i]=await Promise.all([o.listStoredEffects().then(l).catch(()=>l({effects:[],capacity:16})),(e.library??I)().catch(()=>[]),o.getLoops(0).catch(()=>null),L()?(e.scenes??fe)().catch(()=>[]):Promise.resolve([])]);j=t;for(let e of i)P.set(e.id,e);for(let e of n)N.set(e.id,e);H=w&&r?.now.loopId===T.id,$()})(),{el:C,destroy:()=>{ge=!0}}}function R(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function z(e){let t=!1,n=y(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=L({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{R as a,ue as c,I as i,D as n,z as o,F as r,de as s,L as t};