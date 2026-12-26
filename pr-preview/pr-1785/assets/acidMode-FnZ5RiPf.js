import{Et as e,Fn as t,Kc as n,Ln as r,Oi as i,Xc as ee,Yc as a,Zc as te,Zs as ne,Zt as re,an as ie,dc as o,dr as s,jn as c,n as ae,nc as oe,oc as l,ol as u,on as se,q as ce,qc as le,r as ue,rn as de,sn as fe,tc as pe,tn as me,un as he,y as ge}from"./app-startup-BJlfzx3o.js";import{a as _e,c as ve,d as ye,f as be,i as xe,l as Se,r as Ce,s as we,t as Te}from"./generate-hMhl2zmv.js";import{a as Ee,i as De,r as Oe,t as ke}from"./demo-DUVzAHd7.js";import{a as Ae}from"./costModel-DbZb_VXY.js";import{s as je}from"./costTableStore-CibNZBCL.js";import{C as Me,S as Ne,_ as Pe,b as Fe,f as Ie,g as Le,h as Re,i as ze,l as Be,n as Ve,p as He,r as Ue,t as We,v as Ge,x as Ke}from"./voice-BD3seoQm.js";import{a as qe,i as Je,n as Ye,o as Xe,r as Ze,t as Qe}from"./devicePerf-Di546KbF.js";import{d as $e,t as d}from"./midiStore-BoDiQzQc.js";import{t as et}from"./remoteChat-CmxdKeIh.js";import{a as tt,o as nt}from"./deviceMapCard-DfQJs-BH.js";import{n as rt,r as it}from"./agentFeedbackSheet-CxRbMKsl.js";var at=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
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
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,st=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,ct=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],lt={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:st};function ut(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var dt=6e4;function ft(e){return e.startsWith(`Compiled OK`)}var pt=!1;function mt(){if(pt||typeof document>`u`)return;pt=!0;let e=document.createElement(`style`);e.textContent=f,document.head.appendChild(e)}var f=`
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
`;function p(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function ht(e){return p(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var gt=null;function _t(){try{return gt?.()??null}catch{return null}}var m=`acid-mode`,vt=`Acid Mode`;function yt(e){return e instanceof Error?e.message:String(e)}function bt(st,pt={}){mt();let f=pt.play===!0,p=document.createElement(`div`);p.className=f?`screen screen--acid acid--play`:`screen screen--acid`,p.setAttribute(`data-keyboard-surface`,``),p.dataset.state=`idle`;let gt=Ee(ke,{timeoutMs:dt,...f?{maxTokens:lt.maxTokens}:{}}),bt=()=>u()?void 0:gt,xt=new e,h=null,g=null,_=null,v=null,y=null,St=0,b=null,Ct=[],x=null,S=null,C=[],w=``,wt=``,Tt=0,Et=0,Dt=0,Ot=0,T=!1,kt=!1,E=document.createElement(`canvas`);E.className=`acid-canvas`;let At=document.createElement(`div`);At.className=`acid-scrim`;let D=new Map,jt=new Map,Mt=new Pe(e=>{D.set(e.slot,e.value),v?.setUniform(e.slot,e.value);let t=s.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});Mt.setEffect(m);let O=document.createElement(`div`);O.className=`acid-overlay`;let k=document.createElement(`div`);k.className=`acid-top`;let Nt=ne();Nt.el.classList.add(`acid-pill`);let A=document.createElement(`button`);A.type=`button`,A.className=`acid-exit`,A.textContent=f?`← Back to the show`:`I'm good ✕`,A.addEventListener(`click`,()=>st.back()),k.append(Nt.el);let j=null;f&&(j=_t(),j&&(j.el.classList.add(`acid-kiosk`),k.append(j.el))),k.append(A);let Pt=()=>{let e=s.status;Nt.set(e.state,e.text)},Ft=s.subscribe(()=>{Pt(),T||cn(),Q||xn()});Pt();let It=document.createElement(`h1`);It.className=`acid-title`,It.textContent=f?`🎤 Acid Mode`:`Acid Mode`;let Lt=document.createElement(`p`);Lt.className=`acid-sub`,Lt.textContent=f?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Rt=document.createElement(`div`);if(Rt.className=`acid-examples`,f)for(let e of ct){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Z(e)),Rt.appendChild(t)}let M=document.createElement(`div`);M.className=`acid-busy`,M.hidden=!0;let zt=document.createElement(`p`);zt.textContent=f?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let N=document.createElement(`button`);N.type=`button`,N.className=`acid-busy-btn`,N.textContent=f?`Back to the effects`:`AI settings`,N.addEventListener(`click`,()=>{f?st.back():location.hash=`#/settings/ai`}),M.append(zt,N);let P=document.createElement(`details`);P.className=`acid-free-note`;let Bt=document.createElement(`summary`);Bt.textContent=`Free AI · shared & limited`;let Vt=document.createElement(`p`);Vt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,P.append(Bt,Vt);let F=document.createElement(`div`);F.className=`acid-feed`;function I(){F.scrollTop=F.scrollHeight}function L(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,F.appendChild(n),I(),n}let R=null,Ht=!1;function Ut(e){e===`Thinking…`&&Ht||(e!==`Thinking…`&&(Ht=!0),R===null&&(R=document.createElement(`div`),R.className=`acid-msg acid-msg--think acid-live`),R.textContent=e,F.appendChild(R),I())}function Wt(){Ht=!1,R!==null&&(R.remove(),R=null)}let z=document.createElement(`div`);z.className=`acid-colors`,z.hidden=!0;function Gt(e){D.clear(),jt.clear();let t=e.filter(e=>e.ui.kind===`color`);z.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=ce({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{D.set(e.slot,t),v?.setUniform(e.slot,t);let n=s.client;n?.isConnected&&n.live.setUniform(e.slot,t)}});jt.set(e.slot,n);let r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),z.hidden=t.length===0}let B=document.createElement(`button`);B.type=`button`,B.className=`acid-mic`,B.setAttribute(`aria-label`,`Hold to talk`),B.appendChild(l(`mic`));let V=document.createElement(`div`);V.className=`acid-mic-hint`,V.textContent=`Tap to talk`;let H=!1,U=null,W=null,G;function K(e,t){p.dataset.state=e,G!==void 0&&clearTimeout(G),B.classList.toggle(`acid-mic--listening`,e===`listening`),B.classList.toggle(`acid-mic--thinking`,e===`thinking`),B.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),V.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(G=setTimeout(()=>K(`idle`),8e3))}Ve()&&(U=We({onPartial:e=>{V.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){W=null,Z(t);return}W===null?K(`idle`,`Didn't hear anything — tap and talk`):K(`idle`,W)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(W=`Mic is blocked — type it below instead`,q.style.display=``):W=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,K(`idle`,W??void 0)}}),B.addEventListener(`click`,()=>{H||(U.listening?U.stop():(W=null,K(`listening`),U.start()))}));let q=document.createElement(`form`);q.className=`acid-fallback`;let J=document.createElement(`input`);J.type=`text`,J.placeholder=`…or type what you want here`,q.appendChild(J),q.addEventListener(`submit`,e=>{e.preventDefault();let t=J.value.trim();t&&!H&&(J.value=``,Z(t))}),Ve()?q.style.display=`none`:(B.style.display=`none`,V.textContent=f?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),O.append(k,It,Lt),f&&O.append(Rt),O.append(F,z,M,B,V,q,P),p.append(E,At,O);let Y=[],Kt=ue(),qt=0,Jt=new n,X=[],Yt=null,Xt=null,Zt={surface:`web-acid`,history:Jt,conversation:()=>X,client:()=>s.client};function Qt(e,t){let n=it(()=>{rt(Zt,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let $t=null,en=null;function tn(){en?.remove(),en=null}function nn(){tn();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{H||(tn(),Z(`Continue`,{resume:!0}))}),F.appendChild(e),I(),en=e}async function Z(e,t={}){if(H)return;let n=bt();P.hidden=n===void 0,M.hidden=!0,tn(),L(`you`,e);let r=f?wt:w,i=xe({source:r||`(no effect yet)`,compileSummary:f?r?`OK (playing now)`:`nothing playing yet`:b?`OK — ${C.length} uniforms, ${b.length} bytes`:`nothing compiled yet`});f&&ut(Y,7);let ne=Y.length,re=t.resume===!0&&!f&&_e(Y),ie=f?Q?`\n\nPreview: the fixture's real layout (${h?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;we(Y,re?Te:`${i}${ie}\n\nUser (spoken): ${e}`),H=!0,B.disabled=!0,K(`thinking`),qt+=1;let o,c,oe=wt,l=new le({turn:qt,ask:e,sourceBefore:w});X.push({role:`user`,text:e});let u=null;Ut(`Thinking`);let se;if(!f)try{let{table:e,stored:t}=await je.resolveTable();se=Xe(e,t!==null)}catch{se=void 0}try{let e=await ve(Y,{onThinking:()=>Ut(`Thinking…`),onStatus:e=>Ut(e),onToolUse:e=>{Wt(),L(`think`,ge(e))},onSetScript:e=>rn(e),onPrompt:e=>{Yt=e.provider,l.onPrompt(e)},onTrace:e=>l.onTrace(e),onCapturePreview:async()=>fn(n!==void 0),...f?{}:{onListMidi:async()=>pn(),onSetMidiMapping:async e=>mn(e),onEstimatePerformance:async()=>hn()},...n===void 0&&!f?{onSetLiveUniforms:async e=>an(e)}:{},...n===void 0&&Qe(Ze(s.client))?{onMeasureOnDevice:async e=>gn(e)}:{},...n===void 0?{onFileBug:ee({surface:`web-acid`,source:()=>w,client:()=>s.client,ai:a,confirm:e=>pe({...te(e),trippy:!0})})}:{}},se,f?ot:at,n,{...f?{...lt,finishAfterScript:ft}:{},...await Ie($)});Wt(),c=e.outcome;let t=e.text;f&&wt===oe?(L(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),K(`idle`),e.outcome===`exhausted`&&(Y.length=Math.min(Y.length,ne))):e.outcome===`exhausted`?(f?(Y.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),L(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(u=L(`agent`,Ce(e)),nn()),K(`idle`,`Stopped before finishing`)):(u=L(`agent`,t||`Done.`),K(`done`))}catch(e){Wt(),o=yt(e),c=`error`,f&&(Y.length=Math.min(Y.length,ne)),De(e)?(M.hidden=!1,K(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(u=L(`agent`,f?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${o}`),K(`idle`),!f&&_e(Y)&&nn())}finally{H=!1,B.disabled=!1;let e=u?.textContent??``;for(X.push({role:`assistant`,text:e});X.length>40;)X.shift();let t=l.finish({reply:e,outcome:c??`complete`,error:o,sourceAfter:w});Jt.push(t),u&&!f&&n===void 0&&Qt(u,t.turn);let r=Xt;if(Xt=null,r&&!f){let e=ze({diagnostic:r,...n===void 0?{onSend:()=>void rt(Zt,t.turn,{initialReasons:[`stuck`],initialNote:Ue(r)})}:{}});e&&F.appendChild(e)}I(),ae.record({id:Kt,screen:`acidMode`,effectId:m,effectName:`Acid Mode`,turns:qt,errored:o!==void 0,lastError:o,outcome:c,messages:Y})}}async function rn(e){w=e;let t=await xt.compile(e);if(f||(Xt??=o(`web-acid`,{source:e,ok:t.ok,diagnostics:t.diagnostics,origin:`agent`,...t.compilerUnavailable===void 0?{}:{unavailable:!0},provider:Yt,conversation:()=>X})),!t.ok&&t.compilerUnavailable!==void 0)return kt=!0,fe(t.compilerUnavailable);if(kt=!1,!t.ok){let e=t.diagnostics[0];return b=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(f){let e=await ln(t.bytecode,t.uniforms);if(e!==null)return L(`think`,`🔁 Not quite right — trying again`),e}b=t.bytecode,Ct=t.warnings??[],C=t.uniforms,wt=e,await dn(t.bytecode,t.uniforms),Mt.setManifest(t.uniforms),d.autoBind(m,t.uniforms.filter(Ge).map(e=>e.name)),f||un(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=s.client;if(r?.isConnected){let e=await on(r,t.bytecode,t.uniforms);n=e===null?`SENT: uploaded and now playing on your device`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else L(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${ie(t.warnings)}`}function an(e){let t=C.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default})),n=be(C,t,e),r=s.client,ee=x!==null&&S===i.activeId(),a=ye({demo:!1,connected:r?.isConnected??!1,runningEffectId:ee?m:null,effectId:m,pushedCurrent:b!==null&&x===b});for(let e of n.changes)D.set(e.slot,e.to),jt.get(e.slot)?.set(e.to),v?.setUniform(e.slot,e.to),r?.isConnected&&(a===`sent`||a===`sent-maybe-stale`)&&r.live.setUniform(e.slot,e.to);return Se(n,{preview:v!==null,device:a,midiBound:d.bindings(m)})}async function on(e,t,n){try{await qe(()=>e.submitEffect(m,t,!0)),x=t,S=i.activeId();let r=n.map(e=>({slot:e.slot,value:D.get(e.slot)??e.default}));return r.length>0&&e.setUniforms(r),L(`think`,`📤 Sent it to your lights`),null}catch(e){return L(`think`,`⚠️ Couldn't reach your device`),yt(e)}}let sn=s.client?.isConnected??!1;function cn(){let e=s.client,t=e?.isConnected??!1,n=Be({autoPush:!0,connected:t,wasConnected:sn,compiled:b,pushed:{fxb:x,device:S},device:i.activeId()});sn=t,n&&e&&b&&on(e,b,C)}async function ln(e,t){let n=[];if(h!==null&&_!==null){let r=null;try{r=await me.create(e);for(let e of t)r.setUniform(e.slot,e.default);y!==null&&r.setTopology(y);let i=h.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(_).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await je.resolveTable();r=n?.origin===`calibrated`?Ke(e,[Ne(t,Math.max(h?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return ht({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function un(e){try{if(await c.get(m))await c.save(m,e);else{let t=new Date().toISOString();await c.createWithId({id:m,name:vt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function dn(e,t){if(v?.dispose(),v=await me.create(e),T){v.dispose(),v=null;return}for(let e of t)v.setUniform(e.slot,e.default);Gt(t),y!==null&&v.setTopology(y),Tt=performance.now(),Et=0}function fn(e=!1){if(v!==null&&g!==null&&h!==null&&_!==null){let e=(performance.now()-Tt)/1e3;v.tick(e,1/60,Et++,h.leds.length),g.setLedColors(v.shadeAll(_))}return e?Oe(E):E.toDataURL(`image/png`)}function pn(){return $e.enable().catch(()=>void 0),Re({uniforms:C,semantics:d.semantics(),bindings:d.bindings(m),midiEnabled:$e.enabled})}function mn(e){let{applied:t,skipped:n}=Le(e,C);return d.replaceBindings(m,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function hn(){if(b===null)return`Nothing compiles yet — author an effect first.`;let e=await Me(h?h.leds.length:256);return Fe(Ke(b,e),{bytecode:b,source:w,warnings:Ct})}async function gn(e){let t=b;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await je.resolveTable(),{values:ee,unknown:a}=Je(e.uniforms,C),te=await Ye(Ze(s.client),{effectId:m,bytecode:t,alreadyRunning:x===t,seconds:e.seconds,uniforms:ee,table:n,calibrated:r!==null,predict:e=>{let r=Ae({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return te.deployed&&(x=t,S=i.activeId()),a.length>0?`${te.text}\n(Ignored unknown uniforms: ${a.join(`, `)}.)`:te.text}function _n(e,t){g?.setMesh(null),h=e,_=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;_[t*3]=n[0],_[t*3+1]=n[1],_[t*3+2]=n[2]}g===null?(g=new r(E,e),g.showStats=!1,g.setLedColors(new Uint8Array(e.leds.length*3)),g.start()):(g.update(e),g.setLedColors(new Uint8Array(e.leds.length*3))),vn(e,t)}async function vn(e,t){let n=++St,r=t;r===void 0&&(r=await re(e).catch(()=>void 0)),!(n!==St||T||h!==e)&&(y=de(e,r),v?.setTopology(y))}function yn(e){Ot=requestAnimationFrame(yn);let t=Dt===0?16:Math.min(100,e-Dt);if(Dt=e,v===null||g===null||h===null||_===null)return;let n=(e-Tt)/1e3;v.tick(n,t/1e3,Et++,h.leds.length),g.setLedColors(v.shadeAll(_))}let Q=!1,$=null,bn=null;async function xn(){let e=s.client;if(!(!e?.isConnected||e===bn)){bn=e;try{let n=null,r=null;if(f)n=await nt.ensureLocal(e);else{let t=await nt.probe(e);t.kind===`saved`?n=t.local.id:t.kind===`unsaved`&&t.bundle?.map&&(r={map:t.bundle.map,name:tt(t.info)},t.bundle.topology&&(r.topology=t.bundle.topology))}if(r){if(T||s.client!==e)return;_n(r.map,r.topology),g?.setMesh(null),Q=!0,$={map:r.map,topology:r.topology??null,source:{kind:`device`,name:r.name}};return}let i=n?await t.get(n):void 0;if(T||s.client!==e||!i)return;_n(i.map,i.topology),g?.setMesh(i.mesh??null),Q=!0,$={map:i.map,topology:i.topology??null,groups:i.groups??null,source:{kind:`device`,name:i.name}}}catch{}}}async function Sn(){let e=e=>{let t=e===`grid`?he(`grid`,{count:240,seed:31,jitterFrac:.04}):he(`tree`,{count:160,seed:3,jitterFrac:.06});_n(t),$={map:t,source:{kind:`sample`}}};if(f){e(`grid`),xn();return}try{let n=s.selectedMapId??(await t.list({sort:`updated`}))[0]?.id??null,r=n?await t.get(n):void 0;if(T)return;r&&!Q?(_n(r.map,r.topology),g?.setMesh(r.mesh??null),$={map:r.map,topology:r.topology??null,groups:r.groups??null,source:{kind:`library`,name:r.name,deviceConnected:He()}}):!r&&!Q&&e(`tree`)}catch{!T&&!Q&&e(`tree`)}xn()}let Cn=null,wn=xt.onStatus(e=>{if(T)return;let t=e.phase===`downloading`?null:se(e);t&&(Cn?.isConnected?Cn.textContent=t:Cn=L(`think`,t)),e.phase===`ready`&&(Cn=null),e.phase===`ready`&&e.recovered&&kt&&w&&(kt=!1,rn(w))});return{el:p,onMount:()=>{xt.warm(),Sn(),Ot=requestAnimationFrame(yn),Mt.attach(),$t=et(e=>Z(e)),P.hidden=u(),!f&&!u()&&L(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{T=!0,$t?.(),j?.dispose?.(),G!==void 0&&clearTimeout(G),cancelAnimationFrame(Ot),Ft(),wn(),Mt.detach(),U?.stop(),v?.dispose(),g?.stop(),xt.dispose(),oe(`Left Acid Mode`)}}}export{bt as AcidModeScreen};