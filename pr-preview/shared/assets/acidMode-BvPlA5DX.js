import{Bt as e,Cu as t,Dn as n,Du as r,Eu as i,H as a,Iu as o,Ko as ee,Kt as te,Lo as s,Nl as ne,Ol as re,Rl as c,Su as l,Tn as ie,Tu as ae,U as oe,Wt as u,Xt as se,Yt as ce,Z as le,Zt as ue,en as de,ht as fe,jr as d,kl as pe,n as me,r as he,wl as ge,xn as _e,y as ve}from"./app-startup-BtO2K33n.js";import{a as ye,c as be,d as xe,f as Se,i as Ce,l as we,r as Te,s as Ee,t as De}from"./generate-Kdk_8HMM.js";import{a as Oe,i as ke,r as Ae,t as je}from"./demo-DpGLMJoN.js";import{a as Me}from"./costModel-D4fO3LCN.js";import{s as Ne}from"./costTableStore-D3IYKMIl.js";import{C as Pe,S as Fe,_ as Ie,f as Le,g as Re,i as ze,l as Be,m as Ve,n as He,p as Ue,r as We,t as Ge,v as Ke,w as qe,x as Je,y as Ye}from"./voice-SZwogNdt.js";import{a as Xe,i as Ze,n as Qe,o as $e,r as et,t as tt}from"./devicePerf-CzliZwJi.js";import{d as nt,t as f}from"./midiStore-CLh92zD6.js";import{t as rt}from"./remoteChat-Bjqj2FXM.js";import{a as it,o as at}from"./deviceMapCard-BozsZTt3.js";import{n as ot,r as st}from"./agentFeedbackSheet-CMoYasf7.js";var ct=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,lt=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,ut=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,dt=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],ft={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:ut};function pt(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var mt=6e4;function ht(e){return e.startsWith(`Compiled OK`)}var gt=!1;function _t(){if(gt||typeof document>`u`)return;gt=!0;let e=document.createElement(`style`);e.textContent=p,document.head.appendChild(e)}var p=`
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
`;function m(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function vt(e){return m(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var yt=null;function bt(){try{return yt?.()??null}catch{return null}}var h=`acid-mode`,xt=`Acid Mode`;function St(e){return e instanceof Error?e.message:String(e)}var Ct=`unanswered`;function wt(ut,gt={}){_t();let p=gt.play===!0,m=document.createElement(`div`);m.className=p?`screen screen--acid acid--play`:`screen screen--acid`,m.setAttribute(`data-keyboard-surface`,``),m.dataset.state=`idle`;let yt=Oe(je,{timeoutMs:mt,...p?{maxTokens:ft.maxTokens}:{}}),wt=()=>o()?void 0:yt,Tt=new fe,g=null,_=null,v=null,y=null,b=null,Et=null,x=null,Dt=Promise.resolve(),Ot=0,S=null,kt=[],C=null,At=null,w=[],T=``,jt=``,Mt=0,Nt=0,Pt=0,Ft=0,E=!1,It=!1,D=document.createElement(`canvas`);D.className=`acid-canvas`;let Lt=document.createElement(`div`);Lt.className=`acid-scrim`;let O=new Map,Rt=new Map,zt=new Ke(e=>{O.set(e.slot,e.value),y?.setUniform(e.slot,e.value);let t=d.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});zt.setEffect(h);let k=document.createElement(`div`);k.className=`acid-overlay`;let A=document.createElement(`div`);A.className=`acid-top`;let Bt=ge();Bt.el.classList.add(`acid-pill`);let j=document.createElement(`button`);j.type=`button`,j.className=`acid-exit`,j.textContent=p?`← Back to the show`:`I'm good ✕`,j.addEventListener(`click`,()=>ut.back()),A.append(Bt.el);let M=null;p&&(M=bt(),M&&(M.el.classList.add(`acid-kiosk`),A.append(M.el))),A.append(j);let Vt=()=>{let e=d.status;Bt.set(e.state,e.text)},Ht=d.subscribe(()=>{Vt(),E||_n(),$||Mn()});Vt();let Ut=document.createElement(`h1`);Ut.className=`acid-title`,Ut.textContent=p?`🎤 Acid Mode`:`Acid Mode`;let Wt=document.createElement(`p`);Wt.className=`acid-sub`,Wt.textContent=p?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Gt=document.createElement(`div`);if(Gt.className=`acid-examples`,p)for(let e of dt){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Z(e)),Gt.appendChild(t)}let N=document.createElement(`div`);N.className=`acid-busy`,N.hidden=!0;let Kt=document.createElement(`p`);Kt.textContent=p?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let P=document.createElement(`button`);P.type=`button`,P.className=`acid-busy-btn`,P.textContent=p?`Back to the effects`:`AI settings`,P.addEventListener(`click`,()=>{p?ut.back():location.hash=`#/settings/ai`}),N.append(Kt,P);let F=document.createElement(`details`);F.className=`acid-free-note`;let qt=document.createElement(`summary`);qt.textContent=`Free AI · shared & limited`;let Jt=document.createElement(`p`);Jt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,F.append(qt,Jt);let I=document.createElement(`div`);I.className=`acid-feed`;function Yt(){I.scrollTop=I.scrollHeight}function L(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,I.appendChild(n),Yt(),n}let R=null,Xt=!1;function Zt(e){e===`Thinking…`&&Xt||(e!==`Thinking…`&&(Xt=!0),R===null&&(R=document.createElement(`div`),R.className=`acid-msg acid-msg--think acid-live`),R.textContent=e,I.appendChild(R),Yt())}function Qt(){Xt=!1,R!==null&&(R.remove(),R=null)}let z=document.createElement(`div`);z.className=`acid-colors`,z.hidden=!0;function $t(e){O.clear(),Rt.clear();let t=e.filter(e=>e.ui.kind===`color`);z.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=le({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{O.set(e.slot,t),y?.setUniform(e.slot,t);let n=d.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});Rt.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),z.hidden=t.length===0}let B=document.createElement(`button`);B.type=`button`,B.className=`acid-mic`,B.setAttribute(`aria-label`,`Hold to talk`),B.appendChild(ne(`mic`));let V=document.createElement(`div`);V.className=`acid-mic-hint`,V.textContent=`Tap to talk`;let H=!1,U=null,W=null,G;function K(e,t){m.dataset.state=e,G!==void 0&&clearTimeout(G),B.classList.toggle(`acid-mic--listening`,e===`listening`),B.classList.toggle(`acid-mic--thinking`,e===`thinking`),B.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),V.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(G=setTimeout(()=>K(`idle`),8e3))}He()&&(U=Ge({onPartial:e=>{V.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){W=null,Z(t);return}W===null?K(`idle`,`Didn't hear anything — tap and talk`):K(`idle`,W)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(W=`Mic is blocked — type it below instead`,q.style.display=``):W=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,K(`idle`,W??void 0)}}),B.addEventListener(`click`,()=>{H||(U.listening?U.stop():(W=null,K(`listening`),U.start()))}));let q=document.createElement(`form`);q.className=`acid-fallback`;let J=document.createElement(`input`);J.type=`text`,J.placeholder=`…or type what you want here`,q.appendChild(J),q.addEventListener(`submit`,e=>{e.preventDefault();let t=J.value.trim();t&&!H&&(J.value=``,Z(t))}),He()?q.style.display=`none`:(B.style.display=`none`,V.textContent=p?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),k.append(A,Ut,Wt),p&&k.append(Gt),k.append(I,z,N,B,V,q,F),m.append(D,Lt,k);let Y=[],en=he(),tn=0,nn=new l,X=[],rn=null,an=null,on={surface:`web-acid`,history:nn,conversation:()=>X,client:()=>d.client};function sn(e,t){let n=st(()=>{ot(on,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let cn=null,ln=null;function un(){ln?.remove(),ln=null}function dn(){un();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{H||(un(),Z(`Continue`,{resume:!0}))}),I.appendChild(e),Yt(),ln=e}async function Z(e,n={}){if(H)return;let a=wt();F.hidden=a===void 0,N.hidden=!0,un(),Q=null,L(`you`,e);let o=p?jt:T,ee=Ce({source:o||`(no effect yet)`,compileSummary:p?o?`OK (playing now)`:`nothing playing yet`:S?`OK — ${w.length} uniforms, ${S.length} bytes`:`nothing compiled yet`});p&&pt(Y,7);let te=Y.length,s=n.resume===!0&&!p&&ye(Y),ne=p?$?`\n\nPreview: the fixture's real layout (${g?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Ee(Y,s?De:`${ee}${ne}\n\nUser (spoken): ${e}`),H=!0,B.disabled=!0,K(`thinking`),tn+=1;let c,l,ie=jt,oe=new t({turn:tn,ask:e,sourceBefore:T});X.push({role:`user`,text:e});let u=null;Zt(`Thinking`);let se;if(!p)try{let{table:e,stored:t}=await Ne.resolveTable();se=$e(e,t!==null)}catch{se=void 0}try{let e=await be(Y,{onThinking:()=>Zt(`Thinking…`),onStatus:e=>Zt(e),onToolUse:e=>{Qt(),L(`think`,ve(e))},onSetScript:e=>fn(e),onPrompt:e=>{rn=e.provider,oe.onPrompt(e)},onTrace:e=>oe.onTrace(e),onCapturePreview:async()=>(await Dt,xn(a!==void 0)),...p?{}:{onListMidi:async()=>Sn(),onSetMidiMapping:async e=>Cn(e),onEstimatePerformance:async()=>wn()},...a===void 0&&!p?{onSetLiveUniforms:async e=>pn(e)}:{},...a===void 0&&tt(et(d.client))?{onMeasureOnDevice:async e=>Tn(e)}:{},...a===void 0?{onFileBug:i({surface:`web-acid`,source:()=>T,client:()=>d.client,ai:ae,confirm:e=>re({...r(e),trippy:!0})})}:{}},se,p?lt:ct,a,{...p?{...ft,finishAfterScript:ht}:{},...await Le(x)});Qt(),l=e.outcome;let t=e.text;p&&jt===ie?(L(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),K(`idle`),e.outcome===`exhausted`&&(Y.length=Math.min(Y.length,te))):e.outcome===`exhausted`?(p?(Y.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),L(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(u=L(`agent`,Te(e)),dn()),K(`idle`,`Stopped before finishing`)):(u=L(`agent`,t||`Done.`),Q===null?K(`done`):K(`idle`,Q))}catch(e){Qt(),c=St(e),l=`error`,p&&(Y.length=Math.min(Y.length,te)),ke(e)?(N.hidden=!1,K(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(u=L(`agent`,p?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${c}`),K(`idle`),!p&&ye(Y)&&dn())}finally{H=!1,B.disabled=!1;let e=u?.textContent??``;for(X.push({role:`assistant`,text:e});X.length>40;)X.shift();let t=oe.finish({reply:e,outcome:l??`complete`,error:c,sourceAfter:T});nn.push(t),u&&!p&&a===void 0&&sn(u,t.turn);let n=an;if(an=null,n&&!p){let e=ze({diagnostic:n,...a===void 0?{onSend:()=>void ot(on,t.turn,{initialReasons:[`stuck`],initialNote:We(n)})}:{}});e&&I.appendChild(e)}Yt(),me.record({id:en,screen:`acidMode`,effectId:h,effectName:`Acid Mode`,turns:tn,errored:c!==void 0,lastError:c,outcome:l,messages:Y})}}async function fn(e){T=e;let t=await Tt.compile(e);if(p||(an??=c(`web-acid`,{source:e,ok:t.ok,diagnostics:t.diagnostics,origin:`agent`,...t.compilerUnavailable===void 0?{}:{unavailable:!0},provider:rn,conversation:()=>X})),!t.ok&&t.compilerUnavailable!==void 0)return It=!0,ue(t.compilerUnavailable);if(It=!1,!t.ok){let e=t.diagnostics[0];return S=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(p){let e=await vn(t.bytecode,t.uniforms);if(e!==null)return L(`think`,`🔁 Not quite right — trying again`),e}S=t.bytecode,kt=t.warnings??[],w=t.uniforms,jt=e,await bn(t.bytecode,t.uniforms),zt.setManifest(t.uniforms),f.autoBind(h,t.uniforms.filter(Ye).map(e=>e.name)),p||yn(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=d.client;if(r?.isConnected){let e=await hn(r,t.bytecode,t.uniforms);n=e===null?`SENT: uploaded and now playing on your device`:e===Ct?`NOT CONFIRMED: the device didn't answer, so it may or may not be on the lights (don't say it's playing). The user was told how to try again`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else L(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${ce(t.warnings)}`}function pn(e){let t=w.map(e=>({slot:e.slot,value:O.get(e.slot)??e.default})),n=Se(w,t,e),r=d.client,i=C!==null&&At===s.activeId(),a=xe({demo:!1,connected:r?.isConnected??!1,runningEffectId:i?h:null,effectId:h,pushedCurrent:S!==null&&C===S});for(let e of n.changes)O.set(e.slot,e.to),Rt.get(e.slot)?.set(e.to),y?.setUniform(e.slot,e.to),r?.isConnected&&(a===`sent`||a===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return we(n,{preview:y!==null,device:a,midiBound:f.bindings(h)})}let mn=0,Q=null;async function hn(e,t,n){let r=++mn;Q=null;let i=()=>{Q!==null&&!H&&m.dataset.state===`idle`&&K(`done`),Q=null,C=t,At=s.activeId();let r=n.map(e=>({slot:e.slot,value:O.get(e.slot)??e.default}));r.length>0&&e.setUniforms(r),L(`think`,`📤 Sent it to your lights`)};try{return oe(await Xe(async()=>{let n=await a(e,t);return await e.submitEffect(h,t,!0),n})),i(),null}catch(t){if(Q=t instanceof ee?`No answer from your lights`:`Not sent to your lights`,t instanceof ee){let n=L(`think`,`⚠️ ${t.message}`);return t.late.then(()=>{n.remove(),r===mn&&d.client===e&&e.isConnected&&i()}),Ct}else L(`think`,`⚠️ Couldn't reach your device`);return St(t)}}let gn=d.client?.isConnected??!1;function _n(){let e=d.client,t=e?.isConnected??!1,n=Be({autoPush:!0,connected:t,wasConnected:gn,compiled:S,pushed:{fxb:C,device:At},device:s.activeId()});gn=t,n&&e&&S&&hn(e,S,w)}async function vn(e,t){let n=[];if(g!==null&&v!==null){let r=null;try{r=await u.create(e);for(let e of t)r.setUniform(e.slot,e.default);b!==null&&r.setTopology(b),await Ve(r,e,x);let i=g.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(v).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await Ne.resolveTable();r=n?.origin===`calibrated`?Fe(e,[Pe(t,Math.max(g?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return vt({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function yn(e){try{if(await _e.get(h))await _e.save(h,e);else{let t=new Date().toISOString();await _e.createWithId({id:h,name:xt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function bn(e,t){if(y?.dispose(),y=await u.create(e),Et=e,E){y.dispose(),y=null;return}for(let e of t)y.setUniform(e.slot,e.default);$t(t),b!==null&&y.setTopology(b),kn(),Mt=performance.now(),Nt=0}function xn(e=!1){if(y!==null&&_!==null&&g!==null&&v!==null){let e=(performance.now()-Mt)/1e3;y.tick(e,1/60,Nt++,g.leds.length),_.setLedColors(y.shadeAll(v))}return e?Ae(D):D.toDataURL(`image/png`)}function Sn(){return nt.enable().catch(()=>void 0),Re({uniforms:w,semantics:f.semantics(),bindings:f.bindings(h),midiEnabled:nt.enabled})}function Cn(e){let{applied:t,skipped:n}=Ie(e,w);return f.replaceBindings(h,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function wn(){if(S===null)return`Nothing compiles yet — author an effect first.`;let e=await qe(g?g.leds.length:256);return Je(Fe(S,e),{bytecode:S,source:T,warnings:kt})}async function Tn(e){let t=S;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await Ne.resolveTable(),{values:i,unknown:a}=Ze(e.uniforms,w),o=await Qe(et(d.client),{effectId:h,bytecode:t,alreadyRunning:C===t,seconds:e.seconds,uniforms:i,table:n,calibrated:r!==null,predict:e=>{let r=Me({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return o.deployed&&(C=t,At=s.activeId()),a.length>0?`${o.text}\n(Ignored unknown uniforms: ${a.join(`, `)}.)`:o.text}function En(e,t){_?.setMesh(null),g=e,v=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;v[t*3]=n[0],v[t*3+1]=n[1],v[t*3+2]=n[2]}_===null?(_=new n(D,e),_.showStats=!1,_.setLedColors(new Uint8Array(e.leds.length*3)),_.start()):(_.update(e),_.setLedColors(new Uint8Array(e.leds.length*3))),Dn(e,t)}async function Dn(t,n){let r=++Ot,i=n;i===void 0&&(i=await e(t).catch(()=>void 0)),!(r!==Ot||E||g!==t)&&(b=te(t,i),y?.setTopology(b))}function On(e){Ft=requestAnimationFrame(On);let t=Pt===0?16:Math.min(100,e-Pt);if(Pt=e,y===null||_===null||g===null||v===null)return;let n=(e-Mt)/1e3;y.tick(n,t/1e3,Nt++,g.leds.length),_.setLedColors(y.shadeAll(v))}let $=!1;function kn(){let e=y,t=x;e&&Et&&(Dt=Ve(e,Et,t,()=>y===e&&x===t))}function An(e){x=e,kn()}let jn=null;async function Mn(){let e=d.client;if(!(!e?.isConnected||e===jn)){jn=e;try{let t=null,n=null;if(p)t=await at.ensureLocal(e);else{let r=await at.probe(e);r.kind===`saved`?t=r.local.id:r.kind===`unsaved`&&r.bundle?.map&&(n={map:r.bundle.map,name:it(r.info)},r.bundle.topology&&(n.topology=r.bundle.topology))}if(n){if(E||d.client!==e)return;En(n.map,n.topology),_?.setMesh(null),$=!0,An({map:n.map,topology:n.topology??null,source:{kind:`device`,name:n.name}});return}let r=t?await ie.get(t):void 0;if(E||d.client!==e||!r)return;En(r.map,r.topology),_?.setMesh(r.mesh??null),$=!0,An({map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`device`,name:r.name}})}catch{}}}async function Nn(){let e=e=>{let t=e===`grid`?de(`grid`,{count:240,seed:31,jitterFrac:.04}):de(`tree`,{count:160,seed:3,jitterFrac:.06});En(t),An({map:t,source:{kind:`sample`}})};if(p){e(`grid`),Mn();return}try{let t=d.selectedMapId??(await ie.list({sort:`updated`}))[0]?.id??null,n=t?await ie.get(t):void 0;if(E)return;n&&!$?(En(n.map,n.topology),_?.setMesh(n.mesh??null),An({map:n.map,topology:n.topology??null,groups:n.groups??null,source:{kind:`library`,name:n.name,deviceConnected:Ue()}})):!n&&!$&&e(`tree`)}catch{!E&&!$&&e(`tree`)}Mn()}let Pn=null,Fn=Tt.onStatus(e=>{if(E)return;let t=e.phase===`downloading`?null:se(e);t&&(Pn?.isConnected?Pn.textContent=t:Pn=L(`think`,t)),e.phase===`ready`&&(Pn=null),e.phase===`ready`&&e.recovered&&It&&T&&(It=!1,fn(T))});return{el:m,onMount:()=>{Tt.warm(),Nn(),Ft=requestAnimationFrame(On),zt.attach(),cn=rt(e=>Z(e)),F.hidden=o(),!p&&!o()&&L(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{E=!0,cn?.(),M?.dispose?.(),G!==void 0&&clearTimeout(G),cancelAnimationFrame(Ft),Ht(),Fn(),zt.detach(),U?.stop(),y?.dispose(),_?.stop(),Tt.dispose(),pe(`Left Acid Mode`)}}}export{wt as AcidModeScreen};