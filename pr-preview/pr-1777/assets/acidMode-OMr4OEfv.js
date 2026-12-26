import{$n as e,At as t,Cc as n,Ci as r,Dc as i,Ec as a,Lc as o,Lt as s,Mt as c,Ns as ee,Nt as te,Oc as ne,Ot as re,Ps as l,Pt as u,Rs as ie,Us as ae,cn as d,dt as oe,in as se,ks as ce,n as le,q as ue,r as de,un as fe,wc as pe,wt as me,y as he}from"./app-startup-B1RXq2pc.js";import{a as ge,c as _e,d as ve,f as ye,i as be,l as xe,r as Se,s as Ce,t as we}from"./generate-DuaRwhDT.js";import{a as Te,i as Ee,r as De,t as Oe}from"./demo-DcgQpQSB.js";import{a as ke}from"./costModel-DbZb_VXY.js";import{s as Ae}from"./costTableStore-CibNZBCL.js";import{C as je,S as Me,_ as Ne,b as Pe,f as Fe,g as Ie,h as Le,i as Re,l as ze,n as Be,p as Ve,r as He,t as Ue,v as We,x as Ge}from"./voice-CNFf_c8E.js";import{a as Ke,i as qe,n as Je,o as Ye,r as Xe,t as Ze}from"./devicePerf-Di546KbF.js";import{d as Qe,t as f}from"./midiStore-DCT43li1.js";import{t as $e}from"./remoteChat-jQJArRyd.js";import{a as et,o as tt}from"./deviceMapCard-C1uAylsB.js";import{n as nt,r as rt}from"./agentFeedbackSheet-DSjDzJkg.js";var it=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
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
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,ot=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,st=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],ct={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:ot};function lt(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var ut=6e4;function dt(e){return e.startsWith(`Compiled OK`)}var ft=!1;function pt(){if(ft||typeof document>`u`)return;ft=!0;let e=document.createElement(`style`);e.textContent=p,document.head.appendChild(e)}var p=`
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
`;function m(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function mt(e){return m(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var ht=null;function gt(){try{return ht?.()??null}catch{return null}}var h=`acid-mode`,_t=`Acid Mode`;function vt(e){return e instanceof Error?e.message:String(e)}function yt(ot,ft={}){pt();let p=ft.play===!0,m=document.createElement(`div`);m.className=p?`screen screen--acid acid--play`:`screen screen--acid`,m.setAttribute(`data-keyboard-surface`,``),m.dataset.state=`idle`;let ht=Te(Oe,{timeoutMs:ut,...p?{maxTokens:ct.maxTokens}:{}}),yt=()=>o()?void 0:ht,bt=new oe,g=null,_=null,v=null,y=null,b=null,xt=0,x=null,St=[],S=null,C=null,w=[],T=``,Ct=``,wt=0,Tt=0,Et=0,Dt=0,E=!1,Ot=!1,D=document.createElement(`canvas`);D.className=`acid-canvas`;let kt=document.createElement(`div`);kt.className=`acid-scrim`;let O=new Map,At=new Map,jt=new Ne(t=>{O.set(t.slot,t.value),y?.setUniform(t.slot,t.value);let n=e.client;n?.isConnected&&n.live.setUniform(t.slot,t.value)});jt.setEffect(h);let k=document.createElement(`div`);k.className=`acid-overlay`;let A=document.createElement(`div`);A.className=`acid-top`;let Mt=ce();Mt.el.classList.add(`acid-pill`);let j=document.createElement(`button`);j.type=`button`,j.className=`acid-exit`,j.textContent=p?`← Back to the show`:`I'm good ✕`,j.addEventListener(`click`,()=>ot.back()),A.append(Mt.el);let M=null;p&&(M=gt(),M&&(M.el.classList.add(`acid-kiosk`),A.append(M.el))),A.append(j);let Nt=()=>{let t=e.status;Mt.set(t.state,t.text)},Pt=e.subscribe(()=>{Nt(),E||cn(),Q||xn()});Nt();let Ft=document.createElement(`h1`);Ft.className=`acid-title`,Ft.textContent=p?`🎤 Acid Mode`:`Acid Mode`;let It=document.createElement(`p`);It.className=`acid-sub`,It.textContent=p?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Lt=document.createElement(`div`);if(Lt.className=`acid-examples`,p)for(let e of st){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Z(e)),Lt.appendChild(t)}let N=document.createElement(`div`);N.className=`acid-busy`,N.hidden=!0;let Rt=document.createElement(`p`);Rt.textContent=p?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let P=document.createElement(`button`);P.type=`button`,P.className=`acid-busy-btn`,P.textContent=p?`Back to the effects`:`AI settings`,P.addEventListener(`click`,()=>{p?ot.back():location.hash=`#/settings/ai`}),N.append(Rt,P);let F=document.createElement(`details`);F.className=`acid-free-note`;let zt=document.createElement(`summary`);zt.textContent=`Free AI · shared & limited`;let Bt=document.createElement(`p`);Bt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,F.append(zt,Bt);let I=document.createElement(`div`);I.className=`acid-feed`;function Vt(){I.scrollTop=I.scrollHeight}function L(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,I.appendChild(n),Vt(),n}let R=null,Ht=!1;function Ut(e){e===`Thinking…`&&Ht||(e!==`Thinking…`&&(Ht=!0),R===null&&(R=document.createElement(`div`),R.className=`acid-msg acid-msg--think acid-live`),R.textContent=e,I.appendChild(R),Vt())}function Wt(){Ht=!1,R!==null&&(R.remove(),R=null)}let z=document.createElement(`div`);z.className=`acid-colors`,z.hidden=!0;function Gt(t){O.clear(),At.clear();let n=t.filter(e=>e.ui.kind===`color`);z.replaceChildren(...n.map(t=>{let n=document.createElement(`label`);n.className=`acid-color`;let r=ue({value:t.default,alpha:t.width>=4,title:t.name.replace(/_/g,` `),onInput:n=>{O.set(t.slot,n),y?.setUniform(t.slot,n);let r=e.client;r?.isConnected&&r.live.setUniform(t.slot,n)}});At.set(t.slot,r);let i=document.createElement(`span`);return i.textContent=t.name.replace(/_/g,` `),n.append(r.el,i),n})),z.hidden=n.length===0}let B=document.createElement(`button`);B.type=`button`,B.className=`acid-mic`,B.setAttribute(`aria-label`,`Hold to talk`),B.appendChild(ie(`mic`));let V=document.createElement(`div`);V.className=`acid-mic-hint`,V.textContent=`Tap to talk`;let H=!1,U=null,W=null,G;function K(e,t){m.dataset.state=e,G!==void 0&&clearTimeout(G),B.classList.toggle(`acid-mic--listening`,e===`listening`),B.classList.toggle(`acid-mic--thinking`,e===`thinking`),B.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),V.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(G=setTimeout(()=>K(`idle`),8e3))}Be()&&(U=Ue({onPartial:e=>{V.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){W=null,Z(t);return}W===null?K(`idle`,`Didn't hear anything — tap and talk`):K(`idle`,W)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(W=`Mic is blocked — type it below instead`,q.style.display=``):W=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,K(`idle`,W??void 0)}}),B.addEventListener(`click`,()=>{H||(U.listening?U.stop():(W=null,K(`listening`),U.start()))}));let q=document.createElement(`form`);q.className=`acid-fallback`;let J=document.createElement(`input`);J.type=`text`,J.placeholder=`…or type what you want here`,q.appendChild(J),q.addEventListener(`submit`,e=>{e.preventDefault();let t=J.value.trim();t&&!H&&(J.value=``,Z(t))}),Be()?q.style.display=`none`:(B.style.display=`none`,V.textContent=p?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),k.append(A,Ft,It),p&&k.append(Lt),k.append(I,z,N,B,V,q,F),m.append(D,kt,k);let Y=[],Kt=de(),qt=0,Jt=new n,X=[],Yt=null,Xt=null,Zt={surface:`web-acid`,history:Jt,conversation:()=>X,client:()=>e.client};function Qt(e,t){let n=rt(()=>{nt(Zt,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let $t=null,en=null;function tn(){en?.remove(),en=null}function nn(){tn();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{H||(tn(),Z(`Continue`,{resume:!0}))}),I.appendChild(e),Vt(),en=e}async function Z(t,n={}){if(H)return;let r=yt();F.hidden=r===void 0,N.hidden=!0,tn(),L(`you`,t);let o=p?Ct:T,s=be({source:o||`(no effect yet)`,compileSummary:p?o?`OK (playing now)`:`nothing playing yet`:x?`OK — ${w.length} uniforms, ${x.length} bytes`:`nothing compiled yet`});p&&lt(Y,7);let c=Y.length,te=n.resume===!0&&!p&&ge(Y),re=p?Q?`\n\nPreview: the fixture's real layout (${g?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Ce(Y,te?we:`${s}${re}\n\nUser (spoken): ${t}`),H=!0,B.disabled=!0,K(`thinking`),qt+=1;let l,u,ie=Ct,ae=new pe({turn:qt,ask:t,sourceBefore:T});X.push({role:`user`,text:t});let d=null;Ut(`Thinking`);let oe;if(!p)try{let{table:e,stored:t}=await Ae.resolveTable();oe=Ye(e,t!==null)}catch{oe=void 0}try{let t=await _e(Y,{onThinking:()=>Ut(`Thinking…`),onStatus:e=>Ut(e),onToolUse:e=>{Wt(),L(`think`,he(e))},onSetScript:e=>rn(e),onPrompt:e=>{Yt=e.provider,ae.onPrompt(e)},onTrace:e=>ae.onTrace(e),onCapturePreview:async()=>fn(r!==void 0),...p?{}:{onListMidi:async()=>pn(),onSetMidiMapping:async e=>mn(e),onEstimatePerformance:async()=>hn()},...r===void 0&&!p?{onSetLiveUniforms:async e=>an(e)}:{},...r===void 0&&Ze(Xe(e.client))?{onMeasureOnDevice:async e=>gn(e)}:{},...r===void 0?{onFileBug:i({surface:`web-acid`,source:()=>T,client:()=>e.client,ai:a,confirm:e=>ee({...ne(e),trippy:!0})})}:{}},oe,p?at:it,r,{...p?{...ct,finishAfterScript:dt}:{},...await Fe($)});Wt(),u=t.outcome;let n=t.text;p&&Ct===ie?(L(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),K(`idle`),t.outcome===`exhausted`&&(Y.length=Math.min(Y.length,c))):t.outcome===`exhausted`?(p?(Y.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),L(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(d=L(`agent`,Se(t)),nn()),K(`idle`,`Stopped before finishing`)):(d=L(`agent`,n||`Done.`),K(`done`))}catch(e){Wt(),l=vt(e),u=`error`,p&&(Y.length=Math.min(Y.length,c)),Ee(e)?(N.hidden=!1,K(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(d=L(`agent`,p?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${l}`),K(`idle`),!p&&ge(Y)&&nn())}finally{H=!1,B.disabled=!1;let e=d?.textContent??``;for(X.push({role:`assistant`,text:e});X.length>40;)X.shift();let t=ae.finish({reply:e,outcome:u??`complete`,error:l,sourceAfter:T});Jt.push(t),d&&!p&&r===void 0&&Qt(d,t.turn);let n=Xt;if(Xt=null,n&&!p){let e=Re({diagnostic:n,...r===void 0?{onSend:()=>void nt(Zt,t.turn,{initialReasons:[`stuck`],initialNote:He(n)})}:{}});e&&I.appendChild(e)}Vt(),le.record({id:Kt,screen:`acidMode`,effectId:h,effectName:`Acid Mode`,turns:qt,errored:l!==void 0,lastError:l,outcome:u,messages:Y})}}async function rn(t){T=t;let n=await bt.compile(t);if(p||(Xt??=ae(`web-acid`,{source:t,ok:n.ok,diagnostics:n.diagnostics,origin:`agent`,...n.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Yt,conversation:()=>X})),!n.ok&&n.compilerUnavailable!==void 0)return Ot=!0,u(n.compilerUnavailable);if(Ot=!1,!n.ok){let e=n.diagnostics[0];return x=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(p){let e=await ln(n.bytecode,n.uniforms);if(e!==null)return L(`think`,`🔁 Not quite right — trying again`),e}x=n.bytecode,St=n.warnings??[],w=n.uniforms,Ct=t,await dn(n.bytecode,n.uniforms),jt.setManifest(n.uniforms),f.autoBind(h,n.uniforms.filter(We).map(e=>e.name)),p||un(t);let r=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,i=e.client;if(i?.isConnected){let e=await on(i,n.bytecode,n.uniforms);r=e===null?`SENT: uploaded and now playing on your device`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else L(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${n.uniforms.length} uniforms, ${n.bytecode.length} bytes; ${r}.${c(n.warnings)}`}function an(t){let n=w.map(e=>({slot:e.slot,value:O.get(e.slot)??e.default})),i=ye(w,n,t),a=e.client,o=S!==null&&C===r.activeId(),s=ve({demo:!1,connected:a?.isConnected??!1,runningEffectId:o?h:null,effectId:h,pushedCurrent:x!==null&&S===x});for(let e of i.changes)O.set(e.slot,e.to),At.get(e.slot)?.set(e.to),y?.setUniform(e.slot,e.to),a?.isConnected&&(s===`sent`||s===`sent-maybe-stale`)&&a.live.setUniform(e.slot,e.to);return xe(i,{preview:y!==null,device:s,midiBound:f.bindings(h)})}async function on(e,t,n){try{await Ke(()=>e.submitEffect(h,t,!0)),S=t,C=r.activeId();let i=n.map(e=>({slot:e.slot,value:O.get(e.slot)??e.default}));return i.length>0&&e.setUniforms(i),L(`think`,`📤 Sent it to your lights`),null}catch(e){return L(`think`,`⚠️ Couldn't reach your device`),vt(e)}}let sn=e.client?.isConnected??!1;function cn(){let t=e.client,n=t?.isConnected??!1,i=ze({autoPush:!0,connected:n,wasConnected:sn,compiled:x,pushed:{fxb:S,device:C},device:r.activeId()});sn=n,i&&t&&x&&on(t,x,w)}async function ln(e,t){let n=[];if(g!==null&&v!==null){let r=null;try{r=await re.create(e);for(let e of t)r.setUniform(e.slot,e.default);b!==null&&r.setTopology(b);let i=g.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(v).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await Ae.resolveTable();r=n?.origin===`calibrated`?Ge(e,[Me(t,Math.max(g?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return mt({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function un(e){try{if(await se.get(h))await se.save(h,e);else{let t=new Date().toISOString();await se.createWithId({id:h,name:_t,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function dn(e,t){if(y?.dispose(),y=await re.create(e),E){y.dispose(),y=null;return}for(let e of t)y.setUniform(e.slot,e.default);Gt(t),b!==null&&y.setTopology(b),wt=performance.now(),Tt=0}function fn(e=!1){if(y!==null&&_!==null&&g!==null&&v!==null){let e=(performance.now()-wt)/1e3;y.tick(e,1/60,Tt++,g.leds.length),_.setLedColors(y.shadeAll(v))}return e?De(D):D.toDataURL(`image/png`)}function pn(){return Qe.enable().catch(()=>void 0),Le({uniforms:w,semantics:f.semantics(),bindings:f.bindings(h),midiEnabled:Qe.enabled})}function mn(e){let{applied:t,skipped:n}=Ie(e,w);return f.replaceBindings(h,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function hn(){if(x===null)return`Nothing compiles yet — author an effect first.`;let e=await je(g?g.leds.length:256);return Pe(Ge(x,e),{bytecode:x,source:T,warnings:St})}async function gn(t){let n=x;if(n===null)return`Nothing compiles yet — author an effect first.`;let{table:i,stored:a}=await Ae.resolveTable(),{values:o,unknown:s}=qe(t.uniforms,w),c=await Je(Xe(e.client),{effectId:h,bytecode:n,alreadyRunning:S===n,seconds:t.seconds,uniforms:o,table:i,calibrated:a!==null,predict:e=>{let t=ke({bytecode:n,ledCount:e,table:i});return{totalMs:t.totalMs,lowMs:t.errorBand.lowMs,highMs:t.errorBand.highMs}}});return c.deployed&&(S=n,C=r.activeId()),s.length>0?`${c.text}\n(Ignored unknown uniforms: ${s.join(`, `)}.)`:c.text}function _n(e,t){_?.setMesh(null),g=e,v=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;v[t*3]=n[0],v[t*3+1]=n[1],v[t*3+2]=n[2]}_===null?(_=new fe(D,e),_.showStats=!1,_.setLedColors(new Uint8Array(e.leds.length*3)),_.start()):(_.update(e),_.setLedColors(new Uint8Array(e.leds.length*3))),vn(e,t)}async function vn(e,n){let r=++xt,i=n;i===void 0&&(i=await me(e).catch(()=>void 0)),!(r!==xt||E||g!==e)&&(b=t(e,i),y?.setTopology(b))}function yn(e){Dt=requestAnimationFrame(yn);let t=Et===0?16:Math.min(100,e-Et);if(Et=e,y===null||_===null||g===null||v===null)return;let n=(e-wt)/1e3;y.tick(n,t/1e3,Tt++,g.leds.length),_.setLedColors(y.shadeAll(v))}let Q=!1,$=null,bn=null;async function xn(){let t=e.client;if(!(!t?.isConnected||t===bn)){bn=t;try{let n=null,r=null;if(p)n=await tt.ensureLocal(t);else{let e=await tt.probe(t);e.kind===`saved`?n=e.local.id:e.kind===`unsaved`&&e.bundle?.map&&(r={map:e.bundle.map,name:et(e.info)},e.bundle.topology&&(r.topology=e.bundle.topology))}if(r){if(E||e.client!==t)return;_n(r.map,r.topology),_?.setMesh(null),Q=!0,$={map:r.map,topology:r.topology??null,source:{kind:`device`,name:r.name}};return}let i=n?await d.get(n):void 0;if(E||e.client!==t||!i)return;_n(i.map,i.topology),_?.setMesh(i.mesh??null),Q=!0,$={map:i.map,topology:i.topology??null,groups:i.groups??null,source:{kind:`device`,name:i.name}}}catch{}}}async function Sn(){let t=e=>{let t=e===`grid`?s(`grid`,{count:240,seed:31,jitterFrac:.04}):s(`tree`,{count:160,seed:3,jitterFrac:.06});_n(t),$={map:t,source:{kind:`sample`}}};if(p){t(`grid`),xn();return}try{let n=e.selectedMapId??(await d.list({sort:`updated`}))[0]?.id??null,r=n?await d.get(n):void 0;if(E)return;r&&!Q?(_n(r.map,r.topology),_?.setMesh(r.mesh??null),$={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`library`,name:r.name,deviceConnected:Ve()}}):!r&&!Q&&t(`tree`)}catch{!E&&!Q&&t(`tree`)}xn()}let Cn=null,wn=bt.onStatus(e=>{if(E)return;let t=e.phase===`downloading`?null:te(e);t&&(Cn?.isConnected?Cn.textContent=t:Cn=L(`think`,t)),e.phase===`ready`&&(Cn=null),e.phase===`ready`&&e.recovered&&Ot&&T&&(Ot=!1,rn(T))});return{el:m,onMount:()=>{bt.warm(),Sn(),Dt=requestAnimationFrame(yn),jt.attach(),$t=$e(e=>Z(e)),F.hidden=o(),!p&&!o()&&L(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{E=!0,$t?.(),M?.dispose?.(),G!==void 0&&clearTimeout(G),cancelAnimationFrame(Dt),Pt(),wn(),jt.detach(),U?.stop(),y?.dispose(),_?.stop(),bt.dispose(),l(`Left Acid Mode`)}}}export{yt as AcidModeScreen};