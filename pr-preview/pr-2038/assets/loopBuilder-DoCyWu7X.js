const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-DVDBfJ25.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-D8TsSXG7.js","./app-startup-5ZNlMTWw.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$s as t,Ao as n,Do as r,E as i,Fo as a,Ho as o,Io as s,Ko as c,Lo as l,No as u,Oo as ee,Ro as te,T as d,To as f,Uo as p,Wo as m,_c as h,_s as g,ac as ne,fc as _,jo as re,lc as v,lo as ie,qo as y,tc as b,wo as ae,zo as oe}from"./app-startup-DVDBfJ25.js";import{t as se}from"./power.css-B95FOfg4.js";import{i as ce,n as x,r as le,t as S}from"./groupWrite-C8-t6jQz.js";var C=!1;function ue(){if(C||typeof document>`u`)return;C=!0;let e=document.createElement(`style`);e.textContent=w,document.head.appendChild(e)}var w=`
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
`,D=e({DURATIONS:()=>k,LoopBuilder:()=>L,durationIndex:()=>M,loopCompile:()=>F,loopLibrary:()=>I,loopScenes:()=>fe,memberList:()=>R,openLoopBuilderSheet:()=>z,setLoopCompiler:()=>P,storePlan:()=>me});async function fe(){let{sceneStore:e}=await t(async()=>{let{sceneStore:e}=await import(`./app-startup-DVDBfJ25.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var O=[`effects`,`timing`,`order`,`review`],k=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],A=60,j=32;function pe(e){let t=e.trim();for(;new TextEncoder().encode(t).length>j;)t=[...t].slice(0,-1).join(``);return t}function M(e){let t=0;for(let[n,r]of k.entries())Math.abs(r-e)<Math.abs(k[t]-e)&&(t=n);return t}function me(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var N=null;function P(e){N=e}async function F(e){return N?N(e):{ok:!1}}async function I(){let{effectStore:e}=await t(async()=>{let{effectStore:e}=await import(`./app-startup-DVDBfJ25.js`).then(e=>e._n);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function L(e){se(),ue(),de();let t=e.client,C=document.createElement(`div`);C.className=`lp-builder`;let w=e.loop!==null,T=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:l(oe(e.usedIds.map(e=>({id:e})))),E=T.entries[0]?.durationS??300,D=`effects`,j=null,N=new Map,P=new Map,L=()=>(t.welcome?.features??[]).includes(ie),z=!1,B=``,V=!1,he=null,H=!1,ge=!1,U=ce(t),_e=e=>j?.effects.find(t=>t.effectId===e)?.name||N.get(e)?.name||e,W=e=>j?.effects.some(t=>t.effectId===e)??!1,ve=e=>P.get(e)?.name||e,G=e=>e.sceneId?`Scene ${ve(e.sceneId)}`:_e(e.effectId),K=()=>me(T.entries,j??{effects:[],capacity:16},N);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${w?`Editing a loop`:`New loop`} · step ${O.indexOf(D)+1} of ${O.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(b({label:n,variant:`quiet`,disabled:z,onClick:t})),e&&r.append(e),r}function ye(e){D=e,B=``,$(),C.scrollIntoView?.({block:`start`})}function be(e=`Next`,t=!1){return b({label:e,variant:`primary`,disabled:z||t,onClick:()=>ye(O[O.indexOf(D)+1]??`review`)})}function Z(){let t=O.indexOf(D);t<=0?e.onDone(null):ye(O[t-1])}function xe(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=U.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=j?.capacity||16,i=j?.effects.length??0,a=K(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,m(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=j===null?`Reading the lamp's effect store…`:m(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Se(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let i=document.createElement(`span`);i.className=`lp-entry-num`,i.textContent=String(t+1);let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=G(e);let s=document.createElement(`span`);s.className=`pw-tile-hint`;let c=e.sceneId?`Each lamp shows its own part of the scene`:W(e.effectId)?`Stored on the lamp`:N.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,l=[];return e.durationS!==E&&l.push(`plays ${r(e.durationS)}`),e.crossfadeMs>0&&l.push(`${g(e.crossfadeMs)} fade in`),e.keypoint&&l.push(`look “${e.keypoint}”`),e.brightness>0&&l.push(`${Math.round(e.brightness*100)}%`),s.textContent=[c,...l].join(` · `),a.append(o,s),n.dataset.state=e.sceneId?`scene`:W(e.effectId)?`stored`:N.has(e.effectId)?`library`:`missing`,n.append(i,a),n.addEventListener(`click`,()=>Ae(t)),n}function Ce(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),xe()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,T.entries.forEach((e,n)=>t.append(Se(e,n))),T.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=T.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(b({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:z||n||!j,onClick:()=>Me()}),b({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:z||n,onClick:()=>Pe()})),L()&&r.append(b({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:z||n,onClick:()=>Ne()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(be(`Next`,T.entries.length===0||!i.fits),Z,w?`Cancel`:`Back`)),e}function we(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=a(Math.min(...T.entries.map(e=>e.durationS),E)),i=_({label:`Each effect plays for`,min:0,max:k.length-1,step:1,value:M(E),format:e=>r(k[e]??300),onInput:e=>{let t=k[e]??300;for(let e of T.entries)e.durationS===E&&(e.durationS=t);E=t},onChange:()=>$()}),o=Math.round(ee(T,{crossfadeMs:0})/1e3),s=_({label:`Crossfade`,min:1,max:A,step:1,value:Math.max(1,Math.min(A,o)),format:e=>g(e*1e3),onInput:e=>{T.crossfadeMs=Math.round(e)*1e3,c.input.value=String(Math.round(e))},onChange:()=>$()}),c=ne({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(o),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(T.crossfadeMs=t*1e3)}});c.input.inputMode=`numeric`,c.input.addEventListener(`change`,()=>$()),t.append(i.el,s.el,c.el),e.push(t);let l=y({...T,name:T.name||`x`});return l&&/crossfade/.test(l)&&e.push(Y(`${l} (at most ${g(n)} here).`,!0)),e.push(X(be(`Next`,!!l),Z)),e}function Te(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!T.shuffle,()=>T.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,T.shuffle,()=>T.shuffle=!0)),e.push(n,X(be(),Z)),e}function Ee(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${T.entries.map(e=>`${G(e)} ${r(e.durationS)}`).join(`, `)}`);for(let t of c(T)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?G(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let i=document.createElement(`span`);i.textContent=`${r(f(T))}, then round again`,t.append(n,i);let a=document.createElement(`div`);return a.className=`lp-timeline-wrap`,a.append(e,t),a}function De(){let e=[J(),...q(w?`Check and save the loop`:`Name and save the loop`)],t=ne({label:`Name`,value:T.name,placeholder:`e.g. Evening`,onInput:e=>{T.name=ae(e),r.disabled=z||!T.name}});t.input.maxLength=24,e.push(t.el,Y(re(T)),Ee()),U.kind===`mesh`&&e.push(Y(`Saved on ${le(U)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${U.kind===`mesh`?`s`:``}.`)),B&&e.push(Y(B,V));let r=b({label:z?`Saving…`:`Save loop`,variant:`primary`,disabled:z||!T.name||!n.fits,onClick:()=>void Re(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(b({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:z||!T.name||!n.fits,onClick:()=>void Re(!0)})),H&&i.append(b({label:`Stop`,variant:`quiet`,disabled:z,onClick:()=>void ze()})),e.push(i,X(r,Z)),w){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(b({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:z,onClick:()=>void Be()})),e.push(t)}return e}function Oe(){return[...q(`Saving the loop…`),Y(B||`Working…`)]}function ke(){let t=he,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(R(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(b({label:`Done`,variant:`primary`,onClick:()=>e.onDone(T)})),n.push(r),n}function Ae(e){let n=T.entries[e];if(!n)return;let i=v(G(n),{onClose:()=>$()});i.body.classList.add(`lp-entry-sheet`);let a=null,o=()=>{let e=T.entries.indexOf(n);i.body.replaceChildren();let t=n.durationS!==E,c=_({label:`Plays for`,min:0,max:k.length-1,step:1,value:M(n.durationS),format:e=>`${r(k[e]??E)}${(k[e]??E)===E?` (like the others)`:``}`,onInput:e=>n.durationS=k[e]??E}),l=Math.round(n.crossfadeMs/1e3),u=_({label:`Fades in over`,min:0,max:A,step:1,value:Math.min(A,l),format:e=>e===0?`The loop's (${g(ee(T,{crossfadeMs:0}))})`:g(e*1e3),onInput:e=>n.crossfadeMs=Math.round(e)*1e3}),te=_({label:`Brightness`,min:0,max:100,step:1,value:Math.round(n.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>n.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(c.el,u.el,te.el),i.body.append(d),t&&i.body.append(Y(`Plays longer or shorter than the others (${r(E)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let p=document.createElement(`div`);p.className=`pw-list`;let m=(e,t)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(n.keypoint===t));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{n.keypoint=t,o()}),r};if(p.append(m(`Its own defaults`,``)),a===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(n.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,p.append(e)}else{for(let e of a)p.append(m(e,e));if(a.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,p.append(e)}}n.sceneId||i.body.append(f,p);let h=document.createElement(`div`);h.className=`pw-actions`,h.append(b({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),b({label:`Play later`,variant:`quiet`,disabled:e>=T.entries.length-1,onClick:()=>s(e,1)}));let ne=b({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{T.entries.splice(T.entries.indexOf(n),1),i.close()}}),re=b({label:`Done`,variant:`primary`,block:!0,onClick:()=>i.close()}),v=document.createElement(`div`);v.className=`lp-sheet-stack`,v.append(h,re,ne),i.body.append(v)},s=(e,t)=>{let n=e+t;if(n<0||n>=T.entries.length)return;let[r]=T.entries.splice(e,1);T.entries.splice(n,0,r),o()};o(),!n.sceneId&&W(n.effectId)&&t.listKeypoints&&t.listKeypoints(0,n.effectId).then(e=>{a=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>a=[]).then(o)}function je(e,t,n){let r=v(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{T.entries.push(s(e.id,E)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Me(){je(`Add from the lamp`,(j?.effects??[]).map(e=>({id:e.effectId,name:e.name||N.get(e.effectId)?.name||e.effectId,hint:T.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Ne(){let e=v(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of P.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{T.entries.push(te(n.id,E)),e.close()}),t.append(r)}if(P.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Pe(){let e=K();je(`Add from your library`,[...N.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>U.kind===`mesh`&&typeof t.meshSend==`function`;async function Fe(n){let r=K().ids,i=e.compile??F;for(let[e,a]of r.entries()){let o=N.get(a);B=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${r.length})…`,$();let s=await i(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=pe(o.name);if(Q()&&t.meshStoreEffect){let{mesh:e}=await t.meshStoreEffect(a,c,s.bytecode);n?.add(e,t.meshState?.node??0)}else await t.storeEffect(a,c,s.bytecode)}r.length>0&&(j=d(await t.listStoredEffects()))}async function Ie(e){if(B=`Writing the loop…`,$(),Q()){let n=y(T);if(n)throw Error(n);for(let n of p(T,1))await x(t,{type:`set_loop`,...n},e)}else await o(t,T,8)}async function Le(e){B=`Starting it…`,$();let r=n(`play`,{loopId:T.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await x(t,{type:`loop_control`,...r},e);else{let e=u((await t.loopControl(r)).result);if(e)throw Error(e)}H=!0}async function Re(t){if(z)return;T.name=ae(T.name);let n=y(T);if(n){B=n,V=!0,$();return}z=!0,V=!1,D=`saving`;let r=Q()?new S:null;try{await Fe(r),await Ie(r),t&&await Le(r),z=!1,r?(he=r,ye(`result`)):e.onDone(T)}catch(e){z=!1,B=`Couldn't save: ${e instanceof Error?i(e):String(e)}`,V=!0,D=`review`,$()}}async function ze(){z=!0,$();try{let e=n(`stop`);Q()?await x(t,{type:`loop_control`,...e},new S):await t.loopControl(e),H=!1,B=`Stopped. The lamp stays on the effect it was showing.`,V=!1}catch(e){B=`Couldn't stop it: ${e instanceof Error?e.message:String(e)}`,V=!0}finally{z=!1,$()}}async function Be(){if(await h({title:`Delete this loop?`,message:`“${T.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){z=!0,$();try{if(Q())await x(t,{type:`delete_loop`,id:T.id},new S);else{let e=await t.deleteLoop({id:T.id}),n=u(e.result);if(n&&e.result!==`not_found`)throw Error(n)}z=!1,e.onDone(null)}catch(e){z=!1,B=`Couldn't delete it: ${e instanceof Error?e.message:String(e)}`,V=!0,$()}}}function $(){if(ge)return;let e;switch(D){case`timing`:e=we();break;case`order`:e=Te();break;case`review`:e=De();break;case`saving`:e=Oe();break;case`result`:e=ke();break;default:e=Ce()}C.replaceChildren(...e)}return $(),(async()=>{let[n,r,i,a]=await Promise.all([t.listStoredEffects().then(d).catch(()=>d({effects:[],capacity:16})),(e.library??I)().catch(()=>[]),t.getLoops(0).catch(()=>null),L()?(e.scenes??fe)().catch(()=>[]):Promise.resolve([])]);j=n;for(let e of a)P.set(e.id,e);for(let e of r)N.set(e.id,e);H=w&&i?.now.loopId===T.id,$()})(),{el:C,destroy:()=>{ge=!0}}}function R(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function z(e){let t=!1,n=v(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=L({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{R as a,ue as c,I as i,D as n,z as o,F as r,de as s,L as t};