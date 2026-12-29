import{Ft as e,Gt as t,Jl as n,Jt as r,K as i,Kc as a,Kl as ee,Ul as te,Ut as ne,Vt as re,Wl as ie,Wt as o,Xc as ae,Zc as s,hn as oe,n as se,ol as ce,po as c,ql as le,r as ue,ru as de,tl as fe,ut as pe,wr as l,xn as me,xo as he,y as ge,yn as _e,zt as ve}from"./app-startup-4OWtZMOi.js";import{a as ye,c as be,d as xe,f as Se,i as Ce,l as we,r as Te,s as Ee,t as De}from"./generate-Bt7bKDJo.js";import{a as Oe,i as ke,r as Ae,t as je}from"./demo-iR0Xlogp.js";import{a as Me}from"./costModel-DbZb_VXY.js";import{s as Ne}from"./costTableStore-CibNZBCL.js";import{C as Pe,S as Fe,_ as Ie,b as Le,f as Re,g as ze,h as Be,i as Ve,l as He,n as Ue,p as We,r as Ge,t as Ke,v as qe,x as Je}from"./voice-DvRISIrj.js";import{a as Ye,i as Xe,n as Ze,o as Qe,r as $e,t as et}from"./devicePerf-Di546KbF.js";import{d as tt,t as u}from"./midiStore-CFjhYRe3.js";import{t as nt}from"./remoteChat-zT6mK6qp.js";import{a as rt,o as it}from"./deviceMapCard-C_wjCDYi.js";import{n as at,r as ot}from"./agentFeedbackSheet-Vhxxt3Jv.js";var st=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,ct=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,lt=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,ut=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],dt={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:lt};function ft(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var pt=6e4;function mt(e){return e.startsWith(`Compiled OK`)}var ht=!1;function gt(){if(ht||typeof document>`u`)return;ht=!0;let e=document.createElement(`style`);e.textContent=d,document.head.appendChild(e)}var d=`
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
`;function f(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function _t(e){return f(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var vt=null;function yt(){try{return vt?.()??null}catch{return null}}var p=`acid-mode`,bt=`Acid Mode`;function xt(e){return e instanceof Error?e.message:String(e)}var St=`unanswered`;function Ct(lt,ht={}){gt();let d=ht.play===!0,f=document.createElement(`div`);f.className=d?`screen screen--acid acid--play`:`screen screen--acid`,f.setAttribute(`data-keyboard-surface`,``),f.dataset.state=`idle`;let vt=Oe(je,{timeoutMs:pt,...d?{maxTokens:dt.maxTokens}:{}}),Ct=()=>de()?void 0:vt,m=new pe,h=null,g=null,_=null,v=null,y=null,wt=0,b=null,Tt=[],x=null,S=null,C=[],w=``,Et=``,Dt=0,Ot=0,kt=0,At=0,T=!1,jt=!1,E=document.createElement(`canvas`);E.className=`acid-canvas`;let Mt=document.createElement(`div`);Mt.className=`acid-scrim`;let D=new Map,Nt=new Map,Pt=new Ie(e=>{D.set(e.slot,e.value),v?.setUniform(e.slot,e.value);let t=l.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});Pt.setEffect(p);let O=document.createElement(`div`);O.className=`acid-overlay`;let k=document.createElement(`div`);k.className=`acid-top`;let Ft=a();Ft.el.classList.add(`acid-pill`);let A=document.createElement(`button`);A.type=`button`,A.className=`acid-exit`,A.textContent=d?`← Back to the show`:`I'm good ✕`,A.addEventListener(`click`,()=>lt.back()),k.append(Ft.el);let j=null;d&&(j=yt(),j&&(j.el.classList.add(`acid-kiosk`),k.append(j.el))),k.append(A);let It=()=>{let e=l.status;Ft.set(e.state,e.text)},Lt=l.subscribe(()=>{It(),T||fn(),Q||Tn()});It();let Rt=document.createElement(`h1`);Rt.className=`acid-title`,Rt.textContent=d?`🎤 Acid Mode`:`Acid Mode`;let zt=document.createElement(`p`);zt.className=`acid-sub`,zt.textContent=d?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Bt=document.createElement(`div`);if(Bt.className=`acid-examples`,d)for(let e of ut){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void X(e)),Bt.appendChild(t)}let M=document.createElement(`div`);M.className=`acid-busy`,M.hidden=!0;let Vt=document.createElement(`p`);Vt.textContent=d?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let N=document.createElement(`button`);N.type=`button`,N.className=`acid-busy-btn`,N.textContent=d?`Back to the effects`:`AI settings`,N.addEventListener(`click`,()=>{d?lt.back():location.hash=`#/settings/ai`}),M.append(Vt,N);let P=document.createElement(`details`);P.className=`acid-free-note`;let Ht=document.createElement(`summary`);Ht.textContent=`Free AI · shared & limited`;let Ut=document.createElement(`p`);Ut.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,P.append(Ht,Ut);let F=document.createElement(`div`);F.className=`acid-feed`;function Wt(){F.scrollTop=F.scrollHeight}function I(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,F.appendChild(n),Wt(),n}let L=null,Gt=!1;function Kt(e){e===`Thinking…`&&Gt||(e!==`Thinking…`&&(Gt=!0),L===null&&(L=document.createElement(`div`),L.className=`acid-msg acid-msg--think acid-live`),L.textContent=e,F.appendChild(L),Wt())}function qt(){Gt=!1,L!==null&&(L.remove(),L=null)}let R=document.createElement(`div`);R.className=`acid-colors`,R.hidden=!0;function Jt(e){D.clear(),Nt.clear();let t=e.filter(e=>e.ui.kind===`color`);R.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=i({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{D.set(e.slot,t),v?.setUniform(e.slot,t);let n=l.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});Nt.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),R.hidden=t.length===0}let z=document.createElement(`button`);z.type=`button`,z.className=`acid-mic`,z.setAttribute(`aria-label`,`Hold to talk`),z.appendChild(fe(`mic`));let B=document.createElement(`div`);B.className=`acid-mic-hint`,B.textContent=`Tap to talk`;let V=!1,H=null,U=null,W;function G(e,t){f.dataset.state=e,W!==void 0&&clearTimeout(W),z.classList.toggle(`acid-mic--listening`,e===`listening`),z.classList.toggle(`acid-mic--thinking`,e===`thinking`),z.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),B.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(W=setTimeout(()=>G(`idle`),8e3))}Ue()&&(H=Ke({onPartial:e=>{B.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){U=null,X(t);return}U===null?G(`idle`,`Didn't hear anything — tap and talk`):G(`idle`,U)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(U=`Mic is blocked — type it below instead`,K.style.display=``):U=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,G(`idle`,U??void 0)}}),z.addEventListener(`click`,()=>{V||(H.listening?H.stop():(U=null,G(`listening`),H.start()))}));let K=document.createElement(`form`);K.className=`acid-fallback`;let q=document.createElement(`input`);q.type=`text`,q.placeholder=`…or type what you want here`,K.appendChild(q),K.addEventListener(`submit`,e=>{e.preventDefault();let t=q.value.trim();t&&!V&&(q.value=``,X(t))}),Ue()?K.style.display=`none`:(z.style.display=`none`,B.textContent=d?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),O.append(k,Rt,zt),d&&O.append(Bt),O.append(F,R,M,z,B,K,P),f.append(E,Mt,O);let J=[],Yt=ue(),Xt=0,Zt=new te,Y=[],Qt=null,$t=null,en={surface:`web-acid`,history:Zt,conversation:()=>Y,client:()=>l.client};function tn(e,t){let n=ot(()=>{at(en,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let nn=null,rn=null;function an(){rn?.remove(),rn=null}function on(){an();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{V||(an(),X(`Continue`,{resume:!0}))}),F.appendChild(e),Wt(),rn=e}async function X(e,t={}){if(V)return;let r=Ct();P.hidden=r===void 0,M.hidden=!0,an(),Z=null,I(`you`,e);let i=d?Et:w,a=Ce({source:i||`(no effect yet)`,compileSummary:d?i?`OK (playing now)`:`nothing playing yet`:b?`OK — ${C.length} uniforms, ${b.length} bytes`:`nothing compiled yet`});d&&ft(J,7);let te=J.length,ne=t.resume===!0&&!d&&ye(J),re=d?Q?`\n\nPreview: the fixture's real layout (${h?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Ee(J,ne?De:`${a}${re}\n\nUser (spoken): ${e}`),V=!0,z.disabled=!0,G(`thinking`),Xt+=1;let o,s,oe=Et,ce=new ie({turn:Xt,ask:e,sourceBefore:w});Y.push({role:`user`,text:e});let c=null;Kt(`Thinking`);let ue;if(!d)try{let{table:e,stored:t}=await Ne.resolveTable();ue=Qe(e,t!==null)}catch{ue=void 0}try{let e=await be(J,{onThinking:()=>Kt(`Thinking…`),onStatus:e=>Kt(e),onToolUse:e=>{qt(),I(`think`,ge(e))},onSetScript:e=>sn(e),onPrompt:e=>{Qt=e.provider,ce.onPrompt(e)},onTrace:e=>ce.onTrace(e),onCapturePreview:async()=>gn(r!==void 0),...d?{}:{onListMidi:async()=>_n(),onSetMidiMapping:async e=>vn(e),onEstimatePerformance:async()=>yn()},...r===void 0&&!d?{onSetLiveUniforms:async e=>cn(e)}:{},...r===void 0&&et($e(l.client))?{onMeasureOnDevice:async e=>bn(e)}:{},...r===void 0?{onFileBug:le({surface:`web-acid`,source:()=>w,client:()=>l.client,ai:ee,confirm:e=>ae({...n(e),trippy:!0})})}:{}},ue,d?ct:st,r,{...d?{...dt,finishAfterScript:mt}:{},...await Re($)});qt(),s=e.outcome;let t=e.text;d&&Et===oe?(I(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),G(`idle`),e.outcome===`exhausted`&&(J.length=Math.min(J.length,te))):e.outcome===`exhausted`?(d?(J.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),I(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(c=I(`agent`,Te(e)),on()),G(`idle`,`Stopped before finishing`)):(c=I(`agent`,t||`Done.`),Z===null?G(`done`):G(`idle`,Z))}catch(e){qt(),o=xt(e),s=`error`,d&&(J.length=Math.min(J.length,te)),ke(e)?(M.hidden=!1,G(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(c=I(`agent`,d?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${o}`),G(`idle`),!d&&ye(J)&&on())}finally{V=!1,z.disabled=!1;let e=c?.textContent??``;for(Y.push({role:`assistant`,text:e});Y.length>40;)Y.shift();let t=ce.finish({reply:e,outcome:s??`complete`,error:o,sourceAfter:w});Zt.push(t),c&&!d&&r===void 0&&tn(c,t.turn);let n=$t;if($t=null,n&&!d){let e=Ve({diagnostic:n,...r===void 0?{onSend:()=>void at(en,t.turn,{initialReasons:[`stuck`],initialNote:Ge(n)})}:{}});e&&F.appendChild(e)}Wt(),se.record({id:Yt,screen:`acidMode`,effectId:p,effectName:`Acid Mode`,turns:Xt,errored:o!==void 0,lastError:o,outcome:s,messages:J})}}async function sn(e){w=e;let n=await m.compile(e);if(d||($t??=ce(`web-acid`,{source:e,ok:n.ok,diagnostics:n.diagnostics,origin:`agent`,...n.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Qt,conversation:()=>Y})),!n.ok&&n.compilerUnavailable!==void 0)return jt=!0,t(n.compilerUnavailable);if(jt=!1,!n.ok){let e=n.diagnostics[0];return b=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(d){let e=await pn(n.bytecode,n.uniforms);if(e!==null)return I(`think`,`🔁 Not quite right — trying again`),e}b=n.bytecode,Tt=n.warnings??[],C=n.uniforms,Et=e,await hn(n.bytecode,n.uniforms),Pt.setManifest(n.uniforms),u.autoBind(p,n.uniforms.filter(qe).map(e=>e.name)),d||mn(e);let r=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,i=l.client;if(i?.isConnected){let e=await un(i,n.bytecode,n.uniforms);r=e===null?`SENT: uploaded and now playing on your device`:e===St?`NOT CONFIRMED: the device didn't answer, so it may or may not be on the lights (don't say it's playing). The user was told how to try again`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else I(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${n.uniforms.length} uniforms, ${n.bytecode.length} bytes; ${r}.${ne(n.warnings)}`}function cn(e){let t=C.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default})),n=Se(C,t,e),r=l.client,i=x!==null&&S===c.activeId(),a=xe({demo:!1,connected:r?.isConnected??!1,runningEffectId:i?p:null,effectId:p,pushedCurrent:b!==null&&x===b});for(let e of n.changes)D.set(e.slot,e.to),Nt.get(e.slot)?.set(e.to),v?.setUniform(e.slot,e.to),r?.isConnected&&(a===`sent`||a===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return we(n,{preview:v!==null,device:a,midiBound:u.bindings(p)})}let ln=0,Z=null;async function un(e,t,n){let r=++ln;Z=null;let i=()=>{Z!==null&&!V&&f.dataset.state===`idle`&&G(`done`),Z=null,x=t,S=c.activeId();let r=n.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default}));r.length>0&&e.setUniforms(r),I(`think`,`📤 Sent it to your lights`)};try{return await Ye(()=>e.submitEffect(p,t,!0)),i(),null}catch(t){if(Z=t instanceof he?`No answer from your lights`:`Not sent to your lights`,t instanceof he){let n=I(`think`,`⚠️ ${t.message}`);return t.late.then(()=>{n.remove(),r===ln&&l.client===e&&e.isConnected&&i()}),St}else I(`think`,`⚠️ Couldn't reach your device`);return xt(t)}}let dn=l.client?.isConnected??!1;function fn(){let e=l.client,t=e?.isConnected??!1,n=He({autoPush:!0,connected:t,wasConnected:dn,compiled:b,pushed:{fxb:x,device:S},device:c.activeId()});dn=t,n&&e&&b&&un(e,b,C)}async function pn(e,t){let n=[];if(h!==null&&_!==null){let r=null;try{r=await ve.create(e);for(let e of t)r.setUniform(e.slot,e.default);y!==null&&r.setTopology(y);let i=h.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(_).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await Ne.resolveTable();r=n?.origin===`calibrated`?Je(e,[Fe(t,Math.max(h?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return _t({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function mn(e){try{if(await oe.get(p))await oe.save(p,e);else{let t=new Date().toISOString();await oe.createWithId({id:p,name:bt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function hn(e,t){if(v?.dispose(),v=await ve.create(e),T){v.dispose(),v=null;return}for(let e of t)v.setUniform(e.slot,e.default);Jt(t),y!==null&&v.setTopology(y),Dt=performance.now(),Ot=0}function gn(e=!1){if(v!==null&&g!==null&&h!==null&&_!==null){let e=(performance.now()-Dt)/1e3;v.tick(e,1/60,Ot++,h.leds.length),g.setLedColors(v.shadeAll(_))}return e?Ae(E):E.toDataURL(`image/png`)}function _n(){return tt.enable().catch(()=>void 0),Be({uniforms:C,semantics:u.semantics(),bindings:u.bindings(p),midiEnabled:tt.enabled})}function vn(e){let{applied:t,skipped:n}=ze(e,C);return u.replaceBindings(p,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function yn(){if(b===null)return`Nothing compiles yet — author an effect first.`;let e=await Pe(h?h.leds.length:256);return Le(Je(b,e),{bytecode:b,source:w,warnings:Tt})}async function bn(e){let t=b;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await Ne.resolveTable(),{values:i,unknown:a}=Xe(e.uniforms,C),ee=await Ze($e(l.client),{effectId:p,bytecode:t,alreadyRunning:x===t,seconds:e.seconds,uniforms:i,table:n,calibrated:r!==null,predict:e=>{let r=Me({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return ee.deployed&&(x=t,S=c.activeId()),a.length>0?`${ee.text}\n(Ignored unknown uniforms: ${a.join(`, `)}.)`:ee.text}function xn(e,t){g?.setMesh(null),h=e,_=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;_[t*3]=n[0],_[t*3+1]=n[1],_[t*3+2]=n[2]}g===null?(g=new me(E,e),g.showStats=!1,g.setLedColors(new Uint8Array(e.leds.length*3)),g.start()):(g.update(e),g.setLedColors(new Uint8Array(e.leds.length*3))),Sn(e,t)}async function Sn(t,n){let r=++wt,i=n;i===void 0&&(i=await e(t).catch(()=>void 0)),!(r!==wt||T||h!==t)&&(y=re(t,i),v?.setTopology(y))}function Cn(e){At=requestAnimationFrame(Cn);let t=kt===0?16:Math.min(100,e-kt);if(kt=e,v===null||g===null||h===null||_===null)return;let n=(e-Dt)/1e3;v.tick(n,t/1e3,Ot++,h.leds.length),g.setLedColors(v.shadeAll(_))}let Q=!1,$=null,wn=null;async function Tn(){let e=l.client;if(!(!e?.isConnected||e===wn)){wn=e;try{let t=null,n=null;if(d)t=await it.ensureLocal(e);else{let r=await it.probe(e);r.kind===`saved`?t=r.local.id:r.kind===`unsaved`&&r.bundle?.map&&(n={map:r.bundle.map,name:rt(r.info)},r.bundle.topology&&(n.topology=r.bundle.topology))}if(n){if(T||l.client!==e)return;xn(n.map,n.topology),g?.setMesh(null),Q=!0,$={map:n.map,topology:n.topology??null,source:{kind:`device`,name:n.name}};return}let r=t?await _e.get(t):void 0;if(T||l.client!==e||!r)return;xn(r.map,r.topology),g?.setMesh(r.mesh??null),Q=!0,$={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`device`,name:r.name}}}catch{}}}async function En(){let e=e=>{let t=e===`grid`?r(`grid`,{count:240,seed:31,jitterFrac:.04}):r(`tree`,{count:160,seed:3,jitterFrac:.06});xn(t),$={map:t,source:{kind:`sample`}}};if(d){e(`grid`),Tn();return}try{let t=l.selectedMapId??(await _e.list({sort:`updated`}))[0]?.id??null,n=t?await _e.get(t):void 0;if(T)return;n&&!Q?(xn(n.map,n.topology),g?.setMesh(n.mesh??null),$={map:n.map,topology:n.topology??null,groups:n.groups??null,source:{kind:`library`,name:n.name,deviceConnected:We()}}):!n&&!Q&&e(`tree`)}catch{!T&&!Q&&e(`tree`)}Tn()}let Dn=null,On=m.onStatus(e=>{if(T)return;let t=e.phase===`downloading`?null:o(e);t&&(Dn?.isConnected?Dn.textContent=t:Dn=I(`think`,t)),e.phase===`ready`&&(Dn=null),e.phase===`ready`&&e.recovered&&jt&&w&&(jt=!1,sn(w))});return{el:f,onMount:()=>{m.warm(),En(),At=requestAnimationFrame(Cn),Pt.attach(),nn=nt(e=>X(e)),P.hidden=de(),!d&&!de()&&I(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{T=!0,nn?.(),j?.dispose?.(),W!==void 0&&clearTimeout(W),cancelAnimationFrame(At),Lt(),On(),Pt.detach(),H?.stop(),v?.dispose(),g?.stop(),m.dispose(),s(`Left Acid Mode`)}}}export{Ct as AcidModeScreen};