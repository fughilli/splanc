import{$c as e,$s as t,Bt as n,Gt as r,Ht as i,It as a,Jc as o,Kt as ee,Oi as s,Qc as te,Sn as c,Wt as l,Yc as ne,Yt as re,Zc as ie,bn as u,cc as d,cl as f,dr as p,dt as ae,gn as oe,ha as se,ic as ce,n as le,pc as ue,q as de,r as fe,rc as pe,y as me}from"./app-startup-C615kIVP.js";import{a as he,c as ge,d as _e,f as ve,i as ye,l as be,r as xe,s as Se,t as Ce}from"./generate-DiMAoFSR.js";import{a as we,i as Te,r as Ee,t as De}from"./demo-Bb1FVTvc.js";import{a as Oe}from"./costModel-DbZb_VXY.js";import{s as ke}from"./costTableStore-CibNZBCL.js";import{C as Ae,S as je,_ as Me,b as Ne,f as Pe,g as Fe,h as Ie,i as Le,l as Re,n as ze,p as Be,r as Ve,t as He,v as Ue,x as We}from"./voice-UXCx4ozh.js";import{a as Ge,i as Ke,n as qe,o as Je,r as Ye,t as Xe}from"./devicePerf-Di546KbF.js";import{d as Ze,t as m}from"./midiStore-DhwkJZO0.js";import{t as Qe}from"./remoteChat-DRw8wGxX.js";import{a as $e,o as et}from"./deviceMapCard-DN8gJXXF.js";import{n as tt,r as nt}from"./agentFeedbackSheet-C74-0DG3.js";var rt=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,it=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,at=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,ot=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],st={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:at};function ct(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var lt=6e4;function ut(e){return e.startsWith(`Compiled OK`)}var dt=!1;function ft(){if(dt||typeof document>`u`)return;dt=!0;let e=document.createElement(`style`);e.textContent=h,document.head.appendChild(e)}var h=`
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
  padding: calc(env(safe-area-inset-top, 0px) + var(--sp-4)) calc(env(safe-area-inset-right, 0px) + var(--sp-4))
           calc(env(safe-area-inset-bottom, 0px) + var(--sp-6)) calc(env(safe-area-inset-left, 0px) + var(--sp-4));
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
  color: var(--on-accent, #fff);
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
  --mic: var(--accent);
  color: var(--on-accent, #fff);
  display: grid;
  place-items: center;
  background: radial-gradient(circle at 50% 35%, var(--mic) 25%, color-mix(in srgb, var(--mic), #000 40%));
  box-shadow: 0 10px 40px color-mix(in srgb, var(--mic) 45%, transparent);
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
  --mic: var(--accent-turned);
  color: var(--on-accent-turned, #fff);
  animation: acid-pulse 1.4s var(--ease) infinite;
}
@keyframes acid-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--mic) 55%, transparent); }
  70% { box-shadow: 0 0 0 26px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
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
  color: #fff;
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
  --mic: #ff8c1a;
  color: #fff;
  background: radial-gradient(circle at 50% 35%, #ff8c1a, #a33d00);
  box-shadow: 0 10px 48px rgba(255,140,26,0.5);
}
.acid--play .acid-mic svg { width: 60px; height: 60px; }
.acid--play .acid-mic--listening {
  --mic: #b04dff;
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
`;function g(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function pt(e){return g(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var mt=null;function ht(){try{return mt?.()??null}catch{return null}}var _=`acid-mode`,gt=`Acid Mode`;function _t(e){return e instanceof Error?e.message:String(e)}function vt(at,dt={}){ft();let h=dt.play===!0,g=document.createElement(`div`);g.className=h?`screen screen--acid acid--play`:`screen screen--acid`,g.setAttribute(`data-keyboard-surface`,``),g.dataset.state=`idle`;let mt=we(De,{timeoutMs:lt,...h?{maxTokens:st.maxTokens}:{}}),vt=()=>f()?void 0:mt,yt=new ae,v=null,y=null,b=null,x=null,S=null,bt=0,C=null,xt=[],w=null,St=null,T=[],E=``,Ct=``,wt=0,Tt=0,Et=0,Dt=0,D=!1,Ot=!1,O=document.createElement(`canvas`);O.className=`acid-canvas`;let kt=document.createElement(`div`);kt.className=`acid-scrim`;let k=new Map,At=new Map,jt=new Me(e=>{k.set(e.slot,e.value),x?.setUniform(e.slot,e.value);let t=p.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});jt.setEffect(_);let A=document.createElement(`div`);A.className=`acid-overlay`;let j=document.createElement(`div`);j.className=`acid-top`;let Mt=t();Mt.el.classList.add(`acid-pill`);let M=document.createElement(`button`);M.type=`button`,M.className=`acid-exit`,M.textContent=h?`← Back to the show`:`I'm good ✕`,M.addEventListener(`click`,()=>at.back()),j.append(Mt.el);let N=null;h&&(N=ht(),N&&(N.el.classList.add(`acid-kiosk`),j.append(N.el))),j.append(M);let Nt=()=>{let e=p.status;Mt.set(e.state,e.text)},Pt=p.subscribe(()=>{Nt(),D||cn(),$||Sn()});Nt();let Ft=document.createElement(`h1`);Ft.className=`acid-title`,Ft.textContent=h?`🎤 Acid Mode`:`Acid Mode`;let It=document.createElement(`p`);It.className=`acid-sub`,It.textContent=h?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Lt=document.createElement(`div`);if(Lt.className=`acid-examples`,h)for(let e of ot){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Q(e)),Lt.appendChild(t)}let P=document.createElement(`div`);P.className=`acid-busy`,P.hidden=!0;let Rt=document.createElement(`p`);Rt.textContent=h?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let F=document.createElement(`button`);F.type=`button`,F.className=`acid-busy-btn`,F.textContent=h?`Back to the effects`:`AI settings`,F.addEventListener(`click`,()=>{h?at.back():location.hash=`#/settings/ai`}),P.append(Rt,F);let I=document.createElement(`details`);I.className=`acid-free-note`;let zt=document.createElement(`summary`);zt.textContent=`Free AI · shared & limited`;let Bt=document.createElement(`p`);Bt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,I.append(zt,Bt);let L=document.createElement(`div`);L.className=`acid-feed`;function Vt(){L.scrollTop=L.scrollHeight}function R(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,L.appendChild(n),Vt(),n}let z=null,Ht=!1;function Ut(e){e===`Thinking…`&&Ht||(e!==`Thinking…`&&(Ht=!0),z===null&&(z=document.createElement(`div`),z.className=`acid-msg acid-msg--think acid-live`),z.textContent=e,L.appendChild(z),Vt())}function Wt(){Ht=!1,z!==null&&(z.remove(),z=null)}let B=document.createElement(`div`);B.className=`acid-colors`,B.hidden=!0;function Gt(e){k.clear(),At.clear();let t=e.filter(e=>e.ui.kind===`color`);B.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=de({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{k.set(e.slot,t),x?.setUniform(e.slot,t);let n=p.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});At.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),B.hidden=t.length===0}let V=document.createElement(`button`);V.type=`button`,V.className=`acid-mic`,V.setAttribute(`aria-label`,`Hold to talk`),V.appendChild(d(`mic`));let H=document.createElement(`div`);H.className=`acid-mic-hint`,H.textContent=`Tap to talk`;let U=!1,W=null,G=null,K;function q(e,t){g.dataset.state=e,K!==void 0&&clearTimeout(K),V.classList.toggle(`acid-mic--listening`,e===`listening`),V.classList.toggle(`acid-mic--thinking`,e===`thinking`),V.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),H.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(K=setTimeout(()=>q(`idle`),8e3))}ze()&&(W=He({onPartial:e=>{H.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){G=null,Q(t);return}G===null?q(`idle`,`Didn't hear anything — tap and talk`):q(`idle`,G)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(G=`Mic is blocked — type it below instead`,J.style.display=``):G=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,q(`idle`,G??void 0)}}),V.addEventListener(`click`,()=>{U||(W.listening?W.stop():(G=null,q(`listening`),W.start()))}));let J=document.createElement(`form`);J.className=`acid-fallback`;let Y=document.createElement(`input`);Y.type=`text`,Y.placeholder=`…or type what you want here`,J.appendChild(Y),J.addEventListener(`submit`,e=>{e.preventDefault();let t=Y.value.trim();t&&!U&&(Y.value=``,Q(t))}),ze()?J.style.display=`none`:(V.style.display=`none`,H.textContent=h?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),A.append(j,Ft,It),h&&A.append(Lt),A.append(L,B,P,V,H,J,I),g.append(O,kt,A);let X=[],Kt=fe(),qt=0,Jt=new o,Z=[],Yt=null,Xt=null,Zt={surface:`web-acid`,history:Jt,conversation:()=>Z,client:()=>p.client};function Qt(e,t){let n=nt(()=>{tt(Zt,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let $t=null,en=null;function tn(){en?.remove(),en=null}function nn(){tn();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{U||(tn(),Q(`Continue`,{resume:!0}))}),L.appendChild(e),Vt(),en=e}async function Q(t,n={}){if(U)return;let r=vt();I.hidden=r===void 0,P.hidden=!0,tn(),R(`you`,t);let i=h?Ct:E,a=ye({source:i||`(no effect yet)`,compileSummary:h?i?`OK (playing now)`:`nothing playing yet`:C?`OK — ${T.length} uniforms, ${C.length} bytes`:`nothing compiled yet`});h&&ct(X,7);let o=X.length,ee=n.resume===!0&&!h&&he(X),s=h?$?`\n\nPreview: the fixture's real layout (${v?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Se(X,ee?Ce:`${a}${s}\n\nUser (spoken): ${t}`),U=!0,V.disabled=!0,q(`thinking`),qt+=1;let c,l,re=Ct,u=new ne({turn:qt,ask:t,sourceBefore:E});Z.push({role:`user`,text:t});let d=null;Ut(`Thinking`);let f;if(!h)try{let{table:e,stored:t}=await ke.resolveTable();f=Je(e,t!==null)}catch{f=void 0}try{let t=await ge(X,{onThinking:()=>Ut(`Thinking…`),onStatus:e=>Ut(e),onToolUse:e=>{Wt(),R(`think`,me(e))},onSetScript:e=>rn(e),onPrompt:e=>{Yt=e.provider,u.onPrompt(e)},onTrace:e=>u.onTrace(e),onCapturePreview:async()=>fn(r!==void 0),...h?{}:{onListMidi:async()=>pn(),onSetMidiMapping:async e=>mn(e),onEstimatePerformance:async()=>hn()},...r===void 0&&!h?{onSetLiveUniforms:async e=>an(e)}:{},...r===void 0&&Xe(Ye(p.client))?{onMeasureOnDevice:async e=>gn(e)}:{},...r===void 0?{onFileBug:te({surface:`web-acid`,source:()=>E,client:()=>p.client,ai:ie,confirm:t=>pe({...e(t),trippy:!0})})}:{}},f,h?it:rt,r,{...h?{...st,finishAfterScript:ut}:{},...await Pe(bn)});Wt(),l=t.outcome;let n=t.text;h&&Ct===re?(R(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),q(`idle`),t.outcome===`exhausted`&&(X.length=Math.min(X.length,o))):t.outcome===`exhausted`?(h?(X.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),R(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(d=R(`agent`,xe(t)),nn()),q(`idle`,`Stopped before finishing`)):(d=R(`agent`,n||`Done.`),q(`done`))}catch(e){Wt(),c=_t(e),l=`error`,h&&(X.length=Math.min(X.length,o)),Te(e)?(P.hidden=!1,q(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(d=R(`agent`,h?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${c}`),q(`idle`),!h&&he(X)&&nn())}finally{U=!1,V.disabled=!1;let e=d?.textContent??``;for(Z.push({role:`assistant`,text:e});Z.length>40;)Z.shift();let t=u.finish({reply:e,outcome:l??`complete`,error:c,sourceAfter:E});Jt.push(t),d&&!h&&r===void 0&&Qt(d,t.turn);let n=Xt;if(Xt=null,n&&!h){let e=Le({diagnostic:n,...r===void 0?{onSend:()=>void tt(Zt,t.turn,{initialReasons:[`stuck`],initialNote:Ve(n)})}:{}});e&&L.appendChild(e)}Vt(),le.record({id:Kt,screen:`acidMode`,effectId:_,effectName:`Acid Mode`,turns:qt,errored:c!==void 0,lastError:c,outcome:l,messages:X})}}async function rn(e){E=e;let t=await yt.compile(e);if(h||(Xt??=ue(`web-acid`,{source:e,ok:t.ok,diagnostics:t.diagnostics,origin:`agent`,...t.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Yt,conversation:()=>Z})),!t.ok&&t.compilerUnavailable!==void 0)return Ot=!0,ee(t.compilerUnavailable);if(Ot=!1,!t.ok){let e=t.diagnostics[0];return C=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(h){let e=await ln(t.bytecode,t.uniforms);if(e!==null)return R(`think`,`🔁 Not quite right — trying again`),e}C=t.bytecode,xt=t.warnings??[],T=t.uniforms,Ct=e,await dn(t.bytecode,t.uniforms),jt.setManifest(t.uniforms),m.autoBind(_,t.uniforms.filter(Ue).map(e=>e.name)),h||un(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=p.client;if(r?.isConnected){let e=await on(r,t.bytecode,t.uniforms);n=e===null?`SENT: uploaded and now playing on your device`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else R(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${l(t.warnings)}`}function an(e){let t=T.map(e=>({slot:e.slot,value:k.get(e.slot)??e.default})),n=ve(T,t,e),r=p.client,i=w!==null&&St===s.activeId(),a=_e({demo:!1,connected:r?.isConnected??!1,runningEffectId:i?_:null,effectId:_,pushedCurrent:C!==null&&w===C});for(let e of n.changes)k.set(e.slot,e.to),At.get(e.slot)?.set(e.to),x?.setUniform(e.slot,e.to),r?.isConnected&&(a===`sent`||a===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return be(n,{preview:x!==null,device:a,midiBound:m.bindings(_)})}async function on(e,t,n){try{await Ge(()=>e.submitEffect(_,t,!0)),w=t,St=s.activeId();let r=n.map(e=>({slot:e.slot,value:k.get(e.slot)??e.default}));return r.length>0&&e.setUniforms(r),R(`think`,`📤 Sent it to your lights`),null}catch(e){return R(`think`,e instanceof se?`⚠️ ${e.message}`:`⚠️ Couldn't reach your device`),_t(e)}}let sn=p.client?.isConnected??!1;function cn(){let e=p.client,t=e?.isConnected??!1,n=Re({autoPush:!0,connected:t,wasConnected:sn,compiled:C,pushed:{fxb:w,device:St},device:s.activeId()});sn=t,n&&e&&C&&on(e,C,T)}async function ln(e,t){let r=[];if(v!==null&&b!==null){let i=null;try{i=await n.create(e);for(let e of t)i.setUniform(e.slot,e.default);S!==null&&i.setTopology(S);let a=v.leds.length;for(let e=0;e<=60;e++)i.tick(e/30,1/30,e,a),(e===1||e===20||e===40||e===60)&&r.push(i.shadeAll(b).slice())}catch{}finally{i?.dispose()}}let i=NaN;try{let{table:t,stored:n}=await ke.resolveTable();i=n?.origin===`calibrated`?We(e,[je(t,Math.max(v?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{i=0}return pt({frames:r,budgetFraction:i,maxBudgetFraction:2})}async function un(e){try{if(await oe.get(_))await oe.save(_,e);else{let t=new Date().toISOString();await oe.createWithId({id:_,name:gt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function dn(e,t){if(x?.dispose(),x=await n.create(e),D){x.dispose(),x=null;return}for(let e of t)x.setUniform(e.slot,e.default);Gt(t),S!==null&&x.setTopology(S),wt=performance.now(),Tt=0}function fn(e=!1){if(x!==null&&y!==null&&v!==null&&b!==null){let e=(performance.now()-wt)/1e3;x.tick(e,1/60,Tt++,v.leds.length),y.setLedColors(x.shadeAll(b))}return e?Ee(O):O.toDataURL(`image/png`)}function pn(){return Ze.enable().catch(()=>void 0),Ie({uniforms:T,semantics:m.semantics(),bindings:m.bindings(_),midiEnabled:Ze.enabled})}function mn(e){let{applied:t,skipped:n}=Fe(e,T);return m.replaceBindings(_,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function hn(){if(C===null)return`Nothing compiles yet — author an effect first.`;let e=await Ae(v?v.leds.length:256);return Ne(We(C,e),{bytecode:C,source:E,warnings:xt})}async function gn(e){let t=C;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await ke.resolveTable(),{values:i,unknown:a}=Ke(e.uniforms,T),o=await qe(Ye(p.client),{effectId:_,bytecode:t,alreadyRunning:w===t,seconds:e.seconds,uniforms:i,table:n,calibrated:r!==null,predict:e=>{let r=Oe({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return o.deployed&&(w=t,St=s.activeId()),a.length>0?`${o.text}\n(Ignored unknown uniforms: ${a.join(`, `)}.)`:o.text}function _n(e,t){y?.setMesh(null),v=e,b=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;b[t*3]=n[0],b[t*3+1]=n[1],b[t*3+2]=n[2]}y===null?(y=new c(O,e),y.showStats=!1,y.setLedColors(new Uint8Array(e.leds.length*3)),y.start()):(y.update(e),y.setLedColors(new Uint8Array(e.leds.length*3))),vn(e,t)}async function vn(e,t){let n=++bt,r=t;r===void 0&&(r=await a(e).catch(()=>void 0)),!(n!==bt||D||v!==e)&&(S=i(e,r),x?.setTopology(S))}function yn(e){Dt=requestAnimationFrame(yn);let t=Et===0?16:Math.min(100,e-Et);if(Et=e,x===null||y===null||v===null||b===null)return;let n=(e-wt)/1e3;x.tick(n,t/1e3,Tt++,v.leds.length),y.setLedColors(x.shadeAll(b))}let $=!1,bn=null,xn=null;async function Sn(){let e=p.client;if(!(!e?.isConnected||e===xn)){xn=e;try{let t=null,n=null;if(h)t=await et.ensureLocal(e);else{let r=await et.probe(e);r.kind===`saved`?t=r.local.id:r.kind===`unsaved`&&r.bundle?.map&&(n={map:r.bundle.map,name:$e(r.info)},r.bundle.topology&&(n.topology=r.bundle.topology))}if(n){if(D||p.client!==e)return;_n(n.map,n.topology),y?.setMesh(null),$=!0,bn={map:n.map,topology:n.topology??null,source:{kind:`device`,name:n.name}};return}let r=t?await u.get(t):void 0;if(D||p.client!==e||!r)return;_n(r.map,r.topology),y?.setMesh(r.mesh??null),$=!0,bn={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`device`,name:r.name}}}catch{}}}async function Cn(){let e=e=>{let t=e===`grid`?re(`grid`,{count:240,seed:31,jitterFrac:.04}):re(`tree`,{count:160,seed:3,jitterFrac:.06});_n(t),bn={map:t,source:{kind:`sample`}}};if(h){e(`grid`),Sn();return}try{let t=p.selectedMapId??(await u.list({sort:`updated`}))[0]?.id??null,n=t?await u.get(t):void 0;if(D)return;n&&!$?(_n(n.map,n.topology),y?.setMesh(n.mesh??null),bn={map:n.map,topology:n.topology??null,groups:n.groups??null,source:{kind:`library`,name:n.name,deviceConnected:Be()}}):!n&&!$&&e(`tree`)}catch{!D&&!$&&e(`tree`)}Sn()}let wn=null,Tn=yt.onStatus(e=>{if(D)return;let t=e.phase===`downloading`?null:r(e);t&&(wn?.isConnected?wn.textContent=t:wn=R(`think`,t)),e.phase===`ready`&&(wn=null),e.phase===`ready`&&e.recovered&&Ot&&E&&(Ot=!1,rn(E))});return{el:g,onMount:()=>{yt.warm(),Cn(),Dt=requestAnimationFrame(yn),jt.attach(),$t=Qe(e=>Q(e)),I.hidden=f(),!h&&!f()&&R(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{D=!0,$t?.(),N?.dispose?.(),K!==void 0&&clearTimeout(K),cancelAnimationFrame(Dt),Pt(),Tn(),jt.detach(),W?.stop(),x?.dispose(),y?.stop(),yt.dispose(),ce(`Left Acid Mode`)}}}export{vt as AcidModeScreen};