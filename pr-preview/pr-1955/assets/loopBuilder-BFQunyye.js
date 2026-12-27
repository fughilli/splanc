const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-Di9sH6F0.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-D8TsSXG7.js","./app-startup-DsuEgmnM.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ao as t,Co as n,E as r,Gs as i,Mo as a,No as o,Oo as s,Qs as c,So as l,T as u,To as ee,Vs as d,Ya as f,Ys as p,_o as m,do as h,go as g,ko as te,mo as ne,po as _,rc as re,rs as v,uo as y,wo as ie,xo as ae,yo as oe,zs as b}from"./app-startup-Di9sH6F0.js";import{t as se}from"./power.css-B95FOfg4.js";import{i as ce,n as x,r as le,t as ue}from"./groupWrite-ZcnDi6cR.js";var S=!1;function de(){if(S||typeof document>`u`)return;S=!0;let e=document.createElement(`style`);e.textContent=C,document.head.appendChild(e)}var C=`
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
`,E=e({DURATIONS:()=>O,LoopBuilder:()=>F,durationIndex:()=>j,loopCompile:()=>P,loopLibrary:()=>ge,loopScenes:()=>pe,memberList:()=>I,openLoopBuilderSheet:()=>L,setLoopCompiler:()=>N,storePlan:()=>he});async function pe(){let{sceneStore:e}=await b(async()=>{let{sceneStore:e}=await import(`./app-startup-Di9sH6F0.js`).then(e=>e.Ct);return{sceneStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list()).filter(e=>e.saved).map(e=>({id:e.id,name:e.name||e.id,detail:`${e.entries.length} ${e.entries.length===1?`entry`:`entries`}`}))}var D=[`effects`,`timing`,`order`,`review`],O=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],k=60,A=32;function me(e){let t=e.trim();for(;new TextEncoder().encode(t).length>A;)t=[...t].slice(0,-1).join(``);return t}function j(e){let t=0;for(let[n,r]of O.entries())Math.abs(r-e)<Math.abs(O[t]-e)&&(t=n);return t}function he(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)t.sceneId||r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var M=null;function N(e){M=e}async function P(e){return M?M(e):{ok:!1}}async function ge(){let{effectStore:e}=await b(async()=>{let{effectStore:e}=await import(`./app-startup-Di9sH6F0.js`).then(e=>e._n);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function F(e){se(),de(),fe();let b=e.client,S=document.createElement(`div`);S.className=`lp-builder`;let C=e.loop!==null,w=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:n(ee(e.usedIds.map(e=>({id:e})))),T=w.entries[0]?.durationS??300,E=`effects`,A=null,M=new Map,N=new Map,F=()=>(b.welcome?.features??[]).includes(f),L=!1,R=``,z=!1,_e=null,B=!1,ve=!1,V=ce(b),ye=e=>A?.effects.find(t=>t.effectId===e)?.name||M.get(e)?.name||e,H=e=>A?.effects.some(t=>t.effectId===e)??!1,be=e=>N.get(e)?.name||e,U=e=>e.sceneId?`Scene ${be(e.sceneId)}`:ye(e.effectId),W=()=>he(w.entries,A??{effects:[],capacity:16},M);function G(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function K(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${C?`Editing a loop`:`New loop`} · step ${D.indexOf(E)+1} of ${D.length}`,e}function q(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function J(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(d({label:n,variant:`quiet`,disabled:L,onClick:t})),e&&r.append(e),r}function Y(e){E=e,R=``,$(),S.scrollIntoView?.({block:`start`})}function X(e=`Next`,t=!1){return d({label:e,variant:`primary`,disabled:L||t,onClick:()=>Y(D[D.indexOf(E)+1]??`review`)})}function Z(){let t=D.indexOf(E);t<=0?e.onDone(null):Y(D[t-1])}function xe(){let e=document.createElement(`div`);e.className=`lp-store`;let n=document.createElement(`div`);n.className=`pw-summary-title`,n.textContent=V.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let r=document.createElement(`div`);r.className=`lp-store-bar`;let i=A?.capacity||16,a=A?.effects.length??0,o=W(),s=document.createElement(`span`);s.className=`lp-store-used`,s.style.width=`${Math.min(100,a/i*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!o.fits),c.style.left=`${Math.min(100,a/i*100)}%`,c.style.width=`${Math.min(100-a/i*100,o.ids.length/i*100)}%`,r.append(s,c),r.setAttribute(`role`,`img`),r.setAttribute(`aria-label`,t(a,i));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=A===null?`Reading the lamp's effect store…`:t(a,i);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${i} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(n,r,l,u),o.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!o.fits),t.textContent=o.fits?`Saving stores ${o.ids.length} more (${o.free-o.ids.length} left after).`:`This loop needs ${o.ids.length} more places, and only ${o.free} ${o.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function Se(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=U(e);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=e.sceneId?`Each lamp shows its own part of the scene`:H(e.effectId)?`Stored on the lamp`:M.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==T&&c.push(`plays ${_(e.durationS)}`),e.crossfadeMs>0&&c.push(`${v(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=e.sceneId?`scene`:H(e.effectId)?`stored`:M.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Ae(t)),n}function Ce(){let e=[K(),...G(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),xe()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,w.entries.forEach((e,n)=>t.append(Se(e,n))),w.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=w.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(d({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:L||n||!A,onClick:()=>Me()}),d({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:L||n,onClick:()=>Pe()})),F()&&r.append(d({label:`Cue a scene`,icon:`plus`,variant:`quiet`,disabled:L||n,onClick:()=>Ne()})),e.push(r),n&&e.push(q(`A loop holds up to 16 effects.`));let i=W();return i.missing.length>0&&e.push(q(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(J(X(`Next`,w.entries.length===0||!i.fits),Z,C?`Cancel`:`Back`)),e}function we(){let e=[K(),...G(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=ae(Math.min(...w.entries.map(e=>e.durationS),T)),r=c({label:`Each effect plays for`,min:0,max:O.length-1,step:1,value:j(T),format:e=>_(O[e]??300),onInput:e=>{let t=O[e]??300;for(let e of w.entries)e.durationS===T&&(e.durationS=t);T=t},onChange:()=>$()}),a=Math.round(ne(w,{crossfadeMs:0})/1e3),s=c({label:`Crossfade`,min:1,max:k,step:1,value:Math.max(1,Math.min(k,a)),format:e=>v(e*1e3),onInput:e=>{w.crossfadeMs=Math.round(e)*1e3,l.input.value=String(Math.round(e))},onChange:()=>$()}),l=i({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(a),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(w.crossfadeMs=t*1e3)}});l.input.inputMode=`numeric`,l.input.addEventListener(`change`,()=>$()),t.append(r.el,s.el,l.el),e.push(t);let u=o({...w,name:w.name||`x`});return u&&/crossfade/.test(u)&&e.push(q(`${u} (at most ${v(n)} here).`,!0)),e.push(J(X(`Next`,!!u),Z)),e}function Te(){let e=[K(),...G(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!w.shuffle,()=>w.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,w.shuffle,()=>w.shuffle=!0)),e.push(n,J(X(),Z)),e}function Ee(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${w.entries.map(e=>`${U(e)} ${_(e.durationS)}`).join(`, `)}`);for(let t of a(w)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?U(t):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${_(h(w))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function De(){let e=[K(),...G(C?`Check and save the loop`:`Name and save the loop`)],t=i({label:`Name`,value:w.name,placeholder:`e.g. Evening`,onInput:e=>{w.name=y(e),r.disabled=L||!w.name}});t.input.maxLength=24,e.push(t.el,q(m(w)),Ee()),V.kind===`mesh`&&e.push(q(`Saved on ${le(V)}: every fixture plays it in step.`));let n=W();n.ids.length>0&&e.push(q(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${V.kind===`mesh`?`s`:``}.`)),R&&e.push(q(R,z));let r=d({label:L?`Saving…`:`Save loop`,variant:`primary`,disabled:L||!w.name||!n.fits,onClick:()=>void Re(!1)}),a=document.createElement(`div`);if(a.className=`pw-actions`,a.append(d({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:L||!w.name||!n.fits,onClick:()=>void Re(!0)})),B&&a.append(d({label:`Stop`,variant:`quiet`,disabled:L,onClick:()=>void ze()})),e.push(a,J(r,Z)),C){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(d({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:L,onClick:()=>void Be()})),e.push(t)}return e}function Oe(){return[...G(`Saving the loop…`),q(R||`Working…`)]}function ke(){let t=_e,n=[...G(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(I(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(d({label:`Done`,variant:`primary`,onClick:()=>e.onDone(w)})),n.push(r),n}function Ae(e){let t=w.entries[e];if(!t)return;let n=p(U(t),{onClose:()=>$()});n.body.classList.add(`lp-entry-sheet`);let r=null,i=()=>{let e=w.entries.indexOf(t);n.body.replaceChildren();let o=t.durationS!==T,s=c({label:`Plays for`,min:0,max:O.length-1,step:1,value:j(t.durationS),format:e=>`${_(O[e]??T)}${(O[e]??T)===T?` (like the others)`:``}`,onInput:e=>t.durationS=O[e]??T}),l=Math.round(t.crossfadeMs/1e3),u=c({label:`Fades in over`,min:0,max:k,step:1,value:Math.min(k,l),format:e=>e===0?`The loop's (${v(ne(w,{crossfadeMs:0}))})`:v(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),ee=c({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),f=document.createElement(`div`);f.className=`pw-summary`,f.append(s.el,u.el,ee.el),n.body.append(f),o&&n.body.append(q(`Plays longer or shorter than the others (${_(T)}).`));let p=document.createElement(`div`);p.className=`pw-section-title`,p.textContent=`Saved look`;let m=document.createElement(`div`);m.className=`pw-list`;let h=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let a=document.createElement(`span`);return a.className=`pw-tile-name`,a.textContent=e,r.append(a),r.addEventListener(`click`,()=>{t.keypoint=n,i()}),r};if(m.append(h(`Its own defaults`,``)),r===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=H(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,m.append(e)}else{for(let e of r)m.append(h(e,e));if(r.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,m.append(e)}}t.sceneId||n.body.append(p,m);let g=document.createElement(`div`);g.className=`pw-actions`,g.append(d({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>a(e,-1)}),d({label:`Play later`,variant:`quiet`,disabled:e>=w.entries.length-1,onClick:()=>a(e,1)}));let te=d({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{w.entries.splice(w.entries.indexOf(t),1),n.close()}}),re=d({label:`Done`,variant:`primary`,block:!0,onClick:()=>n.close()}),y=document.createElement(`div`);y.className=`lp-sheet-stack`,y.append(g,re,te),n.body.append(y)},a=(e,t)=>{let n=e+t;if(n<0||n>=w.entries.length)return;let[r]=w.entries.splice(e,1);w.entries.splice(n,0,r),i()};i(),!t.sceneId&&H(t.effectId)&&b.listKeypoints&&b.listKeypoints(0,t.effectId).then(e=>{r=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>r=[]).then(i)}function je(e,t,n){let r=p(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{w.entries.push(l(e.id,T)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Me(){je(`Add from the lamp`,(A?.effects??[]).map(e=>({id:e.effectId,name:e.name||M.get(e.effectId)?.name||e.effectId,hint:w.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Ne(){let e=p(`Cue a scene`,{onClose:()=>$()}),t=document.createElement(`div`);t.className=`pw-list`;for(let n of N.values()){let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`;let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=n.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=`${n.detail} · every lamp shows its own part`,i.append(a,o),r.append(i),r.addEventListener(`click`,()=>{w.entries.push(ie(n.id,T)),e.close()}),t.append(r)}if(N.size===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No scenes are saved to the lamps yet. Make one in the library (Effects ▸ Scenes) and save it.`,t.append(e)}e.body.append(t)}function Pe(){let e=W();je(`Add from your library`,[...M.values()].filter(e=>!H(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>V.kind===`mesh`&&typeof b.meshSend==`function`;async function Fe(t){let n=W().ids,r=e.compile??P;for(let[e,i]of n.entries()){let a=M.get(i);R=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let o=await r(a.source);if(!o.ok||!o.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let s=me(a.name);if(Q()&&b.meshStoreEffect){let{mesh:e}=await b.meshStoreEffect(i,s,o.bytecode);t?.add(e,b.meshState?.node??0)}else await b.storeEffect(i,s,o.bytecode)}n.length>0&&(A=u(await b.listStoredEffects()))}async function Ie(e){if(R=`Writing the loop…`,$(),Q()){let t=o(w);if(t)throw Error(t);for(let t of te(w,1))await x(b,{type:`set_loop`,...t},e)}else await s(b,w,8)}async function Le(e){R=`Starting it…`,$();let t=g(`play`,{loopId:w.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await x(b,{type:`loop_control`,...t},e);else{let e=oe((await b.loopControl(t)).result);if(e)throw Error(e)}B=!0}async function Re(t){if(L)return;w.name=y(w.name);let n=o(w);if(n){R=n,z=!0,$();return}L=!0,z=!1,E=`saving`;let i=Q()?new ue:null;try{await Fe(i),await Ie(i),t&&await Le(i),L=!1,i?(_e=i,Y(`result`)):e.onDone(w)}catch(e){L=!1,R=`Couldn't save: ${e instanceof Error?r(e):String(e)}`,z=!0,E=`review`,$()}}async function ze(){L=!0,$();try{let e=g(`stop`);Q()?await x(b,{type:`loop_control`,...e},new ue):await b.loopControl(e),B=!1,R=`Stopped. The lamp stays on the effect it was showing.`,z=!1}catch(e){R=`Couldn't stop it: ${e instanceof Error?e.message:String(e)}`,z=!0}finally{L=!1,$()}}async function Be(){if(await re({title:`Delete this loop?`,message:`“${w.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){L=!0,$();try{if(Q())await x(b,{type:`delete_loop`,id:w.id},new ue);else{let e=await b.deleteLoop({id:w.id}),t=oe(e.result);if(t&&e.result!==`not_found`)throw Error(t)}L=!1,e.onDone(null)}catch(e){L=!1,R=`Couldn't delete it: ${e instanceof Error?e.message:String(e)}`,z=!0,$()}}}function $(){if(ve)return;let e;switch(E){case`timing`:e=we();break;case`order`:e=Te();break;case`review`:e=De();break;case`saving`:e=Oe();break;case`result`:e=ke();break;default:e=Ce()}S.replaceChildren(...e)}return $(),(async()=>{let[t,n,r,i]=await Promise.all([b.listStoredEffects().then(u).catch(()=>u({effects:[],capacity:16})),(e.library??ge)().catch(()=>[]),b.getLoops(0).catch(()=>null),F()?(e.scenes??pe)().catch(()=>[]):Promise.resolve([])]);A=t;for(let e of i)N.set(e.id,e);for(let e of n)M.set(e.id,e);B=C&&r?.now.loopId===w.id,$()})(),{el:S,destroy:()=>{ve=!0}}}function I(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function L(e){let t=!1,n=p(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=F({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{I as a,de as c,ge as i,E as n,L as o,P as r,fe as s,F as t};