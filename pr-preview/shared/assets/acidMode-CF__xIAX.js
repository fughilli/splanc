import{Bt as e,Cn as t,Cu as n,Dl as r,Dr as i,El as a,Fo as o,Gt as s,Ht as c,Il as ee,It as te,Kt as l,Pu as u,Sl as ne,Tu as re,Wo as d,Xt as f,_n as p,bu as ie,dt as ae,jl as oe,n as se,q as ce,qt as le,r as ue,wu as de,xn as fe,xu as pe,y as me}from"./app-startup-Bb9jtCWi.js";import{a as he,c as ge,d as _e,f as ve,i as ye,l as be,r as xe,s as Se,t as Ce}from"./generate-B6ZI5QO_.js";import{a as we,i as Te,r as Ee,t as De}from"./demo-BKhd2EGT.js";import{a as Oe}from"./costModel-DbZb_VXY.js";import{s as ke}from"./costTableStore-CibNZBCL.js";import{C as Ae,S as je,_ as Me,b as Ne,f as Pe,g as Fe,h as Ie,i as Le,l as Re,n as ze,p as Be,r as Ve,t as He,v as Ue,x as We}from"./voice-Cs0WjPTY.js";import{a as Ge,i as Ke,n as qe,o as Je,r as Ye,t as Xe}from"./devicePerf-Di546KbF.js";import{d as Ze,t as m}from"./midiStore-7rMk-P-S.js";import{t as Qe}from"./remoteChat-De5auAZv.js";import{a as $e,o as et}from"./deviceMapCard-5K2hCAPL.js";import{n as tt,r as nt}from"./agentFeedbackSheet-Cl0F8uxq.js";var rt=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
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
  /* Dark whatever the appearance is, so its text and lines keep the dark theme's colours
     (tokens.css): the light ones are unreadable on it. */
  color-scheme: dark;
  --bg: #0e0e12;
  --surface: #17171c;
  --surface-2: #1f1f26;
  --border: #2a2a33;
  --text: #e8e8ea;
  --text-dim: #9a9aa2;
  color: var(--text);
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
`;function g(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function pt(e){return g(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var mt=null;function ht(){try{return mt?.()??null}catch{return null}}var _=`acid-mode`,gt=`Acid Mode`;function _t(e){return e instanceof Error?e.message:String(e)}var vt=`unanswered`;function yt(at,dt={}){ft();let h=dt.play===!0,g=document.createElement(`div`);g.className=h?`screen screen--acid acid--play`:`screen screen--acid`,g.setAttribute(`data-keyboard-surface`,``),g.dataset.state=`idle`;let mt=we(De,{timeoutMs:lt,...h?{maxTokens:st.maxTokens}:{}}),yt=()=>u()?void 0:mt,bt=new ae,v=null,y=null,b=null,x=null,S=null,xt=0,C=null,St=[],w=null,Ct=null,T=[],E=``,wt=``,Tt=0,Et=0,Dt=0,Ot=0,D=!1,kt=!1,O=document.createElement(`canvas`);O.className=`acid-canvas`;let At=document.createElement(`div`);At.className=`acid-scrim`;let k=new Map,jt=new Map,Mt=new Me(e=>{k.set(e.slot,e.value),x?.setUniform(e.slot,e.value);let t=i.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});Mt.setEffect(_);let A=document.createElement(`div`);A.className=`acid-overlay`;let j=document.createElement(`div`);j.className=`acid-top`;let Nt=ne();Nt.el.classList.add(`acid-pill`);let M=document.createElement(`button`);M.type=`button`,M.className=`acid-exit`,M.textContent=h?`← Back to the show`:`I'm good ✕`,M.addEventListener(`click`,()=>at.back()),j.append(Nt.el);let N=null;h&&(N=ht(),N&&(N.el.classList.add(`acid-kiosk`),j.append(N.el))),j.append(M);let Pt=()=>{let e=i.status;Nt.set(e.state,e.text)},Ft=i.subscribe(()=>{Pt(),D||dn(),$||Tn()});Pt();let It=document.createElement(`h1`);It.className=`acid-title`,It.textContent=h?`🎤 Acid Mode`:`Acid Mode`;let Lt=document.createElement(`p`);Lt.className=`acid-sub`,Lt.textContent=h?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Rt=document.createElement(`div`);if(Rt.className=`acid-examples`,h)for(let e of ot){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Z(e)),Rt.appendChild(t)}let P=document.createElement(`div`);P.className=`acid-busy`,P.hidden=!0;let zt=document.createElement(`p`);zt.textContent=h?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let F=document.createElement(`button`);F.type=`button`,F.className=`acid-busy-btn`,F.textContent=h?`Back to the effects`:`AI settings`,F.addEventListener(`click`,()=>{h?at.back():location.hash=`#/settings/ai`}),P.append(zt,F);let Bt=document.createElement(`details`);Bt.className=`acid-free-note`;let Vt=document.createElement(`summary`);Vt.textContent=`Free AI · shared & limited`;let Ht=document.createElement(`p`);Ht.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,Bt.append(Vt,Ht);let I=document.createElement(`div`);I.className=`acid-feed`;function Ut(){I.scrollTop=I.scrollHeight}function L(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,I.appendChild(n),Ut(),n}let R=null,Wt=!1;function Gt(e){e===`Thinking…`&&Wt||(e!==`Thinking…`&&(Wt=!0),R===null&&(R=document.createElement(`div`),R.className=`acid-msg acid-msg--think acid-live`),R.textContent=e,I.appendChild(R),Ut())}function Kt(){Wt=!1,R!==null&&(R.remove(),R=null)}let z=document.createElement(`div`);z.className=`acid-colors`,z.hidden=!0;function qt(e){k.clear(),jt.clear();let t=e.filter(e=>e.ui.kind===`color`);z.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=ce({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{k.set(e.slot,t),x?.setUniform(e.slot,t);let n=i.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});jt.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),z.hidden=t.length===0}let B=document.createElement(`button`);B.type=`button`,B.className=`acid-mic`,B.setAttribute(`aria-label`,`Hold to talk`),B.appendChild(oe(`mic`));let V=document.createElement(`div`);V.className=`acid-mic-hint`,V.textContent=`Tap to talk`;let H=!1,U=null,W=null,G;function K(e,t){g.dataset.state=e,G!==void 0&&clearTimeout(G),B.classList.toggle(`acid-mic--listening`,e===`listening`),B.classList.toggle(`acid-mic--thinking`,e===`thinking`),B.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),V.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(G=setTimeout(()=>K(`idle`),8e3))}ze()&&(U=He({onPartial:e=>{V.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){W=null,Z(t);return}W===null?K(`idle`,`Didn't hear anything — tap and talk`):K(`idle`,W)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(W=`Mic is blocked — type it below instead`,q.style.display=``):W=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,K(`idle`,W??void 0)}}),B.addEventListener(`click`,()=>{H||(U.listening?U.stop():(W=null,K(`listening`),U.start()))}));let q=document.createElement(`form`);q.className=`acid-fallback`;let J=document.createElement(`input`);J.type=`text`,J.placeholder=`…or type what you want here`,q.appendChild(J),q.addEventListener(`submit`,e=>{e.preventDefault();let t=J.value.trim();t&&!H&&(J.value=``,Z(t))}),ze()?q.style.display=`none`:(B.style.display=`none`,V.textContent=h?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),A.append(j,It,Lt),h&&A.append(Rt),A.append(I,z,P,B,V,q,Bt),g.append(O,At,A);let Y=[],Jt=ue(),Yt=0,Xt=new ie,X=[],Zt=null,Qt=null,$t={surface:`web-acid`,history:Xt,conversation:()=>X,client:()=>i.client};function en(e,t){let n=nt(()=>{tt($t,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let tn=null,nn=null;function rn(){nn?.remove(),nn=null}function an(){rn();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{H||(rn(),Z(`Continue`,{resume:!0}))}),I.appendChild(e),Ut(),nn=e}async function Z(e,t={}){if(H)return;let r=yt();Bt.hidden=r===void 0,P.hidden=!0,rn(),Q=null,L(`you`,e);let o=h?wt:E,s=ye({source:o||`(no effect yet)`,compileSummary:h?o?`OK (playing now)`:`nothing playing yet`:C?`OK — ${T.length} uniforms, ${C.length} bytes`:`nothing compiled yet`});h&&ct(Y,7);let c=Y.length,ee=t.resume===!0&&!h&&he(Y),te=h?$?`\n\nPreview: the fixture's real layout (${v?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Se(Y,ee?Ce:`${s}${te}\n\nUser (spoken): ${e}`),H=!0,B.disabled=!0,K(`thinking`),Yt+=1;let l,u,ne=wt,d=new pe({turn:Yt,ask:e,sourceBefore:E});X.push({role:`user`,text:e});let f=null;Gt(`Thinking`);let p;if(!h)try{let{table:e,stored:t}=await ke.resolveTable();p=Je(e,t!==null)}catch{p=void 0}try{let e=await ge(Y,{onThinking:()=>Gt(`Thinking…`),onStatus:e=>Gt(e),onToolUse:e=>{Kt(),L(`think`,me(e))},onSetScript:e=>on(e),onPrompt:e=>{Zt=e.provider,d.onPrompt(e)},onTrace:e=>d.onTrace(e),onCapturePreview:async()=>hn(r!==void 0),...h?{}:{onListMidi:async()=>gn(),onSetMidiMapping:async e=>_n(e),onEstimatePerformance:async()=>vn()},...r===void 0&&!h?{onSetLiveUniforms:async e=>sn(e)}:{},...r===void 0&&Xe(Ye(i.client))?{onMeasureOnDevice:async e=>yn(e)}:{},...r===void 0?{onFileBug:de({surface:`web-acid`,source:()=>E,client:()=>i.client,ai:n,confirm:e=>a({...re(e),trippy:!0})})}:{}},p,h?it:rt,r,{...h?{...st,finishAfterScript:ut}:{},...await Pe(Cn)});Kt(),u=e.outcome;let t=e.text;h&&wt===ne?(L(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),K(`idle`),e.outcome===`exhausted`&&(Y.length=Math.min(Y.length,c))):e.outcome===`exhausted`?(h?(Y.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),L(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(f=L(`agent`,xe(e)),an()),K(`idle`,`Stopped before finishing`)):(f=L(`agent`,t||`Done.`),Q===null?K(`done`):K(`idle`,Q))}catch(e){Kt(),l=_t(e),u=`error`,h&&(Y.length=Math.min(Y.length,c)),Te(e)?(P.hidden=!1,K(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(f=L(`agent`,h?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${l}`),K(`idle`),!h&&he(Y)&&an())}finally{H=!1,B.disabled=!1;let e=f?.textContent??``;for(X.push({role:`assistant`,text:e});X.length>40;)X.shift();let t=d.finish({reply:e,outcome:u??`complete`,error:l,sourceAfter:E});Xt.push(t),f&&!h&&r===void 0&&en(f,t.turn);let n=Qt;if(Qt=null,n&&!h){let e=Le({diagnostic:n,...r===void 0?{onSend:()=>void tt($t,t.turn,{initialReasons:[`stuck`],initialNote:Ve(n)})}:{}});e&&I.appendChild(e)}Ut(),se.record({id:Jt,screen:`acidMode`,effectId:_,effectName:`Acid Mode`,turns:Yt,errored:l!==void 0,lastError:l,outcome:u,messages:Y})}}async function on(e){E=e;let t=await bt.compile(e);if(h||(Qt??=ee(`web-acid`,{source:e,ok:t.ok,diagnostics:t.diagnostics,origin:`agent`,...t.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Zt,conversation:()=>X})),!t.ok&&t.compilerUnavailable!==void 0)return kt=!0,le(t.compilerUnavailable);if(kt=!1,!t.ok){let e=t.diagnostics[0];return C=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(h){let e=await fn(t.bytecode,t.uniforms);if(e!==null)return L(`think`,`🔁 Not quite right — trying again`),e}C=t.bytecode,St=t.warnings??[],T=t.uniforms,wt=e,await mn(t.bytecode,t.uniforms),Mt.setManifest(t.uniforms),m.autoBind(_,t.uniforms.filter(Ue).map(e=>e.name)),h||pn(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=i.client;if(r?.isConnected){let e=await ln(r,t.bytecode,t.uniforms);n=e===null?`SENT: uploaded and now playing on your device`:e===vt?`NOT CONFIRMED: the device didn't answer, so it may or may not be on the lights (don't say it's playing). The user was told how to try again`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else L(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${s(t.warnings)}`}function sn(e){let t=T.map(e=>({slot:e.slot,value:k.get(e.slot)??e.default})),n=ve(T,t,e),r=i.client,a=w!==null&&Ct===o.activeId(),s=_e({demo:!1,connected:r?.isConnected??!1,runningEffectId:a?_:null,effectId:_,pushedCurrent:C!==null&&w===C});for(let e of n.changes)k.set(e.slot,e.to),jt.get(e.slot)?.set(e.to),x?.setUniform(e.slot,e.to),r?.isConnected&&(s===`sent`||s===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return be(n,{preview:x!==null,device:s,midiBound:m.bindings(_)})}let cn=0,Q=null;async function ln(e,t,n){let r=++cn;Q=null;let a=()=>{Q!==null&&!H&&g.dataset.state===`idle`&&K(`done`),Q=null,w=t,Ct=o.activeId();let r=n.map(e=>({slot:e.slot,value:k.get(e.slot)??e.default}));r.length>0&&e.setUniforms(r),L(`think`,`📤 Sent it to your lights`)};try{return await Ge(()=>e.submitEffect(_,t,!0)),a(),null}catch(t){if(Q=t instanceof d?`No answer from your lights`:`Not sent to your lights`,t instanceof d){let n=L(`think`,`⚠️ ${t.message}`);return t.late.then(()=>{n.remove(),r===cn&&i.client===e&&e.isConnected&&a()}),vt}else L(`think`,`⚠️ Couldn't reach your device`);return _t(t)}}let un=i.client?.isConnected??!1;function dn(){let e=i.client,t=e?.isConnected??!1,n=Re({autoPush:!0,connected:t,wasConnected:un,compiled:C,pushed:{fxb:w,device:Ct},device:o.activeId()});un=t,n&&e&&C&&ln(e,C,T)}async function fn(t,n){let r=[];if(v!==null&&b!==null){let i=null;try{i=await e.create(t);for(let e of n)i.setUniform(e.slot,e.default);S!==null&&i.setTopology(S);let a=v.leds.length;for(let e=0;e<=60;e++)i.tick(e/30,1/30,e,a),(e===1||e===20||e===40||e===60)&&r.push(i.shadeAll(b).slice())}catch{}finally{i?.dispose()}}let i=NaN;try{let{table:e,stored:n}=await ke.resolveTable();i=n?.origin===`calibrated`?We(t,[je(e,Math.max(v?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{i=0}return pt({frames:r,budgetFraction:i,maxBudgetFraction:2})}async function pn(e){try{if(await p.get(_))await p.save(_,e);else{let t=new Date().toISOString();await p.createWithId({id:_,name:gt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function mn(t,n){if(x?.dispose(),x=await e.create(t),D){x.dispose(),x=null;return}for(let e of n)x.setUniform(e.slot,e.default);qt(n),S!==null&&x.setTopology(S),Tt=performance.now(),Et=0}function hn(e=!1){if(x!==null&&y!==null&&v!==null&&b!==null){let e=(performance.now()-Tt)/1e3;x.tick(e,1/60,Et++,v.leds.length),y.setLedColors(x.shadeAll(b))}return e?Ee(O):O.toDataURL(`image/png`)}function gn(){return Ze.enable().catch(()=>void 0),Ie({uniforms:T,semantics:m.semantics(),bindings:m.bindings(_),midiEnabled:Ze.enabled})}function _n(e){let{applied:t,skipped:n}=Fe(e,T);return m.replaceBindings(_,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function vn(){if(C===null)return`Nothing compiles yet — author an effect first.`;let e=await Ae(v?v.leds.length:256);return Ne(We(C,e),{bytecode:C,source:E,warnings:St})}async function yn(e){let t=C;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await ke.resolveTable(),{values:a,unknown:s}=Ke(e.uniforms,T),c=await qe(Ye(i.client),{effectId:_,bytecode:t,alreadyRunning:w===t,seconds:e.seconds,uniforms:a,table:n,calibrated:r!==null,predict:e=>{let r=Oe({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return c.deployed&&(w=t,Ct=o.activeId()),s.length>0?`${c.text}\n(Ignored unknown uniforms: ${s.join(`, `)}.)`:c.text}function bn(e,n){y?.setMesh(null),v=e,b=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;b[t*3]=n[0],b[t*3+1]=n[1],b[t*3+2]=n[2]}y===null?(y=new t(O,e),y.showStats=!1,y.setLedColors(new Uint8Array(e.leds.length*3)),y.start()):(y.update(e),y.setLedColors(new Uint8Array(e.leds.length*3))),xn(e,n)}async function xn(e,t){let n=++xt,r=t;r===void 0&&(r=await te(e).catch(()=>void 0)),!(n!==xt||D||v!==e)&&(S=c(e,r),x?.setTopology(S))}function Sn(e){Ot=requestAnimationFrame(Sn);let t=Dt===0?16:Math.min(100,e-Dt);if(Dt=e,x===null||y===null||v===null||b===null)return;let n=(e-Tt)/1e3;x.tick(n,t/1e3,Et++,v.leds.length),y.setLedColors(x.shadeAll(b))}let $=!1,Cn=null,wn=null;async function Tn(){let e=i.client;if(!(!e?.isConnected||e===wn)){wn=e;try{let t=null,n=null;if(h)t=await et.ensureLocal(e);else{let r=await et.probe(e);r.kind===`saved`?t=r.local.id:r.kind===`unsaved`&&r.bundle?.map&&(n={map:r.bundle.map,name:$e(r.info)},r.bundle.topology&&(n.topology=r.bundle.topology))}if(n){if(D||i.client!==e)return;bn(n.map,n.topology),y?.setMesh(null),$=!0,Cn={map:n.map,topology:n.topology??null,source:{kind:`device`,name:n.name}};return}let r=t?await fe.get(t):void 0;if(D||i.client!==e||!r)return;bn(r.map,r.topology),y?.setMesh(r.mesh??null),$=!0,Cn={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`device`,name:r.name}}}catch{}}}async function En(){let e=e=>{let t=e===`grid`?f(`grid`,{count:240,seed:31,jitterFrac:.04}):f(`tree`,{count:160,seed:3,jitterFrac:.06});bn(t),Cn={map:t,source:{kind:`sample`}}};if(h){e(`grid`),Tn();return}try{let t=i.selectedMapId??(await fe.list({sort:`updated`}))[0]?.id??null,n=t?await fe.get(t):void 0;if(D)return;n&&!$?(bn(n.map,n.topology),y?.setMesh(n.mesh??null),Cn={map:n.map,topology:n.topology??null,groups:n.groups??null,source:{kind:`library`,name:n.name,deviceConnected:Be()}}):!n&&!$&&e(`tree`)}catch{!D&&!$&&e(`tree`)}Tn()}let Dn=null,On=bt.onStatus(e=>{if(D)return;let t=e.phase===`downloading`?null:l(e);t&&(Dn?.isConnected?Dn.textContent=t:Dn=L(`think`,t)),e.phase===`ready`&&(Dn=null),e.phase===`ready`&&e.recovered&&kt&&E&&(kt=!1,on(E))});return{el:g,onMount:()=>{bt.warm(),En(),Ot=requestAnimationFrame(Sn),Mt.attach(),tn=Qe(e=>Z(e)),Bt.hidden=u(),!h&&!u()&&L(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{D=!0,tn?.(),N?.dispose?.(),G!==void 0&&clearTimeout(G),cancelAnimationFrame(Ot),Ft(),On(),Mt.detach(),U?.stop(),x?.dispose(),y?.stop(),bt.dispose(),r(`Left Acid Mode`)}}}export{yt as AcidModeScreen};