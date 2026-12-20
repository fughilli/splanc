import{Ft as e,Gn as t,Gt as n,Js as r,Jt as i,Ks as a,Us as o,Ut as s,Vt as ee,Ws as te,Wt as ne,as as re,ei as c,fn as l,gn as u,ls as ie,ms as ae,n as oe,q as d,qs as se,r as ce,rc as le,us as ue,vn as de,wt as fe,y as pe,ys as me,zt as he}from"./app-startup-CTh3GvRb.js";import{a as ge,c as _e,d as ve,f as ye,i as be,l as xe,r as Se,s as Ce,t as we}from"./generate-DfGfTBxq.js";import{a as Te,i as Ee,r as De,t as Oe}from"./demo-6FX88Mi6.js";import{a as ke}from"./costModel-DbZb_VXY.js";import{s as Ae}from"./costTableStore-CibNZBCL.js";import{C as je,S as Me,_ as Ne,b as Pe,f as Fe,g as Ie,h as Le,i as Re,l as ze,n as Be,p as Ve,r as He,t as Ue,v as We,x as Ge}from"./voice-DxyFEdlW.js";import{a as Ke,i as qe,n as Je,o as Ye,r as Xe,t as Ze}from"./devicePerf-Di546KbF.js";import{d as Qe,t as f}from"./midiStore-ButdanNb.js";import{t as $e}from"./remoteChat-Bz0jtt3C.js";import{a as et,o as tt}from"./deviceMapCard-CrIMXpQQ.js";import{n as nt,r as rt}from"./agentFeedbackSheet-mu0l_If6.js";var it=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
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
`;function m(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function mt(e){return m(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var ht=null;function gt(){try{return ht?.()??null}catch{return null}}var h=`acid-mode`,_t=`Acid Mode`;function vt(e){return e instanceof Error?e.message:String(e)}function yt(ot,ft={}){pt();let p=ft.play===!0,m=document.createElement(`div`);m.className=p?`screen screen--acid acid--play`:`screen screen--acid`,m.setAttribute(`data-keyboard-surface`,``),m.dataset.state=`idle`;let ht=Te(Oe,{timeoutMs:ut,...p?{maxTokens:ct.maxTokens}:{}}),yt=()=>le()?void 0:ht,bt=new fe,g=null,_=null,v=null,y=null,b=null,xt=0,x=null,St=[],S=null,Ct=null,C=[],w=``,wt=``,Tt=0,Et=0,Dt=0,Ot=0,T=!1,kt=!1,E=document.createElement(`canvas`);E.className=`acid-canvas`;let At=document.createElement(`div`);At.className=`acid-scrim`;let D=new Map,jt=new Map,Mt=new Ne(e=>{D.set(e.slot,e.value),y?.setUniform(e.slot,e.value);let n=t.client;n?.isConnected&&n.live.setUniform(e.slot,e.value)});Mt.setEffect(h);let O=document.createElement(`div`);O.className=`acid-overlay`;let k=document.createElement(`div`);k.className=`acid-top`;let Nt=re();Nt.el.classList.add(`acid-pill`);let A=document.createElement(`button`);A.type=`button`,A.className=`acid-exit`,A.textContent=p?`← Back to the show`:`I'm good ✕`,A.addEventListener(`click`,()=>ot.back()),k.append(Nt.el);let j=null;p&&(j=gt(),j&&(j.el.classList.add(`acid-kiosk`),k.append(j.el))),k.append(A);let Pt=()=>{let e=t.status;Nt.set(e.state,e.text)},Ft=t.subscribe(()=>{Pt(),T||ln(),Q||xn()});Pt();let It=document.createElement(`h1`);It.className=`acid-title`,It.textContent=p?`🎤 Acid Mode`:`Acid Mode`;let Lt=document.createElement(`p`);Lt.className=`acid-sub`,Lt.textContent=p?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Rt=document.createElement(`div`);if(Rt.className=`acid-examples`,p)for(let e of st){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void X(e)),Rt.appendChild(t)}let M=document.createElement(`div`);M.className=`acid-busy`,M.hidden=!0;let zt=document.createElement(`p`);zt.textContent=p?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let N=document.createElement(`button`);N.type=`button`,N.className=`acid-busy-btn`,N.textContent=p?`Back to the effects`:`AI settings`,N.addEventListener(`click`,()=>{p?ot.back():location.hash=`#/settings/ai`}),M.append(zt,N);let P=document.createElement(`details`);P.className=`acid-free-note`;let Bt=document.createElement(`summary`);Bt.textContent=`Free AI · shared & limited`;let Vt=document.createElement(`p`);Vt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,P.append(Bt,Vt);let F=document.createElement(`div`);F.className=`acid-feed`;function Ht(){F.scrollTop=F.scrollHeight}function I(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,F.appendChild(n),Ht(),n}let L=null,Ut=!1;function Wt(e){e===`Thinking…`&&Ut||(e!==`Thinking…`&&(Ut=!0),L===null&&(L=document.createElement(`div`),L.className=`acid-msg acid-msg--think acid-live`),L.textContent=e,F.appendChild(L),Ht())}function Gt(){Ut=!1,L!==null&&(L.remove(),L=null)}let R=document.createElement(`div`);R.className=`acid-colors`,R.hidden=!0;function Kt(e){D.clear(),jt.clear();let n=e.filter(e=>e.ui.kind===`color`);R.replaceChildren(...n.map(e=>{let n=document.createElement(`label`);n.className=`acid-color`;let r=d({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:n=>{D.set(e.slot,n),y?.setUniform(e.slot,n);let r=t.client;r?.isConnected&&r.live.setUniform(e.slot,n)}});jt.set(e.slot,r);let i=document.createElement(`span`);return i.textContent=e.name.replace(/_/g,` `),n.append(r.el,i),n})),R.hidden=n.length===0}let z=document.createElement(`button`);z.type=`button`,z.className=`acid-mic`,z.setAttribute(`aria-label`,`Hold to talk`),z.appendChild(ae(`mic`));let B=document.createElement(`div`);B.className=`acid-mic-hint`,B.textContent=`Tap to talk`;let V=!1,H=null,U=null,W;function G(e,t){m.dataset.state=e,W!==void 0&&clearTimeout(W),z.classList.toggle(`acid-mic--listening`,e===`listening`),z.classList.toggle(`acid-mic--thinking`,e===`thinking`),z.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),B.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(W=setTimeout(()=>G(`idle`),8e3))}Be()&&(H=Ue({onPartial:e=>{B.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){U=null,X(t);return}U===null?G(`idle`,`Didn't hear anything — tap and talk`):G(`idle`,U)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(U=`Mic is blocked — type it below instead`,K.style.display=``):U=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,G(`idle`,U??void 0)}}),z.addEventListener(`click`,()=>{V||(H.listening?H.stop():(U=null,G(`listening`),H.start()))}));let K=document.createElement(`form`);K.className=`acid-fallback`;let q=document.createElement(`input`);q.type=`text`,q.placeholder=`…or type what you want here`,K.appendChild(q),K.addEventListener(`submit`,e=>{e.preventDefault();let t=q.value.trim();t&&!V&&(q.value=``,X(t))}),Be()?K.style.display=`none`:(z.style.display=`none`,B.textContent=p?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),O.append(k,It,Lt),p&&O.append(Rt),O.append(F,R,M,z,B,K,P),m.append(E,At,O);let J=[],qt=ce(),Jt=0,Yt=new o,Y=[],Xt=null,Zt=null,Qt={surface:`web-acid`,history:Yt,conversation:()=>Y,client:()=>t.client};function $t(e,t){let n=rt(()=>{nt(Qt,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let en=null,tn=null;function nn(){tn?.remove(),tn=null}function rn(){nn();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{V||(nn(),X(`Continue`,{resume:!0}))}),F.appendChild(e),Ht(),tn=e}async function X(e,n={}){if(V)return;let i=yt();P.hidden=i===void 0,M.hidden=!0,nn(),I(`you`,e);let o=p?wt:w,s=be({source:o||`(no effect yet)`,compileSummary:p?o?`OK (playing now)`:`nothing playing yet`:x?`OK — ${C.length} uniforms, ${x.length} bytes`:`nothing compiled yet`});p&&lt(J,7);let ee=J.length,ne=n.resume===!0&&!p&&ge(J),re=p?Q?`\n\nPreview: the fixture's real layout (${g?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Ce(J,ne?we:`${s}${re}\n\nUser (spoken): ${e}`),V=!0,z.disabled=!0,G(`thinking`),Jt+=1;let c,l,u=wt,ae=new te({turn:Jt,ask:e,sourceBefore:w});Y.push({role:`user`,text:e});let d=null;Wt(`Thinking`);let ce;if(!p)try{let{table:e,stored:t}=await Ae.resolveTable();ce=Ye(e,t!==null)}catch{ce=void 0}try{let e=await _e(J,{onThinking:()=>Wt(`Thinking…`),onStatus:e=>Wt(e),onToolUse:e=>{Gt(),I(`think`,pe(e))},onSetScript:e=>an(e),onPrompt:e=>{Xt=e.provider,ae.onPrompt(e)},onTrace:e=>ae.onTrace(e),onCapturePreview:async()=>pn(i!==void 0),...p?{}:{onListMidi:async()=>mn(),onSetMidiMapping:async e=>hn(e),onEstimatePerformance:async()=>gn()},...i===void 0&&!p?{onSetLiveUniforms:async e=>on(e)}:{},...i===void 0&&Ze(Xe(t.client))?{onMeasureOnDevice:async e=>_n(e)}:{},...i===void 0?{onFileBug:se({surface:`web-acid`,source:()=>w,client:()=>t.client,ai:a,confirm:e=>ie({...r(e),trippy:!0})})}:{}},ce,p?at:it,i,{...p?{...ct,finishAfterScript:dt}:{},...await Fe($)});Gt(),l=e.outcome;let n=e.text;p&&wt===u?(I(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),G(`idle`),e.outcome===`exhausted`&&(J.length=Math.min(J.length,ee))):e.outcome===`exhausted`?(p?(J.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),I(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(d=I(`agent`,Se(e)),rn()),G(`idle`,`Stopped before finishing`)):(d=I(`agent`,n||`Done.`),G(`done`))}catch(e){Gt(),c=vt(e),l=`error`,p&&(J.length=Math.min(J.length,ee)),Ee(e)?(M.hidden=!1,G(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(d=I(`agent`,p?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${c}`),G(`idle`),!p&&ge(J)&&rn())}finally{V=!1,z.disabled=!1;let e=d?.textContent??``;for(Y.push({role:`assistant`,text:e});Y.length>40;)Y.shift();let t=ae.finish({reply:e,outcome:l??`complete`,error:c,sourceAfter:w});Yt.push(t),d&&!p&&i===void 0&&$t(d,t.turn);let n=Zt;if(Zt=null,n&&!p){let e=Re({diagnostic:n,...i===void 0?{onSend:()=>void nt(Qt,t.turn,{initialReasons:[`stuck`],initialNote:He(n)})}:{}});e&&F.appendChild(e)}Ht(),oe.record({id:qt,screen:`acidMode`,effectId:h,effectName:`Acid Mode`,turns:Jt,errored:c!==void 0,lastError:c,outcome:l,messages:J})}}async function an(e){w=e;let r=await bt.compile(e);if(p||(Zt??=me(`web-acid`,{source:e,ok:r.ok,diagnostics:r.diagnostics,origin:`agent`,...r.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Xt,conversation:()=>Y})),!r.ok&&r.compilerUnavailable!==void 0)return kt=!0,n(r.compilerUnavailable);if(kt=!1,!r.ok){let e=r.diagnostics[0];return x=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(p){let e=await un(r.bytecode,r.uniforms);if(e!==null)return I(`think`,`🔁 Not quite right — trying again`),e}x=r.bytecode,St=r.warnings??[],C=r.uniforms,wt=e,await fn(r.bytecode,r.uniforms),Mt.setManifest(r.uniforms),f.autoBind(h,r.uniforms.filter(We).map(e=>e.name)),p||dn(e);let i=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,a=t.client;if(a?.isConnected){let e=await sn(a,r.bytecode,r.uniforms);i=e===null?`SENT: uploaded and now playing on your device`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else I(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${r.uniforms.length} uniforms, ${r.bytecode.length} bytes; ${i}.${s(r.warnings)}`}function on(e){let n=C.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default})),r=ye(C,n,e),i=t.client,a=S!==null&&Ct===c.activeId(),o=ve({demo:!1,connected:i?.isConnected??!1,runningEffectId:a?h:null,effectId:h,pushedCurrent:x!==null&&S===x});for(let e of r.changes)D.set(e.slot,e.to),jt.get(e.slot)?.set(e.to),y?.setUniform(e.slot,e.to),i?.isConnected&&(o===`sent`||o===`sent-maybe-stale`)&&i.live.setUniform(e.slot,e.to);return xe(r,{preview:y!==null,device:o,midiBound:f.bindings(h)})}async function sn(e,t,n){try{await Ke(()=>e.submitEffect(h,t,!0)),S=t,Ct=c.activeId();let r=n.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default}));return r.length>0&&e.setUniforms(r),I(`think`,`📤 Sent it to your lights`),null}catch(e){return I(`think`,`⚠️ Couldn't reach your device`),vt(e)}}let cn=t.client?.isConnected??!1;function ln(){let e=t.client,n=e?.isConnected??!1,r=ze({autoPush:!0,connected:n,wasConnected:cn,compiled:x,pushed:{fxb:S,device:Ct},device:c.activeId()});cn=n,r&&e&&x&&sn(e,x,C)}async function un(e,t){let n=[];if(g!==null&&v!==null){let r=null;try{r=await he.create(e);for(let e of t)r.setUniform(e.slot,e.default);b!==null&&r.setTopology(b);let i=g.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(v).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await Ae.resolveTable();r=n?.origin===`calibrated`?Ge(e,[Me(t,Math.max(g?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return mt({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function dn(e){try{if(await l.get(h))await l.save(h,e);else{let t=new Date().toISOString();await l.createWithId({id:h,name:_t,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function fn(e,t){if(y?.dispose(),y=await he.create(e),T){y.dispose(),y=null;return}for(let e of t)y.setUniform(e.slot,e.default);Kt(t),b!==null&&y.setTopology(b),Tt=performance.now(),Et=0}function pn(e=!1){if(y!==null&&_!==null&&g!==null&&v!==null){let e=(performance.now()-Tt)/1e3;y.tick(e,1/60,Et++,g.leds.length),_.setLedColors(y.shadeAll(v))}return e?De(E):E.toDataURL(`image/png`)}function mn(){return Qe.enable().catch(()=>void 0),Le({uniforms:C,semantics:f.semantics(),bindings:f.bindings(h),midiEnabled:Qe.enabled})}function hn(e){let{applied:t,skipped:n}=Ie(e,C);return f.replaceBindings(h,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function gn(){if(x===null)return`Nothing compiles yet — author an effect first.`;let e=await je(g?g.leds.length:256);return Pe(Ge(x,e),{bytecode:x,source:w,warnings:St})}async function _n(e){let n=x;if(n===null)return`Nothing compiles yet — author an effect first.`;let{table:r,stored:i}=await Ae.resolveTable(),{values:a,unknown:o}=qe(e.uniforms,C),s=await Je(Xe(t.client),{effectId:h,bytecode:n,alreadyRunning:S===n,seconds:e.seconds,uniforms:a,table:r,calibrated:i!==null,predict:e=>{let t=ke({bytecode:n,ledCount:e,table:r});return{totalMs:t.totalMs,lowMs:t.errorBand.lowMs,highMs:t.errorBand.highMs}}});return s.deployed&&(S=n,Ct=c.activeId()),o.length>0?`${s.text}\n(Ignored unknown uniforms: ${o.join(`, `)}.)`:s.text}function Z(e,t){_?.setMesh(null),g=e,v=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;v[t*3]=n[0],v[t*3+1]=n[1],v[t*3+2]=n[2]}_===null?(_=new de(E,e),_.showStats=!1,_.setLedColors(new Uint8Array(e.leds.length*3)),_.start()):(_.update(e),_.setLedColors(new Uint8Array(e.leds.length*3))),vn(e,t)}async function vn(t,n){let r=++xt,i=n;i===void 0&&(i=await e(t).catch(()=>void 0)),!(r!==xt||T||g!==t)&&(b=ee(t,i),y?.setTopology(b))}function yn(e){Ot=requestAnimationFrame(yn);let t=Dt===0?16:Math.min(100,e-Dt);if(Dt=e,y===null||_===null||g===null||v===null)return;let n=(e-Tt)/1e3;y.tick(n,t/1e3,Et++,g.leds.length),_.setLedColors(y.shadeAll(v))}let Q=!1,$=null,bn=null;async function xn(){let e=t.client;if(!(!e?.isConnected||e===bn)){bn=e;try{let n=null,r=null;if(p)n=await tt.ensureLocal(e);else{let t=await tt.probe(e);t.kind===`saved`?n=t.local.id:t.kind===`unsaved`&&t.bundle?.map&&(r={map:t.bundle.map,name:et(t.info)},t.bundle.topology&&(r.topology=t.bundle.topology))}if(r){if(T||t.client!==e)return;Z(r.map,r.topology),_?.setMesh(null),Q=!0,$={map:r.map,topology:r.topology??null,source:{kind:`device`,name:r.name}};return}let i=n?await u.get(n):void 0;if(T||t.client!==e||!i)return;Z(i.map,i.topology),_?.setMesh(i.mesh??null),Q=!0,$={map:i.map,topology:i.topology??null,groups:i.groups??null,source:{kind:`device`,name:i.name}}}catch{}}}async function Sn(){let e=e=>{let t=e===`grid`?i(`grid`,{count:240,seed:31,jitterFrac:.04}):i(`tree`,{count:160,seed:3,jitterFrac:.06});Z(t),$={map:t,source:{kind:`sample`}}};if(p){e(`grid`),xn();return}try{let n=t.selectedMapId??(await u.list({sort:`updated`}))[0]?.id??null,r=n?await u.get(n):void 0;if(T)return;r&&!Q?(Z(r.map,r.topology),_?.setMesh(r.mesh??null),$={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`library`,name:r.name,deviceConnected:Ve()}}):!r&&!Q&&e(`tree`)}catch{!T&&!Q&&e(`tree`)}xn()}let Cn=null,wn=bt.onStatus(e=>{if(T)return;let t=e.phase===`downloading`?null:ne(e);t&&(Cn?.isConnected?Cn.textContent=t:Cn=I(`think`,t)),e.phase===`ready`&&(Cn=null),e.phase===`ready`&&e.recovered&&kt&&w&&(kt=!1,an(w))});return{el:m,onMount:()=>{bt.warm(),Sn(),Ot=requestAnimationFrame(yn),Mt.attach(),en=$e(e=>X(e)),P.hidden=le(),!p&&!le()&&I(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{T=!0,en?.(),j?.dispose?.(),W!==void 0&&clearTimeout(W),cancelAnimationFrame(Ot),Ft(),wn(),Mt.detach(),H?.stop(),y?.dispose(),_?.stop(),bt.dispose(),ue(`Left Acid Mode`)}}}export{yt as AcidModeScreen};