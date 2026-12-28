const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-BQSVy8Zl.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-BUkzAVha.js","./app-startup-CJaR19e0.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$o as t,Cc as n,E as r,Go as i,Jo as a,Ls as o,T as s,Wo as c,Xo as l,Zo as ee,ac as u,as as te,cs as d,dc as f,fs as p,hc as m,is as h,ko as ne,ls as re,ns as g,ps as _,qo as v,rs as ie,sc as y,ts as ae,us as oe,vc as b}from"./app-startup-BQSVy8Zl.js";import{t as se}from"./power.css-B95FOfg4.js";import{i as ce,n as x,r as le,t as ue}from"./groupWrite-CbKIAfxm.js";var S=!1;function de(){if(S||typeof document>`u`)return;S=!0;let e=document.createElement(`style`);e.textContent=C,document.head.appendChild(e)}var C=`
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
`,w=!1;function fe(){if(w||typeof document>`u`)return;w=!0;let e=document.createElement(`style`);e.textContent=T,document.head.appendChild(e)}var T=`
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
`,E=e({DURATIONS:()=>O,LoopBuilder:()=>I,durationIndex:()=>j,loopCompile:()=>P,loopLibrary:()=>F,loopScenes:()=>pe,memberList:()=>L,openLoopBuilderSheet:()=>R,setLoopCompiler:()=>N,storePlan:()=>he});async function pe(){let{sceneStore:e}=await u(async()=>{let{sceneStore:e}=await import(`./app-startup-BQSVy8Zl.js`).then(e=>e.St);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var D=[`effects`,`timing`,`order`,`review`],O=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],k=60,A=32;function me(e){let t=e.trim();for(;new TextEncoder().encode(t).length>A;)t=[...t].slice(0,-1).join(``);return t}function j(e){let t=0;for(let[n,r]of O.entries())Math.abs(r-e)<Math.abs(O[t]-e)&&(t=n);return t}function he(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var M=null;function N(e){M=e}async function P(e){return M?M(e):{ok:!1}}async function F(){let{effectStore:e}=await u(async()=>{let{effectStore:e}=await import(`./app-startup-BQSVy8Zl.js`).then(e=>e.gn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function I(e){se(),de(),fe();let u=e.client,S=document.createElement(`div`);S.className=`lp-builder`;let C=e.loop!==null,w=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:ie(te(e.usedIds.map(e=>({id:e})))),T=w.entries[0]?.durationS??300,E=`effects`,A=null,M=new Map,N=new Map,I=()=>(u.welcome?.features??[]).includes(ne),R=!1,z=``,B=!1,ge=null,V=!1,_e=!1,H=ce(u),ve=e=>A?.effects.find(t=>t.effectId===e)?.name||M.get(e)?.name||e,U=e=>A?.effects.some(t=>t.effectId===e)??!1,ye=e=>N.get(e)?.name||e,W=e=>e.sceneId?`Scene ${ye(e.sceneId)}`:ve(e.effectId),G=()=>he(w.entries,A??{effects:[],capacity:16},M);function K(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function q(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${C?`Editing a loop`:`New loop`} · step ${D.indexOf(E)+1} of ${D.length}`,e}function J(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function Y(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(y({label:n,variant:`quiet`,disabled:R,onClick:t})),e&&r.append(e),r}function X(e){E=e,z=``,$(),S.scrollIntoView?.({block:`start`})}function be(e=`Next`,t=!1){return y({label:e,variant:`primary`,disabled:R||t,onClick:()=>X(D[D.indexOf(E)+1]??`review`)})}function Z(){let t=D.indexOf(E);t<=0?e.onDone(null):X(D[t-1])}function xe(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=H.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let n=document.createElement(`div`);n.className=`lp-store-bar`;let r=A?.capacity||16,i=A?.effects.length??0,a=G(),o=document.createElement(`span`);o.className=`lp-store-used`,o.style.width=`${Math.min(100,i/r*100)}%`;let s=document.createElement(`span`);s.className=`lp-store-add`,s.dataset.over=String(!a.fits),s.style.left=`${Math.min(100,i/r*100)}%`,s.style.width=`${Math.min(100-i/r*100,a.ids.length/r*100)}%`,n.append(o,s),n.setAttribute(`role`,`img`),n.setAttribute(`aria-label`,oe(i,r));let c=document.createElement(`div`);c.className=`pw-summary-val`,c.textContent=A===null?`Reading the lamp's effect store…`:oe(i,r);let l=document.createElement(`div`);if(l.className=`pw-tile-hint`,l.textContent=`A lamp holds ${r} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,n,c,l),a.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!a.fits),t.textContent=a.fits?`Saving stores ${a.ids.length} more (${a.free-a.ids.length} left after).`:`This loop needs ${a.ids.length} more places, and only ${a.free} ${a.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Se(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=W(e);let s=document.createElement(`span`);s.className=`pw-tile-hint`;let c=e.sceneId?`Each lamp shows its own part of the scene`:U(e.effectId)?`Stored on the lamp`:M.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,l=[];return e.durationS!==T&&l.push(`plays ${v(e.durationS)}`),e.crossfadeMs>0&&l.push(`${o(e.crossfadeMs)} fade in`),e.keypoint&&l.push(`look “${e.keypoint}”`),e.brightness>0&&l.push(`${Math.round(e.brightness*100)}%`),s.textContent=[c,...l].join(` · `),i.append(a,s),n.dataset.state=e.sceneId?`scene`:U(e.effectId)?`stored`:M.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Ae(t)),n}function Ce(){let e=[q(),...K(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),xe()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,w.entries.forEach((e,n)=>t.append(Se(e,n))),w.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=w.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(y({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:R||n||!A,onClick:()=>Me()}),y({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:R||n,onClick:()=>Pe()})),I()&&r.append(y({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:R||n,onClick:()=>Ne()})),e.push(r),n&&e.push(J(`A loop holds up to 16 effects.`));let i=G();return i.missing.length>0&&e.push(J(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(Y(be(`Next`,w.entries.length===0||!i.fits),Z,C?`Cancel`:`Back`)),e}function we(){let e=[q(),...K(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=ae(Math.min(...w.entries.map(e=>e.durationS),T)),r=b({label:`Each effect plays for`,min:0,max:O.length-1,step:1,value:j(T),format:e=>v(O[e]??300),onInput:e=>{let t=O[e]??300;for(let e of w.entries)e.durationS===T&&(e.durationS=t);T=t},onChange:()=>$()}),i=Math.round(a(w,{crossfadeMs:0})/1e3),s=b({label:`Crossfade`,min:1,max:k,step:1,value:Math.max(1,Math.min(k,i)),format:e=>o(e*1e3),onInput:e=>{w.crossfadeMs=Math.round(e)*1e3,c.input.value=String(Math.round(e))},onChange:()=>$()}),c=f({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(w.crossfadeMs=t*1e3)}});c.input.inputMode=`numeric`,c.input.addEventListener(`change`,()=>$()),t.append(r.el,s.el,c.el),e.push(t);let l=_({...w,name:w.name||`x`});return l&&/crossfade/.test(l)&&e.push(J(`${l} (at most ${o(n)} here).`,!0)),e.push(Y(be(`Next`,!!l),Z)),e}function Te(){let e=[q(),...K(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!w.shuffle,()=>w.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,w.shuffle,()=>w.shuffle=!0)),e.push(n,Y(be(),Z)),e}function Ee(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${w.entries.map(e=>`${W(e)} ${v(e.durationS)}`).join(`, `)}`);for(let t of p(w)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?W(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${v(i(w))}, then round again`,t.append(n,r);let a=document.createElement(`div`);return a.className=`lp-timeline-wrap`,a.append(e,t),a}function De(){let e=[q(),...K(C?`Check and save the loop`:`Name and save the loop`)],t=f({label:`Name`,value:w.name,placeholder:`e.g. Evening`,onInput:e=>{w.name=c(e),r.disabled=R||!w.name}});t.input.maxLength=24,e.push(t.el,J(ee(w)),Ee()),H.kind===`mesh`&&e.push(J(`Saved on ${le(H)}: every fixture plays it in step.`));let n=G();n.ids.length>0&&e.push(J(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${H.kind===`mesh`?`s`:``}.`)),z&&e.push(J(z,B));let r=y({label:R?`Saving…`:`Save loop`,variant:`primary`,disabled:R||!w.name||!n.fits,onClick:()=>void Re(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(y({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:R||!w.name||!n.fits,onClick:()=>void Re(!0)})),V&&i.append(y({label:`Stop`,variant:`quiet`,disabled:R,onClick:()=>void ze()})),e.push(i,Y(r,Z)),C){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(y({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:R,onClick:()=>void Be()})),e.push(t)}return e}function Oe(){return[...K(`Saving the loop…`),J(z||`Working…`)]}function ke(){let t=ge,n=[...K(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(L(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(y({label:`Done`,variant:`primary`,onClick:()=>e.onDone(w)})),n.push(r),n}function Ae(e){let t=w.entries[e];if(!t)return;let n=m(W(t),{onClose:()=>$()});n.body.classList.add(`lp-entry-sheet`);let r=null,i=()=>{let e=w.entries.indexOf(t);n.body.replaceChildren();let c=t.durationS!==T,l=b({label:`Plays for`,min:0,max:O.length-1,step:1,value:j(t.durationS),format:e=>`${v(O[e]??T)}${(O[e]??T)===T?` (like the others)`:``}`,onInput:e=>t.durationS=O[e]??T}),ee=Math.round(t.crossfadeMs/1e3),u=b({label:`Fades in over`,min:0,max:k,step:1,value:Math.min(k,ee),format:e=>e===0?`The loop's (${o(a(w,{crossfadeMs:0}))})`:o(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),te=b({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(l.el,u.el,te.el),n.body.append(d),c&&n.body.append(J(`Plays longer or shorter than the others (${v(T)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let p=document.createElement(`div`);p.className=`pw-list`;let m=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let a=document.createElement(`span`);return a.className=`pw-tile-name`,a.textContent=e,r.append(a),r.addEventListener(`click`,()=>{t.keypoint=n,i()}),r};if(p.append(m(`Its own defaults`,``)),r===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=U(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,p.append(e)}else{for(let e of r)p.append(m(e,e));if(r.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,p.append(e)}}t.sceneId||n.body.append(f,p);let h=document.createElement(`div`);h.className=`pw-actions`,h.append(y({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),y({label:`Play later`,variant:`quiet`,disabled:e>=w.entries.length-1,onClick:()=>s(e,1)}));let ne=y({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{w.entries.splice(w.entries.indexOf(t),1),n.close()}}),re=y({label:`Done`,variant:`primary`,block:!0,onClick:()=>n.close()}),g=document.createElement(`div`);g.className=`lp-sheet-stack`,g.append(h,re,ne),n.body.append(g)},s=(e,t)=>{let n=e+t;if(n<0||n>=w.entries.length)return;let[r]=w.entries.splice(e,1);w.entries.splice(n,0,r),i()};i(),!t.sceneId&&U(t.effectId)&&u.listKeypoints&&u.listKeypoints(0,t.effectId).then(e=>{r=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>r=[]).then(i)}function je(e,t,n){let r=m(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{w.entries.push(g(e.id,T)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Me(){je(`Add from the lamp`,(A?.effects??[]).map(e=>({id:e.effectId,name:e.name||M.get(e.effectId)?.name||e.effectId,hint:w.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Ne(){let e=m(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of N.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{w.entries.push(h(n.id,T)),e.close()}),t.append(r)}if(N.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Pe(){let e=G();je(`Add from your library`,[...M.values()].filter(e=>!U(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>H.kind===`mesh`&&typeof u.meshSend==`function`;async function Fe(t){let n=G().ids,r=e.compile??P;for(let[e,i]of n.entries()){let a=M.get(i);z=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let o=await r(a.source);if(!o.ok||!o.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let s=me(a.name);if(Q()&&u.meshStoreEffect){let{mesh:e}=await u.meshStoreEffect(i,s,o.bytecode);t?.add(e,u.meshState?.node??0)}else await u.storeEffect(i,s,o.bytecode)}n.length>0&&(A=s(await u.listStoredEffects()))}async function Ie(e){if(z=`Writing the loop…`,$(),Q()){let t=_(w);if(t)throw Error(t);for(let t of re(w,1))await x(u,{type:`set_loop`,...t},e)}else await d(u,w,8)}async function Le(e){z=`Starting it…`,$();let n=l(`play`,{loopId:w.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await x(u,{type:`loop_control`,...n},e);else{let e=t((await u.loopControl(n)).result);if(e)throw Error(e)}V=!0}async function Re(t){if(R)return;w.name=c(w.name);let n=_(w);if(n){z=n,B=!0,$();return}R=!0,B=!1,E=`saving`;let i=Q()?new ue:null;try{await Fe(i),await Ie(i),t&&await Le(i),R=!1,i?(ge=i,X(`result`)):e.onDone(w)}catch(e){R=!1,z=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,B=!0,E=`review`,$()}}async function ze(){R=!0,$();try{let e=l(`stop`);Q()?await x(u,{type:`loop_control`,...e},new ue):await u.loopControl(e),V=!1,z=`Stopped. The lamp stays on the effect it was showing.`,B=!1}catch(e){z=`Couldn't stop it: ${r(e)}`,B=!0}finally{R=!1,$()}}async function Be(){if(await n({title:`Delete this loop?`,message:`“${w.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){R=!0,$();try{if(Q())await x(u,{type:`delete_loop`,id:w.id},new ue);else{let e=await u.deleteLoop({id:w.id}),n=t(e.result);if(n&&e.result!==`not_found`)throw Error(n)}R=!1,e.onDone(null)}catch(e){R=!1,z=`Couldn't delete it: ${r(e)}`,B=!0,$()}}}function $(){if(_e)return;let e;switch(E){case`timing`:e=we();break;case`order`:e=Te();break;case`review`:e=De();break;case`saving`:e=Oe();break;case`result`:e=ke();break;default:e=Ce()}S.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,i]=await Promise.all([u.listStoredEffects().then(s).catch(()=>s({effects:[],capacity:16})),(e.library??F)().catch(()=>[]),u.getLoops(0).catch(()=>null),I()?(e.scenes??pe)().catch(()=>[]):Promise.resolve([])]);A=t;for(let e of i)N.set(e.id,e);for(let e of n)M.set(e.id,e);V=C&&r?.now.loopId===w.id,$()})(),{el:S,destroy:()=>{_e=!0}}}function L(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function R(e){let t=!1,n=m(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=I({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{L as a,de as c,F as i,E as n,R as o,P as r,fe as s,I as t};