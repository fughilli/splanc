import{Cl as e,Dl as t,El as n,Ft as r,Gt as i,Hc as a,Jt as o,K as ee,Lc as te,Ll as ne,Mc as re,Nc as s,Oc as c,Ol as ie,Qa as l,Ut as ae,Vt as u,Wt as oe,hn as se,io as ce,n as le,r as ue,ut as de,wl as fe,wr as d,xn as pe,y as me,yn as he,zt as ge}from"./app-startup-kEU9_s3u.js";import{a as _e,c as ve,d as ye,f as be,i as xe,l as Se,r as Ce,s as we,t as Te}from"./generate-BBJA9fGy.js";import{a as Ee,i as De,r as Oe,t as ke}from"./demo-8-lQFpSx.js";import{a as Ae}from"./costModel-DbZb_VXY.js";import{s as je}from"./costTableStore-CibNZBCL.js";import{C as Me,S as Ne,_ as Pe,b as Fe,f as Ie,g as Le,h as Re,i as ze,l as Be,n as Ve,p as He,r as Ue,t as We,v as Ge,x as Ke}from"./voice-BArj4VMM.js";import{a as qe,i as Je,n as Ye,o as Xe,r as Ze,t as Qe}from"./devicePerf-Di546KbF.js";import{d as $e,t as f}from"./midiStore-C1glRwwz.js";import{t as et}from"./remoteChat-D9gMi0vV.js";import{a as tt,o as nt}from"./deviceMapCard-Bdl0_Wm5.js";import{n as rt,r as it}from"./agentFeedbackSheet-Both2kg2.js";var at=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,ot=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,st=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,ct=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],lt={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:st};function ut(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var dt=6e4;function ft(e){return e.startsWith(`Compiled OK`)}var pt=!1;function mt(){if(pt||typeof document>`u`)return;pt=!0;let e=document.createElement(`style`);e.textContent=p,document.head.appendChild(e)}var p=`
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
`;function m(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function ht(e){return m(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var gt=null;function _t(){try{return gt?.()??null}catch{return null}}var h=`acid-mode`,vt=`Acid Mode`;function yt(e){return e instanceof Error?e.message:String(e)}var bt=`unanswered`;function xt(st,pt={}){mt();let p=pt.play===!0,m=document.createElement(`div`);m.className=p?`screen screen--acid acid--play`:`screen screen--acid`,m.setAttribute(`data-keyboard-surface`,``),m.dataset.state=`idle`;let gt=Ee(ke,{timeoutMs:dt,...p?{maxTokens:lt.maxTokens}:{}}),xt=()=>ne()?void 0:gt,St=new de,g=null,_=null,v=null,y=null,b=null,Ct=0,x=null,wt=[],S=null,Tt=null,C=[],w=``,Et=``,Dt=0,Ot=0,kt=0,At=0,T=!1,jt=!1,E=document.createElement(`canvas`);E.className=`acid-canvas`;let Mt=document.createElement(`div`);Mt.className=`acid-scrim`;let D=new Map,Nt=new Map,Pt=new Pe(e=>{D.set(e.slot,e.value),y?.setUniform(e.slot,e.value);let t=d.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});Pt.setEffect(h);let O=document.createElement(`div`);O.className=`acid-overlay`;let k=document.createElement(`div`);k.className=`acid-top`;let Ft=c();Ft.el.classList.add(`acid-pill`);let A=document.createElement(`button`);A.type=`button`,A.className=`acid-exit`,A.textContent=p?`← Back to the show`:`I'm good ✕`,A.addEventListener(`click`,()=>st.back()),k.append(Ft.el);let j=null;p&&(j=_t(),j&&(j.el.classList.add(`acid-kiosk`),k.append(j.el))),k.append(A);let It=()=>{let e=d.status;Ft.set(e.state,e.text)},Lt=d.subscribe(()=>{It(),T||fn(),Q||Tn()});It();let Rt=document.createElement(`h1`);Rt.className=`acid-title`,Rt.textContent=p?`🎤 Acid Mode`:`Acid Mode`;let zt=document.createElement(`p`);zt.className=`acid-sub`,zt.textContent=p?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Bt=document.createElement(`div`);if(Bt.className=`acid-examples`,p)for(let e of ct){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void X(e)),Bt.appendChild(t)}let M=document.createElement(`div`);M.className=`acid-busy`,M.hidden=!0;let Vt=document.createElement(`p`);Vt.textContent=p?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let N=document.createElement(`button`);N.type=`button`,N.className=`acid-busy-btn`,N.textContent=p?`Back to the effects`:`AI settings`,N.addEventListener(`click`,()=>{p?st.back():location.hash=`#/settings/ai`}),M.append(Vt,N);let P=document.createElement(`details`);P.className=`acid-free-note`;let Ht=document.createElement(`summary`);Ht.textContent=`Free AI · shared & limited`;let Ut=document.createElement(`p`);Ut.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,P.append(Ht,Ut);let F=document.createElement(`div`);F.className=`acid-feed`;function Wt(){F.scrollTop=F.scrollHeight}function I(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,F.appendChild(n),Wt(),n}let L=null,Gt=!1;function Kt(e){e===`Thinking…`&&Gt||(e!==`Thinking…`&&(Gt=!0),L===null&&(L=document.createElement(`div`),L.className=`acid-msg acid-msg--think acid-live`),L.textContent=e,F.appendChild(L),Wt())}function qt(){Gt=!1,L!==null&&(L.remove(),L=null)}let R=document.createElement(`div`);R.className=`acid-colors`,R.hidden=!0;function Jt(e){D.clear(),Nt.clear();let t=e.filter(e=>e.ui.kind===`color`);R.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=ee({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{D.set(e.slot,t),y?.setUniform(e.slot,t);let n=d.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});Nt.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),R.hidden=t.length===0}let z=document.createElement(`button`);z.type=`button`,z.className=`acid-mic`,z.setAttribute(`aria-label`,`Hold to talk`),z.appendChild(te(`mic`));let B=document.createElement(`div`);B.className=`acid-mic-hint`,B.textContent=`Tap to talk`;let V=!1,H=null,U=null,W;function G(e,t){m.dataset.state=e,W!==void 0&&clearTimeout(W),z.classList.toggle(`acid-mic--listening`,e===`listening`),z.classList.toggle(`acid-mic--thinking`,e===`thinking`),z.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),B.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(W=setTimeout(()=>G(`idle`),8e3))}Ve()&&(H=We({onPartial:e=>{B.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){U=null,X(t);return}U===null?G(`idle`,`Didn't hear anything — tap and talk`):G(`idle`,U)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(U=`Mic is blocked — type it below instead`,K.style.display=``):U=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,G(`idle`,U??void 0)}}),z.addEventListener(`click`,()=>{V||(H.listening?H.stop():(U=null,G(`listening`),H.start()))}));let K=document.createElement(`form`);K.className=`acid-fallback`;let q=document.createElement(`input`);q.type=`text`,q.placeholder=`…or type what you want here`,K.appendChild(q),K.addEventListener(`submit`,e=>{e.preventDefault();let t=q.value.trim();t&&!V&&(q.value=``,X(t))}),Ve()?K.style.display=`none`:(z.style.display=`none`,B.textContent=p?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),O.append(k,Rt,zt),p&&O.append(Bt),O.append(F,R,M,z,B,K,P),m.append(E,Mt,O);let J=[],Yt=ue(),Xt=0,Zt=new e,Y=[],Qt=null,$t=null,en={surface:`web-acid`,history:Zt,conversation:()=>Y,client:()=>d.client};function tn(e,t){let n=it(()=>{rt(en,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let nn=null,rn=null;function an(){rn?.remove(),rn=null}function on(){an();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{V||(an(),X(`Continue`,{resume:!0}))}),F.appendChild(e),Wt(),rn=e}async function X(e,r={}){if(V)return;let i=xt();P.hidden=i===void 0,M.hidden=!0,an(),Z=null,I(`you`,e);let a=p?Et:w,o=xe({source:a||`(no effect yet)`,compileSummary:p?a?`OK (playing now)`:`nothing playing yet`:x?`OK — ${C.length} uniforms, ${x.length} bytes`:`nothing compiled yet`});p&&ut(J,7);let ee=J.length,te=r.resume===!0&&!p&&_e(J),ne=p?Q?`\n\nPreview: the fixture's real layout (${g?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;we(J,te?Te:`${o}${ne}\n\nUser (spoken): ${e}`),V=!0,z.disabled=!0,G(`thinking`),Xt+=1;let s,c,l=Et,ae=new fe({turn:Xt,ask:e,sourceBefore:w});Y.push({role:`user`,text:e});let u=null;Kt(`Thinking`);let oe;if(!p)try{let{table:e,stored:t}=await je.resolveTable();oe=Xe(e,t!==null)}catch{oe=void 0}try{let e=await ve(J,{onThinking:()=>Kt(`Thinking…`),onStatus:e=>Kt(e),onToolUse:e=>{qt(),I(`think`,me(e))},onSetScript:e=>sn(e),onPrompt:e=>{Qt=e.provider,ae.onPrompt(e)},onTrace:e=>ae.onTrace(e),onCapturePreview:async()=>gn(i!==void 0),...p?{}:{onListMidi:async()=>_n(),onSetMidiMapping:async e=>vn(e),onEstimatePerformance:async()=>yn()},...i===void 0&&!p?{onSetLiveUniforms:async e=>cn(e)}:{},...i===void 0&&Qe(Ze(d.client))?{onMeasureOnDevice:async e=>bn(e)}:{},...i===void 0?{onFileBug:t({surface:`web-acid`,source:()=>w,client:()=>d.client,ai:n,confirm:e=>re({...ie(e),trippy:!0})})}:{}},oe,p?ot:at,i,{...p?{...lt,finishAfterScript:ft}:{},...await Ie($)});qt(),c=e.outcome;let r=e.text;p&&Et===l?(I(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),G(`idle`),e.outcome===`exhausted`&&(J.length=Math.min(J.length,ee))):e.outcome===`exhausted`?(p?(J.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),I(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(u=I(`agent`,Ce(e)),on()),G(`idle`,`Stopped before finishing`)):(u=I(`agent`,r||`Done.`),Z===null?G(`done`):G(`idle`,Z))}catch(e){qt(),s=yt(e),c=`error`,p&&(J.length=Math.min(J.length,ee)),De(e)?(M.hidden=!1,G(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(u=I(`agent`,p?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${s}`),G(`idle`),!p&&_e(J)&&on())}finally{V=!1,z.disabled=!1;let e=u?.textContent??``;for(Y.push({role:`assistant`,text:e});Y.length>40;)Y.shift();let t=ae.finish({reply:e,outcome:c??`complete`,error:s,sourceAfter:w});Zt.push(t),u&&!p&&i===void 0&&tn(u,t.turn);let n=$t;if($t=null,n&&!p){let e=ze({diagnostic:n,...i===void 0?{onSend:()=>void rt(en,t.turn,{initialReasons:[`stuck`],initialNote:Ue(n)})}:{}});e&&F.appendChild(e)}Wt(),le.record({id:Yt,screen:`acidMode`,effectId:h,effectName:`Acid Mode`,turns:Xt,errored:s!==void 0,lastError:s,outcome:c,messages:J})}}async function sn(e){w=e;let t=await St.compile(e);if(p||($t??=a(`web-acid`,{source:e,ok:t.ok,diagnostics:t.diagnostics,origin:`agent`,...t.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Qt,conversation:()=>Y})),!t.ok&&t.compilerUnavailable!==void 0)return jt=!0,i(t.compilerUnavailable);if(jt=!1,!t.ok){let e=t.diagnostics[0];return x=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(p){let e=await pn(t.bytecode,t.uniforms);if(e!==null)return I(`think`,`🔁 Not quite right — trying again`),e}x=t.bytecode,wt=t.warnings??[],C=t.uniforms,Et=e,await hn(t.bytecode,t.uniforms),Pt.setManifest(t.uniforms),f.autoBind(h,t.uniforms.filter(Ge).map(e=>e.name)),p||mn(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=d.client;if(r?.isConnected){let e=await un(r,t.bytecode,t.uniforms);n=e===null?`SENT: uploaded and now playing on your device`:e===bt?`NOT CONFIRMED: the device didn't answer, so it may or may not be on the lights (don't say it's playing). The user was told how to try again`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else I(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${ae(t.warnings)}`}function cn(e){let t=C.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default})),n=be(C,t,e),r=d.client,i=S!==null&&Tt===l.activeId(),a=ye({demo:!1,connected:r?.isConnected??!1,runningEffectId:i?h:null,effectId:h,pushedCurrent:x!==null&&S===x});for(let e of n.changes)D.set(e.slot,e.to),Nt.get(e.slot)?.set(e.to),y?.setUniform(e.slot,e.to),r?.isConnected&&(a===`sent`||a===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return Se(n,{preview:y!==null,device:a,midiBound:f.bindings(h)})}let ln=0,Z=null;async function un(e,t,n){let r=++ln;Z=null;let i=()=>{Z!==null&&!V&&m.dataset.state===`idle`&&G(`done`),Z=null,S=t,Tt=l.activeId();let r=n.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default}));r.length>0&&e.setUniforms(r),I(`think`,`📤 Sent it to your lights`)};try{return await qe(()=>e.submitEffect(h,t,!0)),i(),null}catch(t){if(Z=t instanceof ce?`No answer from your lights`:`Not sent to your lights`,t instanceof ce){let n=I(`think`,`⚠️ ${t.message}`);return t.late.then(()=>{n.remove(),r===ln&&d.client===e&&e.isConnected&&i()}),bt}else I(`think`,`⚠️ Couldn't reach your device`);return yt(t)}}let dn=d.client?.isConnected??!1;function fn(){let e=d.client,t=e?.isConnected??!1,n=Be({autoPush:!0,connected:t,wasConnected:dn,compiled:x,pushed:{fxb:S,device:Tt},device:l.activeId()});dn=t,n&&e&&x&&un(e,x,C)}async function pn(e,t){let n=[];if(g!==null&&v!==null){let r=null;try{r=await ge.create(e);for(let e of t)r.setUniform(e.slot,e.default);b!==null&&r.setTopology(b);let i=g.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(v).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await je.resolveTable();r=n?.origin===`calibrated`?Ke(e,[Ne(t,Math.max(g?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return ht({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function mn(e){try{if(await se.get(h))await se.save(h,e);else{let t=new Date().toISOString();await se.createWithId({id:h,name:vt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function hn(e,t){if(y?.dispose(),y=await ge.create(e),T){y.dispose(),y=null;return}for(let e of t)y.setUniform(e.slot,e.default);Jt(t),b!==null&&y.setTopology(b),Dt=performance.now(),Ot=0}function gn(e=!1){if(y!==null&&_!==null&&g!==null&&v!==null){let e=(performance.now()-Dt)/1e3;y.tick(e,1/60,Ot++,g.leds.length),_.setLedColors(y.shadeAll(v))}return e?Oe(E):E.toDataURL(`image/png`)}function _n(){return $e.enable().catch(()=>void 0),Re({uniforms:C,semantics:f.semantics(),bindings:f.bindings(h),midiEnabled:$e.enabled})}function vn(e){let{applied:t,skipped:n}=Le(e,C);return f.replaceBindings(h,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function yn(){if(x===null)return`Nothing compiles yet — author an effect first.`;let e=await Me(g?g.leds.length:256);return Fe(Ke(x,e),{bytecode:x,source:w,warnings:wt})}async function bn(e){let t=x;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await je.resolveTable(),{values:i,unknown:a}=Je(e.uniforms,C),o=await Ye(Ze(d.client),{effectId:h,bytecode:t,alreadyRunning:S===t,seconds:e.seconds,uniforms:i,table:n,calibrated:r!==null,predict:e=>{let r=Ae({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return o.deployed&&(S=t,Tt=l.activeId()),a.length>0?`${o.text}\n(Ignored unknown uniforms: ${a.join(`, `)}.)`:o.text}function xn(e,t){_?.setMesh(null),g=e,v=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;v[t*3]=n[0],v[t*3+1]=n[1],v[t*3+2]=n[2]}_===null?(_=new pe(E,e),_.showStats=!1,_.setLedColors(new Uint8Array(e.leds.length*3)),_.start()):(_.update(e),_.setLedColors(new Uint8Array(e.leds.length*3))),Sn(e,t)}async function Sn(e,t){let n=++Ct,i=t;i===void 0&&(i=await r(e).catch(()=>void 0)),!(n!==Ct||T||g!==e)&&(b=u(e,i),y?.setTopology(b))}function Cn(e){At=requestAnimationFrame(Cn);let t=kt===0?16:Math.min(100,e-kt);if(kt=e,y===null||_===null||g===null||v===null)return;let n=(e-Dt)/1e3;y.tick(n,t/1e3,Ot++,g.leds.length),_.setLedColors(y.shadeAll(v))}let Q=!1,$=null,wn=null;async function Tn(){let e=d.client;if(!(!e?.isConnected||e===wn)){wn=e;try{let t=null,n=null;if(p)t=await nt.ensureLocal(e);else{let r=await nt.probe(e);r.kind===`saved`?t=r.local.id:r.kind===`unsaved`&&r.bundle?.map&&(n={map:r.bundle.map,name:tt(r.info)},r.bundle.topology&&(n.topology=r.bundle.topology))}if(n){if(T||d.client!==e)return;xn(n.map,n.topology),_?.setMesh(null),Q=!0,$={map:n.map,topology:n.topology??null,source:{kind:`device`,name:n.name}};return}let r=t?await he.get(t):void 0;if(T||d.client!==e||!r)return;xn(r.map,r.topology),_?.setMesh(r.mesh??null),Q=!0,$={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`device`,name:r.name}}}catch{}}}async function En(){let e=e=>{let t=e===`grid`?o(`grid`,{count:240,seed:31,jitterFrac:.04}):o(`tree`,{count:160,seed:3,jitterFrac:.06});xn(t),$={map:t,source:{kind:`sample`}}};if(p){e(`grid`),Tn();return}try{let t=d.selectedMapId??(await he.list({sort:`updated`}))[0]?.id??null,n=t?await he.get(t):void 0;if(T)return;n&&!Q?(xn(n.map,n.topology),_?.setMesh(n.mesh??null),$={map:n.map,topology:n.topology??null,groups:n.groups??null,source:{kind:`library`,name:n.name,deviceConnected:He()}}):!n&&!Q&&e(`tree`)}catch{!T&&!Q&&e(`tree`)}Tn()}let Dn=null,On=St.onStatus(e=>{if(T)return;let t=e.phase===`downloading`?null:oe(e);t&&(Dn?.isConnected?Dn.textContent=t:Dn=I(`think`,t)),e.phase===`ready`&&(Dn=null),e.phase===`ready`&&e.recovered&&jt&&w&&(jt=!1,sn(w))});return{el:m,onMount:()=>{St.warm(),En(),At=requestAnimationFrame(Cn),Pt.attach(),nn=et(e=>X(e)),P.hidden=ne(),!p&&!ne()&&I(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{T=!0,nn?.(),j?.dispose?.(),W!==void 0&&clearTimeout(W),cancelAnimationFrame(At),Lt(),On(),Pt.detach(),H?.stop(),y?.dispose(),_?.stop(),St.dispose(),s(`Left Acid Mode`)}}}export{xt as AcidModeScreen};