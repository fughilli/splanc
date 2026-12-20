const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-ByhR0RbQ.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-D5Z8Cp_D.js","./app-startup-X2jveTs1.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Aa as t,Ba as n,Da as r,E as i,Fa as a,Ha as o,Jo as s,Ma as c,Na as l,Oa as u,Pa as d,Ra as f,Sa as p,T as m,Ta as ee,Ua as h,Xo as g,_a as _,ba as v,es as y,fs as te,is as b,ma as x,po as S,ss as C,wa as w,xa as ne,ya as T,za as re}from"./app-startup-ByhR0RbQ.js";import{t as ie}from"./power.css-BOrPGeZg.js";var E=!1;function ae(){if(E||typeof document>`u`)return;E=!0;let e=document.createElement(`style`);e.textContent=D,document.head.appendChild(e)}var D=`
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
`;function oe(e){if(!e||!x(e.welcome)||!e.meshAll)return{kind:`lamp`};let t=_(e.meshState).length;return t>0?{kind:`mesh`,fixtures:t+1}:{kind:`lamp`}}function se(e){return e.kind===`lamp`?`this lamp`:`all ${e.fixtures} fixtures in this mesh`}var O=[`MESH_MEMBER_OK`,`MESH_MEMBER_MISSING`,`MESH_MEMBER_REFUSED`,`MESH_MEMBER_FAILED`];function k(e,t){let n=typeof e==`number`?O[e]??String(e):e??`MESH_MEMBER_OK`;return n===`MESH_MEMBER_OK`?{ok:!0,text:`Saved`}:n===`MESH_MEMBER_MISSING`?{ok:!1,text:`Didn't answer in time`}:n===`MESH_MEMBER_REFUSED`?{ok:!1,text:`Refused it (its firmware may be too old)`}:t===45089?{ok:!1,text:`Effect store full: delete an effect on it first`}:t===45090?{ok:!1,text:`Low on flash: delete an effect on it first`}:t===45091?{ok:!1,text:`Has no effect store (update its firmware)`}:{ok:!1,text:`Couldn't apply it`}}var A=class{byNode=new Map;error=null;add(e,t=0){if(!e)return;let n=v(e);if(n){this.error=n;return}e.gatewayStatus?this.set(t,{ok:!1,text:`Couldn't apply it`}):this.byNode.has(t)||this.set(t,{ok:!0,text:`Saved`});for(let t of e.members??[]){let e=t.code;this.set(t.node,k(t.status,e))}}set(e,t){let n=this.byNode.get(e);n&&!n.ok||this.byNode.set(e,{node:e,...t})}rows(){return[...this.byNode.values()].sort((e,t)=>Number(e.ok)-Number(t.ok)||e.node-t.node)}get allOk(){return this.error===null&&this.rows().every(e=>e.ok)}line(){if(this.error)return`The mesh didn't take it: ${this.error}`;let e=this.rows(),t=e.filter(e=>e.ok).length;return e.length===0?`No fixture answered`:t===e.length?`Saved on all ${e.length} fixtures`:`Saved on ${t} of ${e.length} fixtures`}};async function j(e,t,n,r=4e3){let i=await e.meshSend(t,{timeoutMs:r});if(T(i)!==null)throw Error(v(i)??`the mesh refused it`);n.add(i,e.meshState?.node??0)}var M=!1;function ce(){if(M||typeof document>`u`)return;M=!0;let e=document.createElement(`style`);e.textContent=N,document.head.appendChild(e)}var N=`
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
`,P=e({DURATIONS:()=>I,LoopBuilder:()=>W,durationIndex:()=>z,loopCompile:()=>H,loopLibrary:()=>U,memberList:()=>de,openLoopBuilderSheet:()=>G,setLoopCompiler:()=>V,storePlan:()=>ue}),F=[`effects`,`timing`,`order`,`review`],I=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],L=60,R=32;function le(e){let t=e.trim();for(;new TextEncoder().encode(t).length>R;)t=[...t].slice(0,-1).join(``);return t}function z(e){let t=0;for(let[n,r]of I.entries())Math.abs(r-e)<Math.abs(I[t]-e)&&(t=n);return t}function ue(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var B=null;function V(e){B=e}async function H(e){return B?B(e):{ok:!1}}async function U(){let{effectStore:e}=await s(async()=>{let{effectStore:e}=await import(`./app-startup-ByhR0RbQ.js`).then(e=>e.mn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function W(e){ie(),ae(),ce();let s=e.client,_=document.createElement(`div`);_.className=`lp-builder`;let v=e.loop!==null,x=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:d(a(e.usedIds.map(e=>({id:e})))),T=x.entries[0]?.durationS??300,E=`effects`,D=null,O=new Map,k=!1,M=``,N=!1,P=null,R=!1,B=!1,V=oe(s),W=e=>D?.effects.find(t=>t.effectId===e)?.name||O.get(e)?.name||e,G=e=>D?.effects.some(t=>t.effectId===e)??!1,K=()=>ue(x.entries,D??{effects:[],capacity:16},O);function q(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function J(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${v?`Editing a loop`:`New loop`} · step ${F.indexOf(E)+1} of ${F.length}`,e}function Y(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function X(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(g({label:n,variant:`quiet`,disabled:k,onClick:t})),e&&r.append(e),r}function fe(e){E=e,M=``,$(),_.scrollIntoView?.({block:`start`})}function pe(e=`Next`,t=!1){return g({label:e,variant:`primary`,disabled:k||t,onClick:()=>fe(F[F.indexOf(E)+1]??`review`)})}function Z(){let t=F.indexOf(E);t<=0?e.onDone(null):fe(F[t-1])}function me(){let e=document.createElement(`div`);e.className=`lp-store`;let t=document.createElement(`div`);t.className=`pw-summary-title`,t.textContent=V.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let r=document.createElement(`div`);r.className=`lp-store-bar`;let i=D?.capacity||16,a=D?.effects.length??0,o=K(),s=document.createElement(`span`);s.className=`lp-store-used`,s.style.width=`${Math.min(100,a/i*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!o.fits),c.style.left=`${Math.min(100,a/i*100)}%`,c.style.width=`${Math.min(100-a/i*100,o.ids.length/i*100)}%`,r.append(s,c),r.setAttribute(`role`,`img`),r.setAttribute(`aria-label`,n(a,i));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=D===null?`Reading the lamp's effect store…`:n(a,i);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${i} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(t,r,l,u),o.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!o.fits),t.textContent=o.fits?`Saving stores ${o.ids.length} more (${o.free-o.ids.length} left after).`:`This loop needs ${o.ids.length} more places, and only ${o.free} ${o.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function he(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=W(e.effectId);let o=document.createElement(`span`);o.className=`pw-tile-hint`;let s=G(e.effectId)?`Stored on the lamp`:O.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,c=[];return e.durationS!==T&&c.push(`plays ${w(e.durationS)}`),e.crossfadeMs>0&&c.push(`${S(e.crossfadeMs)} fade in`),e.keypoint&&c.push(`look “${e.keypoint}”`),e.brightness>0&&c.push(`${Math.round(e.brightness*100)}%`),o.textContent=[s,...c].join(` · `),i.append(a,o),n.dataset.state=G(e.effectId)?`stored`:O.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Ce(t)),n}function ge(){let e=[J(),...q(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),me()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,x.entries.forEach((e,n)=>t.append(he(e,n))),x.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=x.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(g({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:k||n||!D,onClick:()=>Te()}),g({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:k||n,onClick:()=>Ee()})),e.push(r),n&&e.push(Y(`A loop holds up to 16 effects.`));let i=K();return i.missing.length>0&&e.push(Y(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(X(pe(`Next`,x.entries.length===0||!i.fits),Z,v?`Cancel`:`Back`)),e}function _e(){let e=[J(),...q(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=c(Math.min(...x.entries.map(e=>e.durationS),T)),r=C({label:`Each effect plays for`,min:0,max:I.length-1,step:1,value:z(T),format:e=>w(I[e]??300),onInput:e=>{let t=I[e]??300;for(let e of x.entries)e.durationS===T&&(e.durationS=t);T=t},onChange:()=>$()}),i=Math.round(ee(x,{crossfadeMs:0})/1e3),a=C({label:`Crossfade`,min:1,max:L,step:1,value:Math.max(1,Math.min(L,i)),format:e=>S(e*1e3),onInput:e=>{x.crossfadeMs=Math.round(e)*1e3,o.input.value=String(Math.round(e))},onChange:()=>$()}),o=y({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(x.crossfadeMs=t*1e3)}});o.input.inputMode=`numeric`,o.input.addEventListener(`change`,()=>$()),t.append(r.el,a.el,o.el),e.push(t);let s=h({...x,name:x.name||`x`});return s&&/crossfade/.test(s)&&e.push(Y(`${s} (at most ${S(n)} here).`,!0)),e.push(X(pe(`Next`,!!s),Z)),e}function ve(){let e=[J(),...q(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!x.shuffle,()=>x.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,x.shuffle,()=>x.shuffle=!0)),e.push(n,X(pe(),Z)),e}function ye(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${x.entries.map(e=>`${W(e.effectId)} ${w(e.durationS)}`).join(`, `)}`);for(let t of o(x)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?W(t.effectId):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${w(p(x))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function be(){let e=[J(),...q(v?`Check and save the loop`:`Name and save the loop`)],t=y({label:`Name`,value:x.name,placeholder:`e.g. Evening`,onInput:e=>{x.name=ne(e),r.disabled=k||!x.name}});t.input.maxLength=24,e.push(t.el,Y(u(x)),ye()),V.kind===`mesh`&&e.push(Y(`Saved on ${se(V)}: every fixture plays it in step.`));let n=K();n.ids.length>0&&e.push(Y(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${V.kind===`mesh`?`s`:``}.`)),M&&e.push(Y(M,N));let r=g({label:k?`Saving…`:`Save loop`,variant:`primary`,disabled:k||!x.name||!n.fits,onClick:()=>void Ae(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(g({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:k||!x.name||!n.fits,onClick:()=>void Ae(!0)})),R&&i.append(g({label:`Stop`,variant:`quiet`,disabled:k,onClick:()=>void je()})),e.push(i,X(r,Z)),v){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(g({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:k,onClick:()=>void Me()})),e.push(t)}return e}function xe(){return[...q(`Saving the loop…`),Y(M||`Working…`)]}function Se(){let t=P,n=[...q(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(de(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(g({label:`Done`,variant:`primary`,onClick:()=>e.onDone(x)})),n.push(r),n}function Ce(e){let t=x.entries[e];if(!t)return;let n=b(W(t.effectId),{onClose:()=>$()});n.body.classList.add(`lp-entry-sheet`);let r=null,i=()=>{let e=x.entries.indexOf(t);n.body.replaceChildren();let o=t.durationS!==T,s=C({label:`Plays for`,min:0,max:I.length-1,step:1,value:z(t.durationS),format:e=>`${w(I[e]??T)}${(I[e]??T)===T?` (like the others)`:``}`,onInput:e=>t.durationS=I[e]??T}),c=Math.round(t.crossfadeMs/1e3),l=C({label:`Fades in over`,min:0,max:L,step:1,value:Math.min(L,c),format:e=>e===0?`The loop's (${S(ee(x,{crossfadeMs:0}))})`:S(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),u=C({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),d=document.createElement(`div`);d.className=`pw-summary`,d.append(s.el,l.el,u.el),n.body.append(d),o&&n.body.append(Y(`Plays longer or shorter than the others (${w(T)}).`));let f=document.createElement(`div`);f.className=`pw-section-title`,f.textContent=`Saved look`;let p=document.createElement(`div`);p.className=`pw-list`;let m=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let a=document.createElement(`span`);return a.className=`pw-tile-name`,a.textContent=e,r.append(a),r.addEventListener(`click`,()=>{t.keypoint=n,i()}),r};if(p.append(m(`Its own defaults`,``)),r===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=G(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,p.append(e)}else{for(let e of r)p.append(m(e,e));if(r.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,p.append(e)}}n.body.append(f,p);let h=document.createElement(`div`);h.className=`pw-actions`,h.append(g({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>a(e,-1)}),g({label:`Play later`,variant:`quiet`,disabled:e>=x.entries.length-1,onClick:()=>a(e,1)}));let _=g({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{x.entries.splice(x.entries.indexOf(t),1),n.close()}}),v=g({label:`Done`,variant:`primary`,block:!0,onClick:()=>n.close()}),y=document.createElement(`div`);y.className=`lp-sheet-stack`,y.append(h,v,_),n.body.append(y)},a=(e,t)=>{let n=e+t;if(n<0||n>=x.entries.length)return;let[r]=x.entries.splice(e,1);x.entries.splice(n,0,r),i()};i(),G(t.effectId)&&s.listKeypoints&&s.listKeypoints(0,t.effectId).then(e=>{r=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>r=[]).then(i)}function we(e,t,n){let r=b(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{x.entries.push(l(e.id,T)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Te(){we(`Add from the lamp`,(D?.effects??[]).map(e=>({id:e.effectId,name:e.name||O.get(e.effectId)?.name||e.effectId,hint:x.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Ee(){let e=K();we(`Add from your library`,[...O.values()].filter(e=>!G(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>V.kind===`mesh`&&typeof s.meshSend==`function`;async function De(t){let n=K().ids,r=e.compile??H;for(let[e,i]of n.entries()){let a=O.get(i);M=`Storing ${a.name} on the lamp${Q()?`s`:``} (${e+1} of ${n.length})…`,$();let o=await r(a.source);if(!o.ok||!o.bytecode)throw Error(`${a.name} doesn't compile; fix it in the effect editor first`);let c=le(a.name);if(Q()&&s.meshStoreEffect){let{mesh:e}=await s.meshStoreEffect(i,c,o.bytecode);t?.add(e,s.meshState?.node??0)}else await s.storeEffect(i,c,o.bytecode)}n.length>0&&(D=m(await s.listStoredEffects()))}async function Oe(e){if(M=`Writing the loop…`,$(),Q()){let t=h(x);if(t)throw Error(t);for(let t of re(x,1))await j(s,{type:`set_loop`,...t},e)}else await f(s,x,8)}async function ke(e){M=`Starting it…`,$();let n=r(`play`,{loopId:x.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await j(s,{type:`loop_control`,...n},e);else{let e=t((await s.loopControl(n)).result);if(e)throw Error(e)}R=!0}async function Ae(t){if(k)return;x.name=ne(x.name);let n=h(x);if(n){M=n,N=!0,$();return}k=!0,N=!1,E=`saving`;let r=Q()?new A:null;try{await De(r),await Oe(r),t&&await ke(r),k=!1,r?(P=r,fe(`result`)):e.onDone(x)}catch(e){k=!1,M=`Couldn't save: ${e instanceof Error?i(e):String(e)}`,N=!0,E=`review`,$()}}async function je(){k=!0,$();try{let e=r(`stop`);Q()?await j(s,{type:`loop_control`,...e},new A):await s.loopControl(e),R=!1,M=`Stopped. The lamp stays on the effect it was showing.`,N=!1}catch(e){M=`Couldn't stop it: ${e instanceof Error?e.message:String(e)}`,N=!0}finally{k=!1,$()}}async function Me(){if(await te({title:`Delete this loop?`,message:`“${x.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){k=!0,$();try{if(Q())await j(s,{type:`delete_loop`,id:x.id},new A);else{let e=await s.deleteLoop({id:x.id}),n=t(e.result);if(n&&e.result!==`not_found`)throw Error(n)}k=!1,e.onDone(null)}catch(e){k=!1,M=`Couldn't delete it: ${e instanceof Error?e.message:String(e)}`,N=!0,$()}}}function $(){if(B)return;let e;switch(E){case`timing`:e=_e();break;case`order`:e=ve();break;case`review`:e=be();break;case`saving`:e=xe();break;case`result`:e=Se();break;default:e=ge()}_.replaceChildren(...e)}return $(),(async()=>{let[t,n,r]=await Promise.all([s.listStoredEffects().then(m).catch(()=>m({effects:[],capacity:16})),(e.library??U)().catch(()=>[]),s.getLoops(0).catch(()=>null)]);D=t;for(let e of n)O.set(e.id,e);R=v&&r?.now.loopId===x.id,$()})(),{el:_,destroy:()=>{B=!0}}}function de(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function G(e){let t=!1,n=b(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=W({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{de as a,A as c,oe as d,ae as f,U as i,j as l,P as n,G as o,H as r,ce as s,W as t,se as u};