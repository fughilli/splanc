const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./app-startup-Beg7k0C0.js","./rolldown-runtime-QTnfLwEv.js","./thumbnail-runtime-D5Z8Cp_D.js","./app-startup-X2jveTs1.css"])))=>i.map(i=>d[i]);
import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$a as t,Aa as n,Ba as r,Da as i,E as a,Eo as o,Es as s,Fa as c,Ga as l,Ja as u,Ka as ee,La as d,Ma as f,Na as p,Pa as m,Qa as h,Ra as te,T as g,Ua as _,Va as ne,Za as re,cs as v,ms as y,no as b,qa as ie,to as ae,us as x,vs as S,xs as C}from"./app-startup-Beg7k0C0.js";import{t as oe}from"./power.css-BOrPGeZg.js";var w=!1;function se(){if(w||typeof document>`u`)return;w=!0;let e=document.createElement(`style`);e.textContent=T,document.head.appendChild(e)}var T=`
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
`;function ce(e){if(!e||!i(e.welcome)||!e.meshAll)return{kind:`lamp`};let t=n(e.meshState).length;return t>0?{kind:`mesh`,fixtures:t+1}:{kind:`lamp`}}function le(e){return e.kind===`lamp`?`this lamp`:`all ${e.fixtures} fixtures in this mesh`}var E=[`MESH_MEMBER_OK`,`MESH_MEMBER_MISSING`,`MESH_MEMBER_REFUSED`,`MESH_MEMBER_FAILED`];function D(e,t){let n=typeof e==`number`?E[e]??String(e):e??`MESH_MEMBER_OK`;return n===`MESH_MEMBER_OK`?{ok:!0,text:`Saved`}:n===`MESH_MEMBER_MISSING`?{ok:!1,text:`Didn't answer in time`}:n===`MESH_MEMBER_REFUSED`?{ok:!1,text:`Refused it (its firmware may be too old)`}:t===45089?{ok:!1,text:`Effect store full: delete an effect on it first`}:t===45090?{ok:!1,text:`Low on flash: delete an effect on it first`}:t===45091?{ok:!1,text:`Has no effect store (update its firmware)`}:{ok:!1,text:`Couldn't apply it`}}var O=class{byNode=new Map;error=null;add(e,t=0){if(!e)return;let n=p(e);if(n){this.error=n;return}e.gatewayStatus?this.set(t,{ok:!1,text:`Couldn't apply it`}):this.byNode.has(t)||this.set(t,{ok:!0,text:`Saved`});for(let t of e.members??[]){let e=t.code;this.set(t.node,D(t.status,e))}}set(e,t){let n=this.byNode.get(e);n&&!n.ok||this.byNode.set(e,{node:e,...t})}rows(){return[...this.byNode.values()].sort((e,t)=>Number(e.ok)-Number(t.ok)||e.node-t.node)}get allOk(){return this.error===null&&this.rows().every(e=>e.ok)}line(){if(this.error)return`The mesh didn't take it: ${this.error}`;let e=this.rows(),t=e.filter(e=>e.ok).length;return e.length===0?`No fixture answered`:t===e.length?`Saved on all ${e.length} fixtures`:`Saved on ${t} of ${e.length} fixtures`}};async function k(e,t,n,r=4e3){let i=await e.meshSend(t,{timeoutMs:r});if(f(i)!==null)throw Error(p(i)??`the mesh refused it`);n.add(i,e.meshState?.node??0)}var A=!1;function ue(){if(A||typeof document>`u`)return;A=!0;let e=document.createElement(`style`);e.textContent=j,document.head.appendChild(e)}var j=`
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
`,M=e({DURATIONS:()=>P,LoopBuilder:()=>H,durationIndex:()=>L,loopCompile:()=>B,loopLibrary:()=>V,memberList:()=>U,openLoopBuilderSheet:()=>W,setLoopCompiler:()=>z,storePlan:()=>fe}),N=[`effects`,`timing`,`order`,`review`],P=[10,15,20,30,45,60,90,120,180,240,300,600,900,1200,1800,2700,3600,7200,10800,21600,43200,86400],F=60,I=32;function de(e){let t=e.trim();for(;new TextEncoder().encode(t).length>I;)t=[...t].slice(0,-1).join(``);return t}function L(e){let t=0;for(let[n,r]of P.entries())Math.abs(r-e)<Math.abs(P[t]-e)&&(t=n);return t}function fe(e,t,n){let r=new Set(t.effects.map(e=>e.effectId)),i=[],a=[];for(let t of e)r.has(t.effectId)||i.includes(t.effectId)||a.includes(t.effectId)||(n.has(t.effectId)?i.push(t.effectId):a.push(t.effectId));let o=t.capacity>0?t.capacity:16,s=Math.max(0,o-t.effects.length);return{ids:i,free:s,fits:i.length<=s,missing:a}}var R=null;function z(e){R=e}async function B(e){return R?R(e):{ok:!1}}async function V(){let{effectStore:e}=await v(async()=>{let{effectStore:e}=await import(`./app-startup-Beg7k0C0.js`).then(e=>e.mn);return{effectStore:e}},__vite__mapDeps([0,1,2,3]),import.meta.url);return(await e.list({sort:`name`})).map(e=>({id:e.id,name:e.name,source:e.source}))}function H(e){oe(),se(),ue();let n=e.client,i=document.createElement(`div`);i.className=`lp-builder`;let f=e.loop!==null,p=e.loop?{...e.loop,entries:e.loop.entries.map(e=>({...e,uniforms:e.uniforms.map(e=>({...e}))}))}:ie(u(e.usedIds.map(e=>({id:e})))),v=p.entries[0]?.durationS??300,w=`effects`,T=null,E=new Map,D=!1,A=``,j=!1,M=null,I=!1,R=!1,z=ce(n),H=e=>T?.effects.find(t=>t.effectId===e)?.name||E.get(e)?.name||e,W=e=>T?.effects.some(t=>t.effectId===e)??!1,G=()=>fe(p.entries,T??{effects:[],capacity:16},E);function K(e,t){let n=document.createElement(`h1`);n.className=`screen-headline`,n.textContent=e;let r=[n];if(t){let e=document.createElement(`p`);e.className=`screen-sub`,e.textContent=t,r.push(e)}return r}function q(){let e=document.createElement(`div`);return e.className=`pw-steps`,e.textContent=`${f?`Editing a loop`:`New loop`} · step ${N.indexOf(w)+1} of ${N.length}`,e}function J(e,t=!1){let n=document.createElement(`div`);return n.className=`sc-status`,n.dataset.warn=String(t),n.textContent=e,n}function Y(e,t,n=`Back`){let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(x({label:n,variant:`quiet`,disabled:D,onClick:t})),e&&r.append(e),r}function X(e){w=e,A=``,$(),i.scrollIntoView?.({block:`start`})}function pe(e=`Next`,t=!1){return x({label:e,variant:`primary`,disabled:D||t,onClick:()=>X(N[N.indexOf(w)+1]??`review`)})}function Z(){let t=N.indexOf(w);t<=0?e.onDone(null):X(N[t-1])}function me(){let e=document.createElement(`div`);e.className=`lp-store`;let n=document.createElement(`div`);n.className=`pw-summary-title`,n.textContent=z.kind===`mesh`?`Effects stored on the lamps`:`Effects stored on this lamp`;let r=document.createElement(`div`);r.className=`lp-store-bar`;let i=T?.capacity||16,a=T?.effects.length??0,o=G(),s=document.createElement(`span`);s.className=`lp-store-used`,s.style.width=`${Math.min(100,a/i*100)}%`;let c=document.createElement(`span`);c.className=`lp-store-add`,c.dataset.over=String(!o.fits),c.style.left=`${Math.min(100,a/i*100)}%`,c.style.width=`${Math.min(100-a/i*100,o.ids.length/i*100)}%`,r.append(s,c),r.setAttribute(`role`,`img`),r.setAttribute(`aria-label`,t(a,i));let l=document.createElement(`div`);l.className=`pw-summary-val`,l.textContent=T===null?`Reading the lamp's effect store…`:t(a,i);let u=document.createElement(`div`);if(u.className=`pw-tile-hint`,u.textContent=`A lamp holds ${i} stored effects, shared by its loops, schedule and kiosk. A loop plays only stored effects: ones you add from your library are stored when you save, and each takes a place.`,e.append(n,r,l,u),o.ids.length>0){let t=document.createElement(`div`);t.className=`pw-tile-hint lp-store-plan`,t.dataset.over=String(!o.fits),t.textContent=o.fits?`Saving stores ${o.ids.length} more (${o.free-o.ids.length} left after).`:`This loop needs ${o.ids.length} more places, and only ${o.free} ${o.free===1?`is`:`are`} free. Take some library effects out of the loop, or delete stored effects in Device settings → Stored effects.`,e.append(t)}return e}function he(e,t){let n=document.createElement(`button`);n.type=`button`,n.className=`pw-tile lp-entry`;let r=document.createElement(`span`);r.className=`lp-entry-num`,r.textContent=String(t+1);let i=document.createElement(`div`);i.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=H(e.effectId);let s=document.createElement(`span`);s.className=`pw-tile-hint`;let c=W(e.effectId)?`Stored on the lamp`:E.has(e.effectId)?`From your library · stored when you save`:`Not on the lamp: it will be skipped`,l=[];return e.durationS!==v&&l.push(`plays ${d(e.durationS)}`),e.crossfadeMs>0&&l.push(`${o(e.crossfadeMs)} fade in`),e.keypoint&&l.push(`look “${e.keypoint}”`),e.brightness>0&&l.push(`${Math.round(e.brightness*100)}%`),s.textContent=[c,...l].join(` · `),i.append(a,s),n.dataset.state=W(e.effectId)?`stored`:E.has(e.effectId)?`library`:`missing`,n.append(r,i),n.addEventListener(`click`,()=>Ce(t)),n}function ge(){let e=[q(),...K(`Which effects?`,`Up to 16, played in this order. Tap one to change its time, fade or look.`),me()],t=document.createElement(`div`);if(t.className=`pw-list lp-entries`,p.entries.forEach((e,n)=>t.append(he(e,n))),p.entries.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No effects yet. Add the first one.`,t.append(e)}e.push(t);let n=p.entries.length>=16,r=document.createElement(`div`);r.className=`pw-actions`,r.append(x({label:`Add from the lamp`,icon:`plus`,variant:`quiet`,disabled:D||n||!T,onClick:()=>Te()}),x({label:`Add from your library`,icon:`plus`,variant:`quiet`,disabled:D||n,onClick:()=>Ee()})),e.push(r),n&&e.push(J(`A loop holds up to 16 effects.`));let i=G();return i.missing.length>0&&e.push(J(`${i.missing.length===1?`One effect isn't`:`${i.missing.length} effects aren't`} on the lamp or in your library; the lamp skips ${i.missing.length===1?`it`:`them`}.`,!0)),e.push(Y(pe(`Next`,p.entries.length===0||!i.fits),Z,f?`Cancel`:`Back`)),e}function _e(){let e=[q(),...K(`How long does each effect play?`,`Each effect's time includes its fade in.`)],t=document.createElement(`div`);t.className=`pw-summary`;let n=l(Math.min(...p.entries.map(e=>e.durationS),v)),r=C({label:`Each effect plays for`,min:0,max:P.length-1,step:1,value:L(v),format:e=>d(P[e]??300),onInput:e=>{let t=P[e]??300;for(let e of p.entries)e.durationS===v&&(e.durationS=t);v=t},onChange:()=>$()}),i=Math.round(te(p,{crossfadeMs:0})/1e3),a=C({label:`Crossfade`,min:1,max:F,step:1,value:Math.max(1,Math.min(F,i)),format:e=>o(e*1e3),onInput:e=>{p.crossfadeMs=Math.round(e)*1e3,s.input.value=String(Math.round(e))},onChange:()=>$()}),s=y({label:`Or type the crossfade in seconds (1 to 600)`,type:`number`,value:String(i),onInput:e=>{let t=Math.round(Number(e));Number.isFinite(t)&&t>=1&&t<=600&&(p.crossfadeMs=t*1e3)}});s.input.inputMode=`numeric`,s.input.addEventListener(`change`,()=>$()),t.append(r.el,a.el,s.el),e.push(t);let c=b({...p,name:p.name||`x`});return c&&/crossfade/.test(c)&&e.push(J(`${c} (at most ${o(n)} here).`,!0)),e.push(Y(pe(`Next`,!!c),Z)),e}function ve(){let e=[q(),...K(`In order, or shuffled?`)],t=(e,t,n,r)=>{let i=document.createElement(`button`);i.type=`button`,i.className=`pw-tile`,i.setAttribute(`aria-pressed`,String(n));let a=document.createElement(`div`);a.className=`pw-tile-text`;let o=document.createElement(`span`);o.className=`pw-tile-name`,o.textContent=e;let s=document.createElement(`span`);return s.className=`pw-tile-hint`,s.textContent=t,a.append(o,s),i.append(a),i.addEventListener(`click`,()=>{r(),$()}),i},n=document.createElement(`div`);return n.className=`pw-list`,n.append(t(`In this order`,`First to last, then round again.`,!p.shuffle,()=>p.shuffle=!1),t(`Shuffle`,`A new order every time round, never starting with the effect that just played. Every lamp shuffles the same way.`,p.shuffle,()=>p.shuffle=!0)),e.push(n,Y(pe(),Z)),e}function ye(){let e=document.createElement(`div`);e.className=`lp-timeline`,e.setAttribute(`role`,`img`),e.setAttribute(`aria-label`,`Timeline: ${p.entries.map(e=>`${H(e.effectId)} ${d(e.durationS)}`).join(`, `)}`);for(let t of ae(p)){let n=document.createElement(`div`);if(n.className=`lp-seg`,n.dataset.i=String(t.index%4),n.style.left=`${t.start*100}%`,n.style.width=`${t.width*100}%`,t.fade>0){let e=document.createElement(`span`);e.className=`lp-seg-fade`,e.style.width=`${t.fade/t.width*100}%`,n.append(e)}let r=document.createElement(`span`);r.className=`lp-seg-label`,r.textContent=t.width>.12?H(t.effectId):String(t.index+1),n.append(r),e.append(n)}let t=document.createElement(`div`);t.className=`lp-scale`;let n=document.createElement(`span`);n.textContent=`0`;let r=document.createElement(`span`);r.textContent=`${d(c(p))}, then round again`,t.append(n,r);let i=document.createElement(`div`);return i.className=`lp-timeline-wrap`,i.append(e,t),i}function be(){let e=[q(),...K(f?`Check and save the loop`:`Name and save the loop`)],t=y({label:`Name`,value:p.name,placeholder:`e.g. Evening`,onInput:e=>{p.name=m(e),r.disabled=D||!p.name}});t.input.maxLength=24,e.push(t.el,J(ne(p)),ye()),z.kind===`mesh`&&e.push(J(`Saved on ${le(z)}: every fixture plays it in step.`));let n=G();n.ids.length>0&&e.push(J(`Saving first stores ${n.ids.length} effect${n.ids.length===1?``:`s`} from your library on the lamp${z.kind===`mesh`?`s`:``}.`)),A&&e.push(J(A,j));let r=x({label:D?`Saving…`:`Save loop`,variant:`primary`,disabled:D||!p.name||!n.fits,onClick:()=>void Ae(!1)}),i=document.createElement(`div`);if(i.className=`pw-actions`,i.append(x({label:`Save and play now on the lamp`,icon:`play`,variant:`quiet`,disabled:D||!p.name||!n.fits,onClick:()=>void Ae(!0)})),I&&i.append(x({label:`Stop`,variant:`quiet`,disabled:D,onClick:()=>void je()})),e.push(i,Y(r,Z)),f){let t=document.createElement(`div`);t.className=`sc-danger`,t.append(x({label:`Delete this loop`,icon:`trash`,variant:`danger`,disabled:D,onClick:()=>void Me()})),e.push(t)}return e}function xe(){return[...K(`Saving the loop…`),J(A||`Working…`)]}function Se(){let t=M,n=[...K(t.allOk?`Loop saved`:`Saved, with problems`,t.line())];n.push(U(t.rows(),e.memberName));let r=document.createElement(`div`);return r.className=`pw-footer`,r.append(x({label:`Done`,variant:`primary`,onClick:()=>e.onDone(p)})),n.push(r),n}function Ce(e){let t=p.entries[e];if(!t)return;let r=S(H(t.effectId),{onClose:()=>$()});r.body.classList.add(`lp-entry-sheet`);let i=null,a=()=>{let e=p.entries.indexOf(t);r.body.replaceChildren();let n=t.durationS!==v,c=C({label:`Plays for`,min:0,max:P.length-1,step:1,value:L(t.durationS),format:e=>`${d(P[e]??v)}${(P[e]??v)===v?` (like the others)`:``}`,onInput:e=>t.durationS=P[e]??v}),l=Math.round(t.crossfadeMs/1e3),u=C({label:`Fades in over`,min:0,max:F,step:1,value:Math.min(F,l),format:e=>e===0?`The loop's (${o(te(p,{crossfadeMs:0}))})`:o(e*1e3),onInput:e=>t.crossfadeMs=Math.round(e)*1e3}),ee=C({label:`Brightness`,min:0,max:100,step:1,value:Math.round(t.brightness*100),format:e=>e===0?`Leave it as it is`:`${e}%`,onInput:e=>t.brightness=e/100}),f=document.createElement(`div`);f.className=`pw-summary`,f.append(c.el,u.el,ee.el),r.body.append(f),n&&r.body.append(J(`Plays longer or shorter than the others (${d(v)}).`));let m=document.createElement(`div`);m.className=`pw-section-title`,m.textContent=`Saved look`;let h=document.createElement(`div`);h.className=`pw-list`;let g=(e,n)=>{let r=document.createElement(`button`);r.type=`button`,r.className=`pw-tile`,r.setAttribute(`aria-pressed`,String(t.keypoint===n));let i=document.createElement(`span`);return i.className=`pw-tile-name`,i.textContent=e,r.append(i),r.addEventListener(`click`,()=>{t.keypoint=n,a()}),r};if(h.append(g(`Its own defaults`,``)),i===null){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=W(t.effectId)?`Reading its saved looks…`:`Saved looks show once it is stored on the lamp.`,h.append(e)}else{for(let e of i)h.append(g(e,e));if(i.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=`No saved looks for this effect on the lamp.`,h.append(e)}}r.body.append(m,h);let _=document.createElement(`div`);_.className=`pw-actions`,_.append(x({label:`Play earlier`,variant:`quiet`,disabled:e<=0,onClick:()=>s(e,-1)}),x({label:`Play later`,variant:`quiet`,disabled:e>=p.entries.length-1,onClick:()=>s(e,1)}));let ne=x({label:`Take out of the loop`,variant:`danger`,block:!0,onClick:()=>{p.entries.splice(p.entries.indexOf(t),1),r.close()}}),re=x({label:`Done`,variant:`primary`,block:!0,onClick:()=>r.close()}),y=document.createElement(`div`);y.className=`lp-sheet-stack`,y.append(_,re,ne),r.body.append(y)},s=(e,t)=>{let n=e+t;if(n<0||n>=p.entries.length)return;let[r]=p.entries.splice(e,1);p.entries.splice(n,0,r),a()};a(),W(t.effectId)&&n.listKeypoints&&n.listKeypoints(0,t.effectId).then(e=>{i=(e.keypoints??[]).map(e=>e.name??``).filter(Boolean)}).catch(()=>i=[]).then(a)}function we(e,t,n){let r=S(e,{onClose:()=>$()}),i=document.createElement(`div`);i.className=`pw-list`;for(let e of t){let t=document.createElement(`button`);t.type=`button`,t.className=`pw-tile`;let n=document.createElement(`div`);n.className=`pw-tile-text`;let a=document.createElement(`span`);a.className=`pw-tile-name`,a.textContent=e.name;let o=document.createElement(`span`);o.className=`pw-tile-hint`,o.textContent=e.hint,n.append(a,o),t.append(n),t.addEventListener(`click`,()=>{p.entries.push(ee(e.id,v)),r.close()}),i.append(t)}if(t.length===0){let e=document.createElement(`p`);e.className=`pw-empty`,e.textContent=n,i.append(e)}r.body.append(i)}function Te(){we(`Add from the lamp`,(T?.effects??[]).map(e=>({id:e.effectId,name:e.name||E.get(e.effectId)?.name||e.effectId,hint:p.entries.some(t=>t.effectId===e.effectId)?`Already in the loop (it can play twice)`:`Stored on the lamp`})),`Nothing is stored on this lamp yet. Add from your library instead.`)}function Ee(){let e=G();we(`Add from your library`,[...E.values()].filter(e=>!W(e.id)).map(t=>({id:t.id,name:t.name,hint:e.ids.includes(t.id)?`Already in the loop · stored when you save`:e.ids.length>=e.free?`Stored when you save · the lamp is full: delete a stored effect first`:`Stored on the lamp when you save`})),`Your library has no effects that aren't on the lamp already.`)}let Q=()=>z.kind===`mesh`&&typeof n.meshSend==`function`;async function De(t){let r=G().ids,i=e.compile??B;for(let[e,a]of r.entries()){let o=E.get(a);A=`Storing ${o.name} on the lamp${Q()?`s`:``} (${e+1} of ${r.length})…`,$();let s=await i(o.source);if(!s.ok||!s.bytecode)throw Error(`${o.name} doesn't compile; fix it in the effect editor first`);let c=de(o.name);if(Q()&&n.meshStoreEffect){let{mesh:e}=await n.meshStoreEffect(a,c,s.bytecode);t?.add(e,n.meshState?.node??0)}else await n.storeEffect(a,c,s.bytecode)}r.length>0&&(T=g(await n.listStoredEffects()))}async function Oe(e){if(A=`Writing the loop…`,$(),Q()){let t=b(p);if(t)throw Error(t);for(let t of h(p,1))await k(n,{type:`set_loop`,...t},e)}else await re(n,p,8)}async function ke(e){A=`Starting it…`,$();let t=r(`play`,{loopId:p.id,...Q()?{anchorUnixMs:Date.now()+1e3}:{}});if(Q())await k(n,{type:`loop_control`,...t},e);else{let e=_((await n.loopControl(t)).result);if(e)throw Error(e)}I=!0}async function Ae(t){if(D)return;p.name=m(p.name);let n=b(p);if(n){A=n,j=!0,$();return}D=!0,j=!1,w=`saving`;let r=Q()?new O:null;try{await De(r),await Oe(r),t&&await ke(r),D=!1,r?(M=r,X(`result`)):e.onDone(p)}catch(e){D=!1,A=`Couldn't save: ${e instanceof Error?a(e):String(e)}`,j=!0,w=`review`,$()}}async function je(){D=!0,$();try{let e=r(`stop`);Q()?await k(n,{type:`loop_control`,...e},new O):await n.loopControl(e),I=!1,A=`Stopped. The lamp stays on the effect it was showing.`,j=!1}catch(e){A=`Couldn't stop it: ${e instanceof Error?e.message:String(e)}`,j=!0}finally{D=!1,$()}}async function Me(){if(await s({title:`Delete this loop?`,message:`“${p.name||`This loop`}” is removed from the lamp${Q()?`s`:``}. Schedule times that play it stop doing anything. The effects stay stored.`,confirmLabel:`Delete`,danger:!0})){D=!0,$();try{if(Q())await k(n,{type:`delete_loop`,id:p.id},new O);else{let e=await n.deleteLoop({id:p.id}),t=_(e.result);if(t&&e.result!==`not_found`)throw Error(t)}D=!1,e.onDone(null)}catch(e){D=!1,A=`Couldn't delete it: ${e instanceof Error?e.message:String(e)}`,j=!0,$()}}}function $(){if(R)return;let e;switch(w){case`timing`:e=_e();break;case`order`:e=ve();break;case`review`:e=be();break;case`saving`:e=xe();break;case`result`:e=Se();break;default:e=ge()}i.replaceChildren(...e)}return $(),(async()=>{let[t,r,i]=await Promise.all([n.listStoredEffects().then(g).catch(()=>g({effects:[],capacity:16})),(e.library??V)().catch(()=>[]),n.getLoops(0).catch(()=>null)]);T=t;for(let e of r)E.set(e.id,e);I=f&&i?.now.loopId===p.id,$()})(),{el:i,destroy:()=>{R=!0}}}function U(e,t=e=>`Fixture ${e.toString(16)}`){let n=document.createElement(`div`);n.className=`pw-list lp-members`;for(let r of e){let e=document.createElement(`div`);e.className=`lp-member`,e.dataset.ok=String(r.ok);let i=document.createElement(`span`);i.className=`pw-tile-name`,i.textContent=t(r.node);let a=document.createElement(`span`);a.className=`pw-tile-hint`,a.textContent=r.text,e.append(i,a),n.append(e)}return n}function W(e){let t=!1,n=S(e.loop?`Edit loop`:`New loop`,{onClose:()=>{r.destroy(),t||(t=!0,e.onDone(null))}});n.body.classList.add(`lp-sheet`);let r=H({...e,onDone:r=>{t||(t=!0,e.onDone(r),n.close())}});n.body.append(r.el)}export{U as a,O as c,ce as d,se as f,V as i,k as l,M as n,W as o,B as r,ue as s,H as t,le as u};