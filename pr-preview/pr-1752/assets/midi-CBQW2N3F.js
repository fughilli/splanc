import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Fs as t,Is as n,hs as r}from"./app-startup-CiRXoB4u.js";import{d as i,f as a,l as o,t as s,u as c}from"./midiStore-BuSBJOA3.js";import{t as l}from"./twisterSetup-CbWyxQqQ.js";var u=e({MidiScreen:()=>d,installMidiStyles:()=>h});function d(e){h();let u=document.createElement(`div`);u.className=`screen screen--midi`;let d=document.createElement(`h1`);d.className=`screen-headline`,d.textContent=`MIDI controllers`;let m=document.createElement(`p`);m.className=`screen-sub`,m.textContent=`Connect a controller and name its knobs/pads. Named controls (e.g. “speed”) can drive any effect uniform — map them per effect in the editor.`,u.append(d,m);let g=document.createElement(`div`);g.className=`midi-controls`,u.appendChild(g);let _=i.lastControl,v=new Map,y=[];function b(){let e=f(`Connection`);if(!a()){let t=document.createElement(`p`);return t.className=`midi-warn`,t.textContent=`Web MIDI isn’t available in this browser. Try Chrome/Edge on desktop or Android, or the Splanc app on iPhone and iPad.`,e.appendChild(t),e}if(!i.enabled){let t=document.createElement(`p`);t.className=`midi-hint`,t.textContent=`MIDI access is off. Enable it to connect controllers.`;let n=r({label:`Enable MIDI`,icon:`link`,onClick:async()=>{await i.enable()||p(e,`MIDI access denied or unavailable.`),D()}});return e.append(t,n),e}let t=i.devices(),n=document.createElement(`div`);if(n.className=`midi-devices`,t.length===0){let e=document.createElement(`p`);e.className=`midi-hint`,e.textContent=`MIDI enabled — no input devices detected. Plug one in.`,n.appendChild(e)}else for(let e of t)n.appendChild(x(e));return e.appendChild(n),e}function x(e){let t=document.createElement(`div`);t.className=`midi-device`;let n=document.createElement(`span`);n.className=`midi-dot`;let r=document.createElement(`span`);return r.className=`midi-device-name`,r.textContent=e.name,t.append(n,r),t}function S(){let e=f(`Name a control`);if(!i.enabled){let t=document.createElement(`p`);return t.className=`midi-hint`,t.textContent=`Enable MIDI above to start naming controls.`,e.appendChild(t),e}let n=document.createElement(`p`);n.className=`midi-hint`,n.textContent=`Move a knob, fader, or pad — it appears below — then give it a name.`;let a=document.createElement(`div`);a.className=`midi-captured`;let o=document.createElement(`span`);o.className=`midi-captured-label`;let l=document.createElement(`input`);l.className=`midi-name-input`,l.placeholder=`e.g. speed`,l.autocapitalize=`off`,l.spellcheck=!1;let u=r({label:`Assign`,icon:`plus`,onClick:()=>p()});function d(){if(_){let e=_.bits===14?` · 14-bit`:``;o.textContent=`${_.control.device} · ${c(_.control)}${e}`,l.disabled=!1,u.disabled=!1}else o.textContent=`— waiting for a control —`,l.disabled=!0,u.disabled=!0}function p(){if(!_)return;let e=l.value.trim();if(!e){l.focus();return}s.assignSemantic(_.control,e),l.value=``,D()}return l.addEventListener(`keydown`,e=>{e.key===`Enter`&&!t(e)&&(e.preventDefault(),p())}),d(),E.push(d),a.append(o,l,u),e.append(n,a),e}function C(){let e=f(`Named controls`),t=s.semantics();if(t.length===0){let t=document.createElement(`p`);return t.className=`midi-hint`,t.textContent=`No named controls yet.`,e.appendChild(t),e}for(let n of t)e.appendChild(w(n));return e}function w(e){let t=document.createElement(`div`);t.className=`midi-sem`;let r=document.createElement(`span`);r.className=`midi-sem-name`,r.textContent=e.name;let i=document.createElement(`span`);i.className=`midi-sem-src`,i.textContent=`${e.control.device} · ${c(e.control)}`;let a=document.createElement(`div`);a.className=`midi-meter`;let o=document.createElement(`div`);o.className=`midi-meter-fill`,o.style.width=`${Math.round((v.get(e.id)??0)*100)}%`,a.appendChild(o),T.set(e.id,o);let l=document.createElement(`button`);l.type=`button`,l.className=`midi-icon-btn`,l.title=`Remove`,l.setAttribute(`aria-label`,`Remove ${e.name}`),l.append(n(`trash`)),l.addEventListener(`click`,()=>{s.removeSemantic(e.id),D()});let u=document.createElement(`div`);return u.className=`midi-sem-info`,u.append(r,i),t.append(u,a,l),t}let T=new Map,E=[];function D(){T=new Map,E=[],g.replaceChildren(b(),O(),S(),C())}function O(){let e=f(`Endless encoders`),t=document.createElement(`p`);t.className=`midi-hint`,t.textContent=`Encoders in a relative mode scroll Show Mode's effects list without stopping. Map them in Show mode ▸ MIDI map (the mode is detected when you learn), or let Splanc set up a Midi Fighter Twister for you.`;let n=r({label:`Set up Midi Fighter Twister`,icon:`midi`,onClick:()=>l()});return e.append(t,n),e}let k=0;function A(){k===0&&(k=requestAnimationFrame(()=>{k=0;for(let[e,t]of T)t.style.width=`${Math.round((v.get(e)??0)*100)}%`}))}function j(e){let t=_===null||o(_.control)!==o(e.control)||_.bits!==e.bits;if(_=e,v.set(o(e.control),e.value),A(),t)for(let e of E)e()}return{el:u,onMount:()=>{D(),y.push(i.onControl(j)),y.push(i.onDevices(()=>D())),y.push(s.subscribe(()=>D()))},onUnmount:()=>{for(let e of y)e();y.length=0,k!==0&&cancelAnimationFrame(k)}}}function f(e){let t=document.createElement(`section`);t.className=`midi-group`;let n=document.createElement(`h2`);return n.className=`midi-legend`,n.textContent=e,t.appendChild(n),t}function p(e,t){let n=document.createElement(`p`);n.className=`midi-warn`,n.textContent=t,e.appendChild(n)}var m=!1;function h(){if(m||typeof document>`u`)return;m=!0;let e=document.createElement(`style`);e.textContent=g,document.head.appendChild(e)}var g=`
.screen--midi .midi-group { margin-bottom: var(--sp-4); }
.midi-legend {
  font-size: var(--f-caption);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-dim);
  margin: 0 0 var(--sp-2);
}
.midi-hint { color: var(--text-dim); font-size: var(--f-caption); margin: 0 0 var(--sp-2); }
.midi-warn { color: var(--danger, #e06666); font-size: var(--f-caption); margin: var(--sp-2) 0 0; }
.midi-devices { display: flex; flex-direction: column; gap: var(--sp-1); }
.midi-device { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-1) 0; }
.midi-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex: 0 0 auto; }
.midi-device-name { font-weight: 600; }

.midi-captured {
  display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap;
  padding: var(--sp-2); border: 1px solid var(--border); border-radius: var(--radius-2, 8px);
}
.midi-captured-label { font-family: var(--font-mono, monospace); color: var(--text-dim); flex: 1 1 auto; min-width: 0; }
.midi-name-input {
  flex: 0 1 12ch; background: var(--surface-2, #1a1a22); color: var(--text);
  border: 1px solid var(--border); border-radius: var(--radius-1, 6px); padding: var(--sp-1) var(--sp-2);
}

.midi-sem {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2) 0;
}
.midi-sem + .midi-sem { border-top: 1px solid var(--border); }
.midi-sem-info { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
.midi-sem-name { font-weight: 600; }
.midi-sem-src { color: var(--text-dim); font-size: var(--f-caption); font-family: var(--font-mono, monospace); }
.midi-meter {
  flex: 0 0 80px; height: 6px; border-radius: 3px; overflow: hidden;
  background: var(--surface-2, #1a1a22);
}
/* No CSS transition: meter writes are already coalesced to one per animation
   frame, so tracking the value exactly (like the sliders) reads smoother than a
   restart-on-every-event transition, which chases and stutters under MIDI. */
.midi-meter-fill { height: 100%; background: var(--accent); width: 0; }
.midi-icon-btn {
  flex: 0 0 auto; background: none; border: none; color: var(--text-dim);
  cursor: pointer; padding: var(--sp-1); border-radius: var(--radius-1, 6px);
}
.midi-icon-btn:hover { color: var(--text); background: var(--surface-2, #1a1a22); }
`;export{u as n,h as t};