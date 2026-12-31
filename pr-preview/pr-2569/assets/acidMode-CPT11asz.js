import{Cn as e,Cu as t,Dl as n,El as r,Fo as i,Ht as a,Il as o,Jt as s,Pu as ee,Qt as te,Rt as c,Sl as l,Tn as ne,Tu as re,Wo as u,Wt as d,Y as ie,Yt as ae,bu as oe,jl as se,kr as f,n as ce,pt as le,qt as ue,r as de,wu as fe,xu as pe,y as me,yn as he}from"./app-startup-DrKlb6-u.js";import{a as ge,c as _e,d as ve,f as ye,i as be,l as xe,r as Se,s as Ce,t as we}from"./generate-BmGKlw4s.js";import{a as Te,i as Ee,r as De,t as Oe}from"./demo-DD6wUXWY.js";import{a as ke}from"./costModel-D4fO3LCN.js";import{s as Ae}from"./costTableStore-D3IYKMIl.js";import{C as je,S as Me,_ as Ne,b as Pe,f as Fe,g as Ie,h as Le,i as Re,l as ze,n as Be,p as Ve,r as He,t as Ue,v as We,x as Ge}from"./voice-BBCDlOFJ.js";import{a as Ke,i as qe,n as Je,o as Ye,r as Xe,t as Ze}from"./devicePerf-CzliZwJi.js";import{d as Qe,t as p}from"./midiStore-DpDAzmHE.js";import{t as $e}from"./remoteChat-Dayf2LrY.js";import{a as et,o as tt}from"./deviceMapCard-B354O81V.js";import{n as nt,r as rt}from"./agentFeedbackSheet-DR-NPPZB.js";var it=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,at=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,ot=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,st=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],ct={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:ot};function lt(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var ut=6e4;function dt(e){return e.startsWith(`Compiled OK`)}var ft=!1;function pt(){if(ft||typeof document>`u`)return;ft=!0;let e=document.createElement(`style`);e.textContent=m,document.head.appendChild(e)}var m=`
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
`;function h(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function mt(e){return h(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var ht=null;function gt(){try{return ht?.()??null}catch{return null}}var g=`acid-mode`,_t=`Acid Mode`;function vt(e){return e instanceof Error?e.message:String(e)}var yt=`unanswered`;function bt(ot,ft={}){pt();let m=ft.play===!0,h=document.createElement(`div`);h.className=m?`screen screen--acid acid--play`:`screen screen--acid`,h.setAttribute(`data-keyboard-surface`,``),h.dataset.state=`idle`;let ht=Te(Oe,{timeoutMs:ut,...m?{maxTokens:ct.maxTokens}:{}}),bt=()=>ee()?void 0:ht,xt=new le,_=null,v=null,y=null,b=null,x=null,St=0,S=null,Ct=[],C=null,wt=null,w=[],T=``,Tt=``,Et=0,Dt=0,Ot=0,kt=0,E=!1,At=!1,D=document.createElement(`canvas`);D.className=`acid-canvas`;let jt=document.createElement(`div`);jt.className=`acid-scrim`;let O=new Map,Mt=new Map,Nt=new Ne(e=>{O.set(e.slot,e.value),b?.setUniform(e.slot,e.value);let t=f.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});Nt.setEffect(g);let k=document.createElement(`div`);k.className=`acid-overlay`;let A=document.createElement(`div`);A.className=`acid-top`;let Pt=l();Pt.el.classList.add(`acid-pill`);let j=document.createElement(`button`);j.type=`button`,j.className=`acid-exit`,j.textContent=m?`← Back to the show`:`I'm good ✕`,j.addEventListener(`click`,()=>ot.back()),A.append(Pt.el);let Ft=null;m&&(Ft=gt(),Ft&&(Ft.el.classList.add(`acid-kiosk`),A.append(Ft.el))),A.append(j);let It=()=>{let e=f.status;Pt.set(e.state,e.text)},Lt=f.subscribe(()=>{It(),E||fn(),Q||Tn()});It();let Rt=document.createElement(`h1`);Rt.className=`acid-title`,Rt.textContent=m?`🎤 Acid Mode`:`Acid Mode`;let zt=document.createElement(`p`);zt.className=`acid-sub`,zt.textContent=m?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Bt=document.createElement(`div`);if(Bt.className=`acid-examples`,m)for(let e of st){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void X(e)),Bt.appendChild(t)}let M=document.createElement(`div`);M.className=`acid-busy`,M.hidden=!0;let Vt=document.createElement(`p`);Vt.textContent=m?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let N=document.createElement(`button`);N.type=`button`,N.className=`acid-busy-btn`,N.textContent=m?`Back to the effects`:`AI settings`,N.addEventListener(`click`,()=>{m?ot.back():location.hash=`#/settings/ai`}),M.append(Vt,N);let P=document.createElement(`details`);P.className=`acid-free-note`;let Ht=document.createElement(`summary`);Ht.textContent=`Free AI · shared & limited`;let Ut=document.createElement(`p`);Ut.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,P.append(Ht,Ut);let F=document.createElement(`div`);F.className=`acid-feed`;function Wt(){F.scrollTop=F.scrollHeight}function I(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,F.appendChild(n),Wt(),n}let L=null,Gt=!1;function Kt(e){e===`Thinking…`&&Gt||(e!==`Thinking…`&&(Gt=!0),L===null&&(L=document.createElement(`div`),L.className=`acid-msg acid-msg--think acid-live`),L.textContent=e,F.appendChild(L),Wt())}function qt(){Gt=!1,L!==null&&(L.remove(),L=null)}let R=document.createElement(`div`);R.className=`acid-colors`,R.hidden=!0;function Jt(e){O.clear(),Mt.clear();let t=e.filter(e=>e.ui.kind===`color`);R.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=ie({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{O.set(e.slot,t),b?.setUniform(e.slot,t);let n=f.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});Mt.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),R.hidden=t.length===0}let z=document.createElement(`button`);z.type=`button`,z.className=`acid-mic`,z.setAttribute(`aria-label`,`Hold to talk`),z.appendChild(se(`mic`));let B=document.createElement(`div`);B.className=`acid-mic-hint`,B.textContent=`Tap to talk`;let V=!1,H=null,U=null,W;function G(e,t){h.dataset.state=e,W!==void 0&&clearTimeout(W),z.classList.toggle(`acid-mic--listening`,e===`listening`),z.classList.toggle(`acid-mic--thinking`,e===`thinking`),z.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),B.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(W=setTimeout(()=>G(`idle`),8e3))}Be()&&(H=Ue({onPartial:e=>{B.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){U=null,X(t);return}U===null?G(`idle`,`Didn't hear anything — tap and talk`):G(`idle`,U)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(U=`Mic is blocked — type it below instead`,K.style.display=``):U=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,G(`idle`,U??void 0)}}),z.addEventListener(`click`,()=>{V||(H.listening?H.stop():(U=null,G(`listening`),H.start()))}));let K=document.createElement(`form`);K.className=`acid-fallback`;let q=document.createElement(`input`);q.type=`text`,q.placeholder=`…or type what you want here`,K.appendChild(q),K.addEventListener(`submit`,e=>{e.preventDefault();let t=q.value.trim();t&&!V&&(q.value=``,X(t))}),Be()?K.style.display=`none`:(z.style.display=`none`,B.textContent=m?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),k.append(A,Rt,zt),m&&k.append(Bt),k.append(F,R,M,z,B,K,P),h.append(D,jt,k);let J=[],Yt=de(),Xt=0,Zt=new oe,Y=[],Qt=null,$t=null,en={surface:`web-acid`,history:Zt,conversation:()=>Y,client:()=>f.client};function tn(e,t){let n=rt(()=>{nt(en,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let nn=null,rn=null;function an(){rn?.remove(),rn=null}function on(){an();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{V||(an(),X(`Continue`,{resume:!0}))}),F.appendChild(e),Wt(),rn=e}async function X(e,n={}){if(V)return;let i=bt();P.hidden=i===void 0,M.hidden=!0,an(),Z=null,I(`you`,e);let a=m?Tt:T,o=be({source:a||`(no effect yet)`,compileSummary:m?a?`OK (playing now)`:`nothing playing yet`:S?`OK — ${w.length} uniforms, ${S.length} bytes`:`nothing compiled yet`});m&&lt(J,7);let s=J.length,ee=n.resume===!0&&!m&&ge(J),te=m?Q?`\n\nPreview: the fixture's real layout (${_?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Ce(J,ee?we:`${o}${te}\n\nUser (spoken): ${e}`),V=!0,z.disabled=!0,G(`thinking`),Xt+=1;let c,l,ne=Tt,u=new pe({turn:Xt,ask:e,sourceBefore:T});Y.push({role:`user`,text:e});let d=null;Kt(`Thinking`);let ie;if(!m)try{let{table:e,stored:t}=await Ae.resolveTable();ie=Ye(e,t!==null)}catch{ie=void 0}try{let e=await _e(J,{onThinking:()=>Kt(`Thinking…`),onStatus:e=>Kt(e),onToolUse:e=>{qt(),I(`think`,me(e))},onSetScript:e=>sn(e),onPrompt:e=>{Qt=e.provider,u.onPrompt(e)},onTrace:e=>u.onTrace(e),onCapturePreview:async()=>gn(i!==void 0),...m?{}:{onListMidi:async()=>_n(),onSetMidiMapping:async e=>vn(e),onEstimatePerformance:async()=>yn()},...i===void 0&&!m?{onSetLiveUniforms:async e=>cn(e)}:{},...i===void 0&&Ze(Xe(f.client))?{onMeasureOnDevice:async e=>bn(e)}:{},...i===void 0?{onFileBug:fe({surface:`web-acid`,source:()=>T,client:()=>f.client,ai:t,confirm:e=>r({...re(e),trippy:!0})})}:{}},ie,m?at:it,i,{...m?{...ct,finishAfterScript:dt}:{},...await Fe($)});qt(),l=e.outcome;let n=e.text;m&&Tt===ne?(I(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),G(`idle`),e.outcome===`exhausted`&&(J.length=Math.min(J.length,s))):e.outcome===`exhausted`?(m?(J.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),I(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(d=I(`agent`,Se(e)),on()),G(`idle`,`Stopped before finishing`)):(d=I(`agent`,n||`Done.`),Z===null?G(`done`):G(`idle`,Z))}catch(e){qt(),c=vt(e),l=`error`,m&&(J.length=Math.min(J.length,s)),Ee(e)?(M.hidden=!1,G(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(d=I(`agent`,m?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${c}`),G(`idle`),!m&&ge(J)&&on())}finally{V=!1,z.disabled=!1;let e=d?.textContent??``;for(Y.push({role:`assistant`,text:e});Y.length>40;)Y.shift();let t=u.finish({reply:e,outcome:l??`complete`,error:c,sourceAfter:T});Zt.push(t),d&&!m&&i===void 0&&tn(d,t.turn);let n=$t;if($t=null,n&&!m){let e=Re({diagnostic:n,...i===void 0?{onSend:()=>void nt(en,t.turn,{initialReasons:[`stuck`],initialNote:He(n)})}:{}});e&&F.appendChild(e)}Wt(),ce.record({id:Yt,screen:`acidMode`,effectId:g,effectName:`Acid Mode`,turns:Xt,errored:c!==void 0,lastError:c,outcome:l,messages:J})}}async function sn(e){T=e;let t=await xt.compile(e);if(m||($t??=o(`web-acid`,{source:e,ok:t.ok,diagnostics:t.diagnostics,origin:`agent`,...t.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Qt,conversation:()=>Y})),!t.ok&&t.compilerUnavailable!==void 0)return At=!0,ae(t.compilerUnavailable);if(At=!1,!t.ok){let e=t.diagnostics[0];return S=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(m){let e=await pn(t.bytecode,t.uniforms);if(e!==null)return I(`think`,`🔁 Not quite right — trying again`),e}S=t.bytecode,Ct=t.warnings??[],w=t.uniforms,Tt=e,await hn(t.bytecode,t.uniforms),Nt.setManifest(t.uniforms),p.autoBind(g,t.uniforms.filter(We).map(e=>e.name)),m||mn(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=f.client;if(r?.isConnected){let e=await un(r,t.bytecode,t.uniforms);n=e===null?`SENT: uploaded and now playing on your device`:e===yt?`NOT CONFIRMED: the device didn't answer, so it may or may not be on the lights (don't say it's playing). The user was told how to try again`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else I(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${ue(t.warnings)}`}function cn(e){let t=w.map(e=>({slot:e.slot,value:O.get(e.slot)??e.default})),n=ye(w,t,e),r=f.client,a=C!==null&&wt===i.activeId(),o=ve({demo:!1,connected:r?.isConnected??!1,runningEffectId:a?g:null,effectId:g,pushedCurrent:S!==null&&C===S});for(let e of n.changes)O.set(e.slot,e.to),Mt.get(e.slot)?.set(e.to),b?.setUniform(e.slot,e.to),r?.isConnected&&(o===`sent`||o===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return xe(n,{preview:b!==null,device:o,midiBound:p.bindings(g)})}let ln=0,Z=null;async function un(e,t,n){let r=++ln;Z=null;let a=()=>{Z!==null&&!V&&h.dataset.state===`idle`&&G(`done`),Z=null,C=t,wt=i.activeId();let r=n.map(e=>({slot:e.slot,value:O.get(e.slot)??e.default}));r.length>0&&e.setUniforms(r),I(`think`,`📤 Sent it to your lights`)};try{return await Ke(()=>e.submitEffect(g,t,!0)),a(),null}catch(t){if(Z=t instanceof u?`No answer from your lights`:`Not sent to your lights`,t instanceof u){let n=I(`think`,`⚠️ ${t.message}`);return t.late.then(()=>{n.remove(),r===ln&&f.client===e&&e.isConnected&&a()}),yt}else I(`think`,`⚠️ Couldn't reach your device`);return vt(t)}}let dn=f.client?.isConnected??!1;function fn(){let e=f.client,t=e?.isConnected??!1,n=ze({autoPush:!0,connected:t,wasConnected:dn,compiled:S,pushed:{fxb:C,device:wt},device:i.activeId()});dn=t,n&&e&&S&&un(e,S,w)}async function pn(e,t){let n=[];if(_!==null&&y!==null){let r=null;try{r=await a.create(e);for(let e of t)r.setUniform(e.slot,e.default);x!==null&&r.setTopology(x);let i=_.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(y).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await Ae.resolveTable();r=n?.origin===`calibrated`?Ge(e,[Me(t,Math.max(_?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return mt({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function mn(e){try{if(await he.get(g))await he.save(g,e);else{let t=new Date().toISOString();await he.createWithId({id:g,name:_t,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function hn(e,t){if(b?.dispose(),b=await a.create(e),E){b.dispose(),b=null;return}for(let e of t)b.setUniform(e.slot,e.default);Jt(t),x!==null&&b.setTopology(x),Et=performance.now(),Dt=0}function gn(e=!1){if(b!==null&&v!==null&&_!==null&&y!==null){let e=(performance.now()-Et)/1e3;b.tick(e,1/60,Dt++,_.leds.length),v.setLedColors(b.shadeAll(y))}return e?De(D):D.toDataURL(`image/png`)}function _n(){return Qe.enable().catch(()=>void 0),Le({uniforms:w,semantics:p.semantics(),bindings:p.bindings(g),midiEnabled:Qe.enabled})}function vn(e){let{applied:t,skipped:n}=Ie(e,w);return p.replaceBindings(g,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function yn(){if(S===null)return`Nothing compiles yet — author an effect first.`;let e=await je(_?_.leds.length:256);return Pe(Ge(S,e),{bytecode:S,source:T,warnings:Ct})}async function bn(e){let t=S;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await Ae.resolveTable(),{values:a,unknown:o}=qe(e.uniforms,w),s=await Je(Xe(f.client),{effectId:g,bytecode:t,alreadyRunning:C===t,seconds:e.seconds,uniforms:a,table:n,calibrated:r!==null,predict:e=>{let r=ke({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return s.deployed&&(C=t,wt=i.activeId()),o.length>0?`${s.text}\n(Ignored unknown uniforms: ${o.join(`, `)}.)`:s.text}function xn(e,t){v?.setMesh(null),_=e,y=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;y[t*3]=n[0],y[t*3+1]=n[1],y[t*3+2]=n[2]}v===null?(v=new ne(D,e),v.showStats=!1,v.setLedColors(new Uint8Array(e.leds.length*3)),v.start()):(v.update(e),v.setLedColors(new Uint8Array(e.leds.length*3))),Sn(e,t)}async function Sn(e,t){let n=++St,r=t;r===void 0&&(r=await c(e).catch(()=>void 0)),!(n!==St||E||_!==e)&&(x=d(e,r),b?.setTopology(x))}function Cn(e){kt=requestAnimationFrame(Cn);let t=Ot===0?16:Math.min(100,e-Ot);if(Ot=e,b===null||v===null||_===null||y===null)return;let n=(e-Et)/1e3;b.tick(n,t/1e3,Dt++,_.leds.length),v.setLedColors(b.shadeAll(y))}let Q=!1,$=null,wn=null;async function Tn(){let t=f.client;if(!(!t?.isConnected||t===wn)){wn=t;try{let n=null,r=null;if(m)n=await tt.ensureLocal(t);else{let e=await tt.probe(t);e.kind===`saved`?n=e.local.id:e.kind===`unsaved`&&e.bundle?.map&&(r={map:e.bundle.map,name:et(e.info)},e.bundle.topology&&(r.topology=e.bundle.topology))}if(r){if(E||f.client!==t)return;xn(r.map,r.topology),v?.setMesh(null),Q=!0,$={map:r.map,topology:r.topology??null,source:{kind:`device`,name:r.name}};return}let i=n?await e.get(n):void 0;if(E||f.client!==t||!i)return;xn(i.map,i.topology),v?.setMesh(i.mesh??null),Q=!0,$={map:i.map,topology:i.topology??null,groups:i.groups??null,source:{kind:`device`,name:i.name}}}catch{}}}async function En(){let t=e=>{let t=e===`grid`?te(`grid`,{count:240,seed:31,jitterFrac:.04}):te(`tree`,{count:160,seed:3,jitterFrac:.06});xn(t),$={map:t,source:{kind:`sample`}}};if(m){t(`grid`),Tn();return}try{let n=f.selectedMapId??(await e.list({sort:`updated`}))[0]?.id??null,r=n?await e.get(n):void 0;if(E)return;r&&!Q?(xn(r.map,r.topology),v?.setMesh(r.mesh??null),$={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`library`,name:r.name,deviceConnected:Ve()}}):!r&&!Q&&t(`tree`)}catch{!E&&!Q&&t(`tree`)}Tn()}let Dn=null,On=xt.onStatus(e=>{if(E)return;let t=e.phase===`downloading`?null:s(e);t&&(Dn?.isConnected?Dn.textContent=t:Dn=I(`think`,t)),e.phase===`ready`&&(Dn=null),e.phase===`ready`&&e.recovered&&At&&T&&(At=!1,sn(T))});return{el:h,onMount:()=>{xt.warm(),En(),kt=requestAnimationFrame(Cn),Nt.attach(),nn=$e(e=>X(e)),P.hidden=ee(),!m&&!ee()&&I(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{E=!0,nn?.(),Ft?.dispose?.(),W!==void 0&&clearTimeout(W),cancelAnimationFrame(kt),Lt(),On(),Nt.detach(),H?.stop(),b?.dispose(),v?.stop(),xt.dispose(),n(`Left Acid Mode`)}}}export{bt as AcidModeScreen};