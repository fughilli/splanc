import{Fs as e,Ft as t,Gn as n,Gs as r,Gt as i,Is as a,Jt as o,Ms as s,Ps as ee,Ut as te,Vt as ne,Wt as re,cs as ie,ei as c,fn as l,fs as ae,gn as u,js as d,n as oe,q as se,r as ce,rs as le,ss as ue,vn as de,wt as fe,y as pe,zt as me}from"./app-startup-DdDnOMzH.js";import{a as he,c as ge,i as _e,r as ve,s as ye,t as be}from"./generate-CaTGtNH8.js";import{a as xe,i as Se,r as Ce,t as we}from"./demo-wl737VLU.js";import{a as Te}from"./costModel-DbZb_VXY.js";import{s as Ee}from"./costTableStore-CibNZBCL.js";import{_ as De,d as Oe,f as ke,g as Ae,m as je,n as Me,p as Ne,s as Pe,t as Fe,v as Ie,y as Le}from"./voice-_l3TZizz.js";import{a as Re,i as ze,n as Be,o as Ve,r as He,t as Ue}from"./devicePerf-Di546KbF.js";import{d as We,t as f}from"./midiStore-ButdanNb.js";import{t as Ge}from"./remoteChat-BYYBHI9q.js";import{o as Ke}from"./deviceMapCard-D0AHinUK.js";import{n as qe,r as Je}from"./agentFeedbackSheet-C5oRMh2C.js";var Ye=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,Xe=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,Ze=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,Qe=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],$e={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:Ze};function et(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var tt=6e4;function nt(e){return e.startsWith(`Compiled OK`)}var rt=!1;function it(){if(rt||typeof document>`u`)return;rt=!0;let e=document.createElement(`style`);e.textContent=p,document.head.appendChild(e)}var p=`
.screen--acid {
  position: fixed;
  inset: 0;
  padding: 0;
  overflow: hidden;
  background: #05050a;
  animation: none;
}

/* Live LED preview fills the screen — the "acid" backdrop + the agent's eyes. */
.acid-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
/* A wash so overlaid text stays readable over a busy visualization. */
.acid-scrim {
  position: absolute;
  inset: 0;
  background: radial-gradient(120% 90% at 50% 15%, rgba(5,5,10,0.15), rgba(5,5,10,0.72) 78%);
  pointer-events: none;
}

.acid-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: calc(env(safe-area-inset-top, 0px) + var(--sp-4)) var(--sp-4)
           calc(env(safe-area-inset-bottom, 0px) + var(--sp-6));
  pointer-events: none;
}
.acid-overlay > * { pointer-events: auto; }
.screen--acid[data-ime-owner] .acid-overlay {
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-bottom: var(--sp-3);
}
.screen--acid[data-ime-owner] .acid-fallback {
  position: sticky;
  bottom: var(--sp-3);
  flex: none;
}

/* Top row: connectivity pill (left) + a quiet exit (right). */
.acid-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.acid-pill {
  transform: scale(1.15);
  transform-origin: left center;
}
.acid-exit {
  background: rgba(0,0,0,0.35);
  border: 1px solid var(--border);
  color: var(--text-dim);
  border-radius: 999px;
  padding: 6px 12px;
  font: inherit;
  font-size: var(--f-caption);
  cursor: pointer;
}
.acid-exit:hover { color: var(--text); }

.acid-title {
  margin: var(--sp-6) 0 var(--sp-1);
  font-size: var(--f-display);
  font-weight: 700;
  letter-spacing: -0.01em;
  text-align: center;
  background: linear-gradient(90deg, #ff5ecd, #7c6bff, #37e0ff);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.acid-sub {
  margin: 0;
  color: var(--text-dim);
  text-align: center;
  font-size: var(--f-caption);
}

/* The stream-of-consciousness feed — the readable window into the agent. */
.acid-feed {
  flex: 1;
  width: 100%;
  max-width: 560px;
  margin: var(--sp-4) 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  -webkit-overflow-scrolling: touch;
}
.acid-msg {
  border-radius: var(--r-card);
  padding: 10px 14px;
  line-height: 1.45;
  font-size: var(--f-body);
  max-width: 90%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.acid-msg--you {
  align-self: flex-end;
  background: var(--accent);
  color: #fff;
}
.acid-msg--agent {
  align-self: flex-start;
  background: rgba(20,20,30,0.72);
  border: 1px solid var(--border);
  color: var(--text);
}
/* Transient activity lines (thinking / tool narration) read as quiet asides. */
.acid-msg--think {
  align-self: flex-start;
  background: transparent;
  color: var(--text-dim);
  font-size: var(--f-caption);
  padding: 2px 14px;
}
.acid-msg--think.acid-live::after {
  content: "";
  animation: acid-dots 1.4s steps(4, end) infinite;
}
@keyframes acid-dots {
  0% { content: ""; }
  25% { content: "."; }
  50% { content: ".."; }
  75% { content: "..."; }
}

/* The giant push-to-talk mic. */
.acid-mic {
  position: relative;
  width: 108px;
  height: 108px;
  border-radius: 50%;
  border: none;
  cursor: pointer;
  color: #fff;
  display: grid;
  place-items: center;
  background: radial-gradient(circle at 50% 35%, #7c6bff, #4a2ea8);
  box-shadow: 0 10px 40px rgba(124,107,255,0.45);
  transition: transform var(--motion-micro) var(--ease);
  flex: none;
  /* iOS: a press-and-hold on the button otherwise selects the icon glyph / pops
   * the callout menu instead of registering as a button hold. */
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
  touch-action: manipulation;
}
.acid-mic:active { transform: scale(0.96); }
.acid-mic svg { width: 44px; height: 44px; }
.acid-mic:disabled { opacity: 0.55; cursor: default; }
.acid-mic--listening {
  background: radial-gradient(circle at 50% 35%, #ff5ecd, #b3277f);
  box-shadow: 0 0 0 0 rgba(255,94,205,0.55);
  animation: acid-pulse 1.4s var(--ease) infinite;
}
@keyframes acid-pulse {
  0% { box-shadow: 0 0 0 0 rgba(255,94,205,0.55); }
  70% { box-shadow: 0 0 0 26px rgba(255,94,205,0); }
  100% { box-shadow: 0 0 0 0 rgba(255,94,205,0); }
}
.acid-mic-hint {
  margin-top: var(--sp-2);
  color: var(--text-dim);
  font-size: var(--f-caption);
  text-align: center;
  min-height: 1.2em;
}

/* Live colour pickers: a round swatch per colour uniform (D-541). */
.acid-colors {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--sp-3);
  width: 100%;
  max-width: 560px;
  margin-bottom: var(--sp-4);
}
.acid-colors[hidden] { display: none; }
.acid-color {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--sp-1);
  max-width: 6rem;
  font-size: var(--f-caption);
  color: var(--text-dim);
  text-align: center;
  cursor: pointer;
}
.acid-color .k-cswatch {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  border: 2px solid rgba(255,255,255,0.35);
}

/* Text fallback when speech recognition is unavailable. */
.acid-fallback {
  width: 100%;
  max-width: 560px;
  display: flex;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
}
/* Thinking: the mic breathes slowly while the AI works. */
.acid-mic--thinking {
  background: radial-gradient(circle at 50% 35%, #37e0ff, #1d6f9e);
  animation: acid-breathe 1.6s var(--ease) infinite;
}
@keyframes acid-breathe {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(0.92); }
}
.screen--acid[data-state="done"] .acid-mic-hint { color: #7dffb0; }
.screen--acid[data-state="busy"] .acid-mic-hint { color: #ffb347; }

/* Kiosk idle countdown slot (play mode; component from the play screen). */
.acid-kiosk {
  flex: 1;
  text-align: center;
  color: var(--text-dim);
  font-size: var(--f-caption);
}

/* "AI is busy" fallback card. */
.acid-busy {
  width: 100%;
  max-width: 560px;
  margin-bottom: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-radius: var(--r-card);
  background: rgba(40,20,0,0.82);
  border: 1px solid #ff8c1a;
  color: #ffd9a8;
  text-align: center;
}
.acid-busy[hidden] { display: none; }
.acid-busy p { margin: 0 0 var(--sp-2); font-size: var(--f-body); }
.acid-busy-btn {
  border: none;
  border-radius: 999px;
  padding: 10px 20px;
  font: inherit;
  font-weight: 700;
  color: #1a0d00;
  background: #ff8c1a;
  cursor: pointer;
}

/* "Continue" after a turn that ran out of tool steps (#451). */
.acid-continue {
  align-self: flex-start;
  margin: 4px 0;
}

/* Free-AI disclosure: tiny, at the bottom. */
.acid-free-note {
  margin-top: var(--sp-2);
  max-width: 560px;
  color: var(--text-dim);
  font-size: var(--f-caption);
  text-align: center;
}
.acid-free-note[hidden] { display: none; }
.acid-free-note summary { cursor: pointer; }
.acid-free-note p { margin: var(--sp-1) 0 0; }

/* ---- Play mode (#/acid?play=1): a Halloween stoop, phone in one hand. ---- */
.acid--play .acid-title {
  margin-top: var(--sp-4);
  background: linear-gradient(90deg, #ff8c1a, #b04dff, #6dff6d);
  -webkit-background-clip: text;
  background-clip: text;
}
.acid--play .acid-sub { font-size: var(--f-body); color: var(--text); }
.acid-examples {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
  max-width: 560px;
}
.acid-example {
  border: 1px solid rgba(255,140,26,0.6);
  background: rgba(30,12,0,0.7);
  color: #ffd9a8;
  border-radius: 999px;
  padding: 8px 14px;
  font: inherit;
  font-size: var(--f-caption);
  cursor: pointer;
}
.acid--play .acid-feed { max-height: 32vh; }
.acid--play .acid-mic {
  width: 148px;
  height: 148px;
  background: radial-gradient(circle at 50% 35%, #ff8c1a, #a33d00);
  box-shadow: 0 10px 48px rgba(255,140,26,0.5);
}
.acid--play .acid-mic svg { width: 60px; height: 60px; }
.acid--play .acid-mic--listening {
  background: radial-gradient(circle at 50% 35%, #b04dff, #5a1a99);
}
.acid--play .acid-mic--thinking {
  background: radial-gradient(circle at 50% 35%, #6dff6d, #1f7a1f);
}
.acid--play .acid-mic-hint { font-size: var(--f-body); color: var(--text); }

.acid-fallback input {
  flex: 1;
  background: rgba(20,20,30,0.72);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  color: var(--text);
  padding: 10px 14px;
  font: inherit;
}
`;function m(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function at(e){return m(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var ot=null;function st(){try{return ot?.()??null}catch{return null}}var h=`acid-mode`,ct=`Acid Mode`;function lt(e){return e instanceof Error?e.message:String(e)}function ut(Ze,rt={}){it();let p=rt.play===!0,m=document.createElement(`div`);m.className=p?`screen screen--acid acid--play`:`screen screen--acid`,m.setAttribute(`data-keyboard-surface`,``),m.dataset.state=`idle`;let ot=xe(we,{timeoutMs:tt,...p?{maxTokens:$e.maxTokens}:{}}),ut=()=>r()?void 0:ot,g=new fe,_=null,v=null,y=null,b=null,x=null,dt=0,S=null,ft=[],C=null,pt=null,w=[],T=``,mt=``,ht=0,gt=0,_t=0,vt=0,E=!1,yt=!1,D=document.createElement(`canvas`);D.className=`acid-canvas`;let bt=document.createElement(`div`);bt.className=`acid-scrim`;let xt=new Ne(e=>{b?.setUniform(e.slot,e.value);let t=n.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});xt.setEffect(h);let O=document.createElement(`div`);O.className=`acid-overlay`;let k=document.createElement(`div`);k.className=`acid-top`;let St=le();St.el.classList.add(`acid-pill`);let A=document.createElement(`button`);A.type=`button`,A.className=`acid-exit`,A.textContent=p?`← Back to the show`:`I'm good ✕`,A.addEventListener(`click`,()=>Ze.back()),k.append(St.el);let j=null;p&&(j=st(),j&&(j.el.classList.add(`acid-kiosk`),k.append(j.el))),k.append(A);let Ct=()=>{let e=n.status;St.set(e.state,e.text)},wt=n.subscribe(()=>{Ct(),E||Jt(),p&&!on&&cn()});Ct();let Tt=document.createElement(`h1`);Tt.className=`acid-title`,Tt.textContent=p?`🎤 Acid Mode`:`Acid Mode`;let Et=document.createElement(`p`);Et.className=`acid-sub`,Et.textContent=p?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Dt=document.createElement(`div`);if(Dt.className=`acid-examples`,p)for(let e of Qe){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Z(e)),Dt.appendChild(t)}let M=document.createElement(`div`);M.className=`acid-busy`,M.hidden=!0;let Ot=document.createElement(`p`);Ot.textContent=p?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let N=document.createElement(`button`);N.type=`button`,N.className=`acid-busy-btn`,N.textContent=p?`Back to the effects`:`AI settings`,N.addEventListener(`click`,()=>{p?Ze.back():location.hash=`#/settings/ai`}),M.append(Ot,N);let P=document.createElement(`details`);P.className=`acid-free-note`;let kt=document.createElement(`summary`);kt.textContent=`Free AI · shared & limited`;let At=document.createElement(`p`);At.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,P.append(kt,At);let F=document.createElement(`div`);F.className=`acid-feed`;function I(){F.scrollTop=F.scrollHeight}function L(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,F.appendChild(n),I(),n}let R=null,jt=!1;function Mt(e){e===`Thinking…`&&jt||(e!==`Thinking…`&&(jt=!0),R===null&&(R=document.createElement(`div`),R.className=`acid-msg acid-msg--think acid-live`),R.textContent=e,F.appendChild(R),I())}function Nt(){jt=!1,R!==null&&(R.remove(),R=null)}let z=document.createElement(`div`);z.className=`acid-colors`,z.hidden=!0;let Pt=new Map;function Ft(e){Pt.clear();let t=e.filter(e=>e.ui.kind===`color`);z.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let r=se({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{Pt.set(e.slot,t),b?.setUniform(e.slot,t);let r=n.client;r?.isConnected&&r.live.setUniform(e.slot,t)}}),i=document.createElement(`span`);return i.textContent=e.name.replace(/_/g,` `),t.append(r.el,i),t})),z.hidden=t.length===0}let B=document.createElement(`button`);B.type=`button`,B.className=`acid-mic`,B.setAttribute(`aria-label`,`Hold to talk`),B.appendChild(ae(`mic`));let V=document.createElement(`div`);V.className=`acid-mic-hint`,V.textContent=`Tap to talk`;let H=!1,U=null,W=null,G;function K(e,t){m.dataset.state=e,G!==void 0&&clearTimeout(G),B.classList.toggle(`acid-mic--listening`,e===`listening`),B.classList.toggle(`acid-mic--thinking`,e===`thinking`),B.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),V.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(G=setTimeout(()=>K(`idle`),8e3))}Me()&&(U=Fe({onPartial:e=>{V.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){W=null,Z(t);return}W===null?K(`idle`,`Didn't hear anything — tap and talk`):K(`idle`,W)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(W=`Mic is blocked — type it below instead`,q.style.display=``):W=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,K(`idle`,W??void 0)}}),B.addEventListener(`click`,()=>{H||(U.listening?U.stop():(W=null,K(`listening`),U.start()))}));let q=document.createElement(`form`);q.className=`acid-fallback`;let J=document.createElement(`input`);J.type=`text`,J.placeholder=`…or type what you want here`,q.appendChild(J),q.addEventListener(`submit`,e=>{e.preventDefault();let t=J.value.trim();t&&!H&&(J.value=``,Z(t))}),Me()?q.style.display=`none`:(B.style.display=`none`,V.textContent=p?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),O.append(k,Tt,Et),p&&O.append(Dt),O.append(F,z,M,B,V,q,P),m.append(D,bt,O);let Y=[],It=ce(),Lt=0,Rt=new d,X=[],zt={surface:`web-acid`,history:Rt,conversation:()=>X,client:()=>n.client};function Bt(e,t){let n=Je(()=>{qe(zt,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let Vt=null,Ht=null;function Ut(){Ht?.remove(),Ht=null}function Wt(){Ut();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{H||(Ut(),Z(`Continue`,{resume:!0}))}),F.appendChild(e),I(),Ht=e}async function Z(t,r={}){if(H)return;let i=ut();P.hidden=i===void 0,M.hidden=!0,Ut(),L(`you`,t);let o=p?mt:T,te=_e({source:o||`(no effect yet)`,compileSummary:p?o?`OK (playing now)`:`nothing playing yet`:S?`OK — ${w.length} uniforms, ${S.length} bytes`:`nothing compiled yet`});p&&et(Y,7);let ne=Y.length,re=r.resume===!0&&!p&&he(Y),ie=p?on?`\n\nPreview: the fixture's real layout (${_?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;ye(Y,re?be:`${te}${ie}\n\nUser (spoken): ${t}`),H=!0,B.disabled=!0,K(`thinking`),Lt+=1;let c,l,ae=mt,u=new s({turn:Lt,ask:t,sourceBefore:T});X.push({role:`user`,text:t});let d=null;Mt(`Thinking`);let se;if(!p)try{let{table:e,stored:t}=await Ee.resolveTable();se=Ve(e,t!==null)}catch{se=void 0}try{let t=await ge(Y,{onThinking:()=>Mt(`Thinking…`),onStatus:e=>Mt(e),onToolUse:e=>{Nt(),L(`think`,pe(e))},onSetScript:e=>Gt(e),onPrompt:e=>u.onPrompt(e),onTrace:e=>u.onTrace(e),onCapturePreview:async()=>Qt(i!==void 0),...p?{}:{onListMidi:async()=>$t(),onSetMidiMapping:async e=>en(e),onEstimatePerformance:async()=>tn()},...i===void 0&&Ue(He(n.client))?{onMeasureOnDevice:async e=>nn(e)}:{},...i===void 0?{onFileBug:e({surface:`web-acid`,source:()=>T,client:()=>n.client,ai:ee,confirm:e=>ue({...a(e),trippy:!0})})}:{}},se,p?Xe:Ye,i,p?{...$e,finishAfterScript:nt}:{});Nt(),l=t.outcome;let r=t.text;p&&mt===ae?(L(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),K(`idle`),t.outcome===`exhausted`&&(Y.length=Math.min(Y.length,ne))):t.outcome===`exhausted`?(p?(Y.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),L(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(d=L(`agent`,ve(t)),Wt()),K(`idle`,`Stopped before finishing`)):(d=L(`agent`,r||`Done.`),K(`done`))}catch(e){Nt(),c=lt(e),l=`error`,p&&(Y.length=Math.min(Y.length,ne)),Se(e)?(M.hidden=!1,K(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(d=L(`agent`,p?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${c}`),K(`idle`),!p&&he(Y)&&Wt())}finally{H=!1,B.disabled=!1;let e=d?.textContent??``;for(X.push({role:`assistant`,text:e});X.length>40;)X.shift();let t=u.finish({reply:e,outcome:l??`complete`,error:c,sourceAfter:T});Rt.push(t),d&&!p&&i===void 0&&Bt(d,t.turn),I(),oe.record({id:It,screen:`acidMode`,effectId:h,effectName:`Acid Mode`,turns:Lt,errored:c!==void 0,lastError:c,outcome:l,messages:Y})}}async function Gt(e){T=e;let t=await g.compile(e);if(!t.ok&&t.compilerUnavailable!==void 0)return yt=!0,i(t.compilerUnavailable);if(yt=!1,!t.ok){let e=t.diagnostics[0];return S=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(p){let e=await Yt(t.bytecode,t.uniforms);if(e!==null)return L(`think`,`🔁 Not quite right — trying again`),e}S=t.bytecode,ft=t.warnings??[],w=t.uniforms,mt=e,await Zt(t.bytecode,t.uniforms),xt.setManifest(t.uniforms),f.autoBind(h,t.uniforms.filter(je).map(e=>e.name)),p||Xt(e);let r=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,a=n.client;if(a?.isConnected){let e=await Kt(a,t.bytecode,t.uniforms);r=e===null?`SENT: uploaded and now playing on your device`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else L(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${r}.${te(t.warnings)}`}async function Kt(e,t,n){try{await Re(()=>e.submitEffect(h,t,!0)),C=t,pt=c.activeId();let r=n.map(e=>({slot:e.slot,value:Pt.get(e.slot)??e.default}));return r.length>0&&e.setUniforms(r),L(`think`,`📤 Sent it to your lights`),null}catch(e){return L(`think`,`⚠️ Couldn't reach your device`),lt(e)}}let qt=n.client?.isConnected??!1;function Jt(){let e=n.client,t=e?.isConnected??!1,r=Pe({autoPush:!0,connected:t,wasConnected:qt,compiled:S,pushed:{fxb:C,device:pt},device:c.activeId()});qt=t,r&&e&&S&&Kt(e,S,w)}async function Yt(e,t){let n=[];if(_!==null&&y!==null){let r=null;try{r=await me.create(e);for(let e of t)r.setUniform(e.slot,e.default);x!==null&&r.setTopology(x);let i=_.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(y).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await Ee.resolveTable();r=n?.origin===`calibrated`?De(e,[Ie(t,Math.max(_?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return at({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function Xt(e){try{if(await l.get(h))await l.save(h,e);else{let t=new Date().toISOString();await l.createWithId({id:h,name:ct,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function Zt(e,t){if(b?.dispose(),b=await me.create(e),E){b.dispose(),b=null;return}for(let e of t)b.setUniform(e.slot,e.default);Ft(t),x!==null&&b.setTopology(x),ht=performance.now(),gt=0}function Qt(e=!1){if(b!==null&&v!==null&&_!==null&&y!==null){let e=(performance.now()-ht)/1e3;b.tick(e,1/60,gt++,_.leds.length),v.setLedColors(b.shadeAll(y))}return e?Ce(D):D.toDataURL(`image/png`)}function $t(){return We.enable().catch(()=>void 0),Oe({uniforms:w,semantics:f.semantics(),bindings:f.bindings(h),midiEnabled:We.enabled})}function en(e){let{applied:t,skipped:n}=ke(e,w);return f.replaceBindings(h,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function tn(){if(S===null)return`Nothing compiles yet — author an effect first.`;let e=await Le(_?_.leds.length:256);return Ae(De(S,e),{bytecode:S,source:T,warnings:ft})}async function nn(e){let t=S;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:r,stored:i}=await Ee.resolveTable(),{values:a,unknown:o}=ze(e.uniforms,w),s=await Be(He(n.client),{effectId:h,bytecode:t,alreadyRunning:C===t,seconds:e.seconds,uniforms:a,table:r,calibrated:i!==null,predict:e=>{let n=Te({bytecode:t,ledCount:e,table:r});return{totalMs:n.totalMs,lowMs:n.errorBand.lowMs,highMs:n.errorBand.highMs}}});return s.deployed&&(C=t,pt=c.activeId()),o.length>0?`${s.text}\n(Ignored unknown uniforms: ${o.join(`, `)}.)`:s.text}function Q(e,t){v?.setMesh(null),_=e,y=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;y[t*3]=n[0],y[t*3+1]=n[1],y[t*3+2]=n[2]}v===null?(v=new de(D,e),v.showStats=!1,v.setLedColors(new Uint8Array(e.leds.length*3)),v.start()):(v.update(e),v.setLedColors(new Uint8Array(e.leds.length*3))),rn(e,t)}async function rn(e,n){let r=++dt,i=n;i===void 0&&(i=await t(e).catch(()=>void 0)),!(r!==dt||E||_!==e)&&(x=ne(e,i),b?.setTopology(x))}function an(e){vt=requestAnimationFrame(an);let t=_t===0?16:Math.min(100,e-_t);if(_t=e,b===null||v===null||_===null||y===null)return;let n=(e-ht)/1e3;b.tick(n,t/1e3,gt++,_.leds.length),v.setLedColors(b.shadeAll(y))}let on=!1,sn=null;async function cn(){let e=n.client;if(!(!e||e===sn)){sn=e;try{let t=await Ke.ensureLocal(e),r=await u.get(t);if(E||n.client!==e||!r)return;Q(r.map,r.topology),v?.setMesh(r.mesh??null),on=!0}catch{}}}async function ln(){if(p){Q(o(`grid`,{count:240,seed:31,jitterFrac:.04})),cn();return}try{let e=n.selectedMapId??(await u.list({sort:`updated`}))[0]?.id??null,t=e?await u.get(e):void 0;if(E)return;t?(Q(t.map,t.topology),v?.setMesh(t.mesh??null)):Q(o(`tree`,{count:160,seed:3,jitterFrac:.06}))}catch{E||Q(o(`tree`,{count:160,seed:3,jitterFrac:.06}))}}let $=null,un=g.onStatus(e=>{if(E)return;let t=e.phase===`downloading`?null:re(e);t&&($?.isConnected?$.textContent=t:$=L(`think`,t)),e.phase===`ready`&&($=null),e.phase===`ready`&&e.recovered&&yt&&T&&(yt=!1,Gt(T))});return{el:m,onMount:()=>{g.warm(),ln(),vt=requestAnimationFrame(an),xt.attach(),Vt=Ge(e=>Z(e)),P.hidden=r(),!p&&!r()&&L(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{E=!0,Vt?.(),j?.dispose?.(),G!==void 0&&clearTimeout(G),cancelAnimationFrame(vt),wt(),un(),xt.detach(),U?.stop(),b?.dispose(),v?.stop(),g.dispose(),ie(`Left Acid Mode`)}}}export{ut as AcidModeScreen};