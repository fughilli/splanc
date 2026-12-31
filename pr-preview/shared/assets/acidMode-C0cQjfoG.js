import{En as e,Fu as t,Gt as n,H as r,It as i,Iu as a,Jl as o,Ku as s,Lu as ee,Mr as c,Mu as te,Nu as ne,On as re,Pl as l,Qt as u,Rl as ie,Sn as ae,U as oe,Ul as d,Vo as f,Xo as se,Xt as ce,Zt as le,dt as ue,n as de,q as fe,qt as pe,r as me,tn as he,y as ge,zl as _e}from"./app-startup-zWiPrVH0.js";import{a as ve,c as ye,d as be,f as xe,i as Se,l as Ce,r as we,s as Te,t as Ee}from"./generate-DLOrkSu-.js";import{a as De,i as Oe,r as ke,t as Ae}from"./demo-CK8bcmpJ.js";import{a as je}from"./costModel-D4fO3LCN.js";import{s as Me}from"./costTableStore-D3IYKMIl.js";import{C as Ne,S as Pe,T as Fe,_ as Ie,b as Le,h as Re,i as ze,l as Be,m as Ve,n as He,p as Ue,r as We,t as Ge,u as Ke,v as qe,w as Je,y as Ye}from"./voice-H9JKCBsv.js";import{a as Xe,i as Ze,n as Qe,o as $e,r as et,t as tt}from"./devicePerf-CzliZwJi.js";import{d as nt,t as p}from"./midiStore-2utHRY6m.js";import{n as rt,r as it}from"./autoEnable-Bn16B6Jr.js";import{t as at}from"./remoteChat-BlepQqij.js";import{a as ot,o as st}from"./deviceMapCard-dhVU0vda.js";import{n as ct,r as lt}from"./agentFeedbackSheet-DRXwQf5E.js";var ut=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,dt=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,ft=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,pt=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],mt={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:ft};function ht(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var gt=6e4;function _t(e){return e.startsWith(`Compiled OK`)}var vt=!1;function yt(){if(vt||typeof document>`u`)return;vt=!0;let e=document.createElement(`style`);e.textContent=m,document.head.appendChild(e)}var m=`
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
`;function h(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function bt(e){return h(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var xt=null;function St(){try{return xt?.()??null}catch{return null}}var g=`acid-mode`,Ct=`Acid Mode`;function wt(e){return e instanceof Error?e.message:String(e)}var Tt=`unanswered`;function Et(ft,vt={}){yt();let m=vt.play===!0,h=document.createElement(`div`);h.className=m?`screen screen--acid acid--play`:`screen screen--acid`,h.setAttribute(`data-keyboard-surface`,``),h.dataset.state=`idle`;let xt=De(Ae,{timeoutMs:gt,...m?{maxTokens:mt.maxTokens}:{}}),Et=()=>s()?void 0:xt,Dt=new ue,_=null,v=null,y=null,b=null,x=null,Ot=null,S=null,kt=Promise.resolve(),At=0,C=null,jt=[],w=null,Mt=null,T=[],E=``,Nt=``,Pt=0,Ft=0,It=0,Lt=0,D=!1,Rt=!1,O=document.createElement(`canvas`);O.className=`acid-canvas`;let zt=document.createElement(`div`);zt.className=`acid-scrim`;let k=new Map,Bt=new Map,Vt=new Ye(e=>{k.set(e.slot,e.value),b?.setUniform(e.slot,e.value);let t=c.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});Vt.setEffect(g);let A=document.createElement(`div`);A.className=`acid-overlay`;let j=document.createElement(`div`);j.className=`acid-top`;let Ht=l();Ht.el.classList.add(`acid-pill`);let M=document.createElement(`button`);M.type=`button`,M.className=`acid-exit`,M.textContent=m?`← Back to the show`:`I'm good ✕`,M.addEventListener(`click`,()=>ft.back()),j.append(Ht.el);let N=null;m&&(N=St(),N&&(N.el.classList.add(`acid-kiosk`),j.append(N.el))),j.append(M);let Ut=()=>{let e=c.status;Ht.set(e.state,e.text)},Wt=c.subscribe(()=>{Ut(),D||xn(),$||In()});Ut();let Gt=document.createElement(`h1`);Gt.className=`acid-title`,Gt.textContent=m?`🎤 Acid Mode`:`Acid Mode`;let Kt=document.createElement(`p`);Kt.className=`acid-sub`,Kt.textContent=m?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let qt=document.createElement(`div`);if(qt.className=`acid-examples`,m)for(let e of pt){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void mn(e)),qt.appendChild(t)}let P=document.createElement(`div`);P.className=`acid-busy`,P.hidden=!0;let Jt=document.createElement(`p`);Jt.textContent=m?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let F=document.createElement(`button`);F.type=`button`,F.className=`acid-busy-btn`,F.textContent=m?`Back to the effects`:`AI settings`,F.addEventListener(`click`,()=>{m?ft.back():location.hash=`#/settings/ai`}),P.append(Jt,F);let I=document.createElement(`details`);I.className=`acid-free-note`;let Yt=document.createElement(`summary`);Yt.textContent=`Free AI · shared & limited`;let Xt=document.createElement(`p`);Xt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,I.append(Yt,Xt);let L=document.createElement(`div`);L.className=`acid-feed`;function Zt(){L.scrollTop=L.scrollHeight}function R(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,L.appendChild(n),Zt(),n}let z=null,Qt=!1;function $t(e){e===`Thinking…`&&Qt||(e!==`Thinking…`&&(Qt=!0),z===null&&(z=document.createElement(`div`),z.className=`acid-msg acid-msg--think acid-live`),z.textContent=e,L.appendChild(z),Zt())}function en(){Qt=!1,z!==null&&(z.remove(),z=null)}let B=document.createElement(`div`);B.className=`acid-colors`,B.hidden=!0;function tn(e){k.clear(),Bt.clear();let t=e.filter(e=>e.ui.kind===`color`);B.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=fe({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{k.set(e.slot,t),b?.setUniform(e.slot,t);let n=c.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});Bt.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),B.hidden=t.length===0}let V=document.createElement(`button`);V.type=`button`,V.className=`acid-mic`,V.setAttribute(`aria-label`,`Hold to talk`),V.appendChild(d(`mic`));let H=document.createElement(`div`);H.className=`acid-mic-hint`,H.textContent=`Tap to talk`;let U=!1,W=null,G=null,K;function q(e,t){h.dataset.state=e,K!==void 0&&clearTimeout(K),V.classList.toggle(`acid-mic--listening`,e===`listening`),V.classList.toggle(`acid-mic--thinking`,e===`thinking`),V.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),H.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(K=setTimeout(()=>q(`idle`),8e3))}He()&&(W=Ge({onPartial:e=>{H.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){G=null,mn(t);return}G===null?q(`idle`,`Didn't hear anything — tap and talk`):q(`idle`,G)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(G=`Mic is blocked — type it below instead`,J.style.display=``):G=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,q(`idle`,G??void 0)}}),V.addEventListener(`click`,()=>{U||(W.listening?W.stop():(G=null,q(`listening`),W.start()))}));let J=document.createElement(`form`);J.className=`acid-fallback`;let Y=document.createElement(`input`);Y.type=`text`,Y.placeholder=`…or type what you want here`,J.appendChild(Y),J.addEventListener(`submit`,e=>{e.preventDefault();let t=Y.value.trim();t&&!U&&(Y.value=``,mn(t))}),He()?J.style.display=`none`:(V.style.display=`none`,H.textContent=m?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),A.append(j,Gt,Kt),m&&A.append(qt),A.append(L,B,P,V,H,J,I),h.append(O,zt,A);let X=[],nn=me(),rn=0,an=new te,Z=[],on=null,sn=null,cn={surface:`web-acid`,history:an,conversation:()=>Z,client:()=>c.client};function ln(e,t){let n=lt(()=>{ct(cn,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let un=null,dn=null;function fn(){dn?.remove(),dn=null}function pn(){fn();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{U||(fn(),mn(`Continue`,{resume:!0}))}),L.appendChild(e),Zt(),dn=e}async function mn(e,n={}){if(U)return;let r=Et();I.hidden=r===void 0,P.hidden=!0,fn(),Q=null,R(`you`,e);let i=m?Nt:E,o=Se({source:i||`(no effect yet)`,compileSummary:m?i?`OK (playing now)`:`nothing playing yet`:C?`OK — ${T.length} uniforms, ${C.length} bytes`:`nothing compiled yet`});m&&ht(X,7);let s=X.length,te=n.resume===!0&&!m&&ve(X),re=m?$?`\n\nPreview: the fixture's real layout (${_?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Te(X,te?Ee:`${o}${re}\n\nUser (spoken): ${e}`),U=!0,V.disabled=!0,q(`thinking`),rn+=1;let l,u,ae=Nt,oe=new ne({turn:rn,ask:e,sourceBefore:E});Z.push({role:`user`,text:e});let d=null;$t(`Thinking`);let f;if(!m)try{let{table:e,stored:t}=await Me.resolveTable();f=$e(e,t!==null)}catch{f=void 0}try{let e=await ye(X,{onThinking:()=>$t(`Thinking…`),onStatus:e=>$t(e),onToolUse:e=>{en(),R(`think`,ge(e))},onSetScript:e=>hn(e),onPrompt:e=>{on=e.provider,oe.onPrompt(e)},onTrace:e=>oe.onTrace(e),onCapturePreview:async()=>(await kt,Tn(r!==void 0)),...m?{}:{onListMidi:async()=>En(),onSetMidiMapping:async e=>Dn(e),onEstimatePerformance:async()=>On()},...r===void 0&&!m?{onSetLiveUniforms:async e=>gn(e)}:{},...r===void 0&&tt(et(c.client))?{onMeasureOnDevice:async e=>kn(e)}:{},...r===void 0?{onFileBug:a({surface:`web-acid`,source:()=>E,client:()=>c.client,ai:t,confirm:e=>ie({...ee(e),trippy:!0})})}:{}},f,m?dt:ut,r,{...m?{...mt,finishAfterScript:_t}:{},...await Ue(S)});en(),u=e.outcome;let n=e.text;m&&Nt===ae?(R(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),q(`idle`),e.outcome===`exhausted`&&(X.length=Math.min(X.length,s))):e.outcome===`exhausted`?(m?(X.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),R(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(d=R(`agent`,we(e)),pn()),q(`idle`,`Stopped before finishing`)):(d=R(`agent`,n||`Done.`),Q===null?q(`done`):q(`idle`,Q))}catch(e){en(),l=wt(e),u=`error`,m&&(X.length=Math.min(X.length,s)),Oe(e)?(P.hidden=!1,q(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(d=R(`agent`,m?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${l}`),q(`idle`),!m&&ve(X)&&pn())}finally{U=!1,V.disabled=!1;let e=d?.textContent??``;for(Z.push({role:`assistant`,text:e});Z.length>40;)Z.shift();let t=oe.finish({reply:e,outcome:u??`complete`,error:l,sourceAfter:E});an.push(t),d&&!m&&r===void 0&&ln(d,t.turn);let n=sn;if(sn=null,n&&!m){let e=ze({diagnostic:n,...r===void 0?{onSend:()=>void ct(cn,t.turn,{initialReasons:[`stuck`],initialNote:We(n)})}:{}});e&&L.appendChild(e)}Zt(),de.record({id:nn,screen:`acidMode`,effectId:g,effectName:`Acid Mode`,turns:rn,errored:l!==void 0,lastError:l,outcome:u,messages:X})}}async function hn(e){E=e;let t=await Dt.compile(e);if(m||(sn??=o(`web-acid`,{source:e,ok:t.ok,diagnostics:t.diagnostics,origin:`agent`,...t.compilerUnavailable===void 0?{}:{unavailable:!0},provider:on,conversation:()=>Z})),!t.ok&&t.compilerUnavailable!==void 0)return Rt=!0,u(t.compilerUnavailable);if(Rt=!1,!t.ok){let e=t.diagnostics[0];return C=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(m){let e=await Sn(t.bytecode,t.uniforms);if(e!==null)return R(`think`,`🔁 Not quite right — trying again`),e}C=t.bytecode,jt=t.warnings??[],T=t.uniforms,Nt=e,await wn(t.bytecode,t.uniforms),Vt.setManifest(t.uniforms),p.autoBind(g,t.uniforms.filter(Le).map(e=>e.name)),m||Cn(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=``,i=c.client;if(i?.isConnected){let e=await yn(i,t.bytecode,t.uniforms);e===null&&(r=Be(vn)),n=e===null?`SENT: uploaded and now playing on your device`:e===Tt?`NOT CONFIRMED: the device didn't answer, so it may or may not be on the lights (don't say it's playing). The user was told how to try again`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else R(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${r}${ce(t.warnings)}`}function gn(e){let t=T.map(e=>({slot:e.slot,value:k.get(e.slot)??e.default})),n=xe(T,t,e),r=c.client,i=w!==null&&Mt===f.activeId(),a=be({demo:!1,connected:r?.isConnected??!1,runningEffectId:i?g:null,effectId:g,pushedCurrent:C!==null&&w===C});for(let e of n.changes)k.set(e.slot,e.to),Bt.get(e.slot)?.set(e.to),b?.setUniform(e.slot,e.to),r?.isConnected&&(a===`sent`||a===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return Ce(n,{preview:b!==null,device:a,midiBound:p.bindings(g)})}let _n=0,vn=[],Q=null;async function yn(e,t,n){let i=++_n;Q=null;let a=()=>{Q!==null&&!U&&h.dataset.state===`idle`&&q(`done`),Q=null,w=t,Mt=f.activeId();let r=n.map(e=>({slot:e.slot,value:k.get(e.slot)??e.default}));r.length>0&&e.setUniforms(r),R(`think`,`📤 Sent it to your lights`)};try{let n=await Xe(async()=>{let n=await r(e,t);return await e.submitEffect(g,t,!0),n});return oe(n),vn=n,a(),null}catch(t){if(Q=t instanceof se?`No answer from your lights`:`Not sent to your lights`,t instanceof se){let n=R(`think`,`⚠️ ${t.message}`);return t.late.then(()=>{n.remove(),i===_n&&c.client===e&&e.isConnected&&a()}),Tt}else R(`think`,`⚠️ Couldn't reach your device`);return wt(t)}}let bn=c.client?.isConnected??!1;function xn(){let e=c.client,t=e?.isConnected??!1,n=Ke({autoPush:!0,connected:t,wasConnected:bn,compiled:C,pushed:{fxb:w,device:Mt},device:f.activeId()});bn=t,n&&e&&C&&yn(e,C,T)}async function Sn(e,t){let r=[];if(_!==null&&y!==null){let i=null;try{i=await n.create(e);for(let e of t)i.setUniform(e.slot,e.default);x!==null&&i.setTopology(x),await Re(i,e,S);let a=_.leds.length;for(let e=0;e<=60;e++)i.tick(e/30,1/30,e,a),(e===1||e===20||e===40||e===60)&&r.push(i.shadeAll(y).slice())}catch{}finally{i?.dispose()}}let i=NaN;try{let{table:t,stored:n}=await Me.resolveTable();i=n?.origin===`calibrated`?Ne(e,[Je(t,Math.max(_?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{i=0}return bt({frames:r,budgetFraction:i,maxBudgetFraction:2})}async function Cn(e){try{if(await ae.get(g))await ae.save(g,e);else{let t=new Date().toISOString();await ae.createWithId({id:g,name:Ct,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function wn(e,t){if(b?.dispose(),b=await n.create(e),Ot=e,D){b.dispose(),b=null;return}for(let e of t)b.setUniform(e.slot,e.default);tn(t),x!==null&&b.setTopology(x),Nn(),Pt=performance.now(),Ft=0}function Tn(e=!1){if(b!==null&&v!==null&&_!==null&&y!==null){let e=(performance.now()-Pt)/1e3;b.tick(e,1/60,Ft++,_.leds.length),v.setLedColors(b.shadeAll(y))}return e?ke(O):O.toDataURL(`image/png`)}function En(){return Ie({uniforms:T,semantics:p.semantics(),bindings:p.bindings(g),midiEnabled:nt.enabled})}function Dn(e){let{applied:t,skipped:n}=qe(e,T);return p.replaceBindings(g,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function On(){if(C===null)return`Nothing compiles yet — author an effect first.`;let e=await Fe(_?_.leds.length:256);return Pe(Ne(C,e),{bytecode:C,source:E,warnings:jt})}async function kn(e){let t=C;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await Me.resolveTable(),{values:i,unknown:a}=Ze(e.uniforms,T),o=await Qe(et(c.client),{effectId:g,bytecode:t,alreadyRunning:w===t,seconds:e.seconds,uniforms:i,table:n,calibrated:r!==null,predict:e=>{let r=je({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return o.deployed&&(w=t,Mt=f.activeId()),a.length>0?`${o.text}\n(Ignored unknown uniforms: ${a.join(`, `)}.)`:o.text}function An(e,t){v?.setMesh(null),_=e,y=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;y[t*3]=n[0],y[t*3+1]=n[1],y[t*3+2]=n[2]}v===null?(v=new re(O,e),v.showStats=!1,v.setLedColors(new Uint8Array(e.leds.length*3)),v.start()):(v.update(e),v.setLedColors(new Uint8Array(e.leds.length*3))),jn(e,t)}async function jn(e,t){let n=++At,r=t;r===void 0&&(r=await i(e).catch(()=>void 0)),!(n!==At||D||_!==e)&&(x=pe(e,r),b?.setTopology(x))}function Mn(e){Lt=requestAnimationFrame(Mn);let t=It===0?16:Math.min(100,e-It);if(It=e,b===null||v===null||_===null||y===null)return;let n=(e-Pt)/1e3;b.tick(n,t/1e3,Ft++,_.leds.length),v.setLedColors(b.shadeAll(y))}let $=!1;function Nn(){let e=b,t=S;e&&Ot&&(kt=Re(e,Ot,t,()=>b===e&&S===t))}function Pn(e){S=e,Nn()}let Fn=null;async function In(){let t=c.client;if(!(!t?.isConnected||t===Fn)){Fn=t;try{let n=null,r=null;if(m)n=await st.ensureLocal(t);else{let e=await st.probe(t);e.kind===`saved`?n=e.local.id:e.kind===`unsaved`&&e.bundle?.map&&(r={map:e.bundle.map,name:ot(e.info)},e.bundle.topology&&(r.topology=e.bundle.topology))}if(r){if(D||c.client!==t)return;An(r.map,r.topology),v?.setMesh(null),$=!0,Pn({map:r.map,topology:r.topology??null,source:{kind:`device`,name:r.name}});return}let i=n?await e.get(n):void 0;if(D||c.client!==t||!i)return;An(i.map,i.topology),v?.setMesh(i.mesh??null),$=!0,Pn({map:i.map,topology:i.topology??null,groups:i.groups??null,source:{kind:`device`,name:i.name}})}catch{}}}async function Ln(){let t=e=>{let t=e===`grid`?he(`grid`,{count:240,seed:31,jitterFrac:.04}):he(`tree`,{count:160,seed:3,jitterFrac:.06});An(t),Pn({map:t,source:{kind:`sample`}})};if(m){t(`grid`),In();return}try{let n=c.selectedMapId??(await e.list({sort:`updated`}))[0]?.id??null,r=n?await e.get(n):void 0;if(D)return;r&&!$?(An(r.map,r.topology),v?.setMesh(r.mesh??null),Pn({map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`library`,name:r.name,deviceConnected:Ve()}})):!r&&!$&&t(`tree`)}catch{!D&&!$&&t(`tree`)}In()}let Rn=null,zn=Dt.onStatus(e=>{if(D)return;let t=e.phase===`downloading`?null:le(e);t&&(Rn?.isConnected?Rn.textContent=t:Rn=R(`think`,t)),e.phase===`ready`&&(Rn=null),e.phase===`ready`&&e.recovered&&Rt&&E&&(Rt=!1,hn(E))});return{el:h,onMount:()=>{Dt.warm(),Ln(),Lt=requestAnimationFrame(Mn),Vt.attach(),rt(it()),un=at(e=>mn(e)),I.hidden=s(),!m&&!s()&&R(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{D=!0,un?.(),N?.dispose?.(),K!==void 0&&clearTimeout(K),cancelAnimationFrame(Lt),Wt(),zn(),Vt.detach(),W?.stop(),b?.dispose(),v?.stop(),Dt.dispose(),_e(`Left Acid Mode`)}}}export{Et as AcidModeScreen};