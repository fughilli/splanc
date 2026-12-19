import{Is as e,It as t,Jt as n,Kc as r,Kn as i,Kt as a,Ls as ee,Ns as o,Ps as te,Qt as ne,Rs as re,Xt as ie,Zt as ae,as as s,fn as c,gn as oe,ls as se,ms as ce,n as le,ni as l,q as u,qs as ue,r as de,us as fe,vn as pe,wt as me,y as he,zt as ge}from"./app-startup-BWwuzmZr.js";import{r as _e}from"./dist-COcOCb7M.js";import{a as ve,c as ye,i as be,r as xe,s as Se,t as Ce}from"./generate-_o8bWflx.js";import{a as we,i as Te,r as Ee,t as De}from"./demo-Buat8uxC.js";import{a as Oe}from"./costModel-DbZb_VXY.js";import{s as ke}from"./costTableStore-CibNZBCL.js";import{_ as Ae,a as je,d as Me,f as Ne,g as Pe,h as Fe,l as Ie,m as Le,u as Re}from"./autoPush-CqbmIH6w.js";import{a as ze,i as Be,n as Ve,o as He,r as Ue,t as We}from"./devicePerf-Di546KbF.js";import{d as Ge,t as d}from"./midiStore-ButdanNb.js";import{t as Ke}from"./remoteChat-D-XBe563.js";import{o as qe}from"./deviceMapCard-BjDtWReK.js";import{n as Je,r as Ye}from"./agentFeedbackSheet-BazIwdG8.js";var Xe=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,Ze=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,f=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,Qe=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],$e={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:f};function et(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var tt=6e4;function nt(e){return e.startsWith(`Compiled OK`)}var p=!1;function rt(){if(p||typeof document>`u`)return;p=!0;let e=document.createElement(`style`);e.textContent=it,document.head.appendChild(e)}var it=`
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
`;function at(){if(typeof window>`u`)return null;let e=window;return e.SpeechRecognition??e.webkitSpeechRecognition??null}function ot(){return r()?!0:at()!==null}function st(e){if(r())return new v(e);let t=at();if(t===null)return null;let n=new t;n.lang=typeof navigator<`u`&&navigator.language||`en-US`,n.continuous=!1,n.interimResults=!0;let i=!1,a=``;return n.onresult=t=>{let n=``;for(let e=t.resultIndex;e<t.results.length;e++){let r=t.results[e],i=r[0];i&&(r.isFinal?a+=i.transcript:n+=i.transcript)}n&&e.onPartial?.((a+n).trim())},n.onerror=t=>{e.onError?.(t.error??`voice error`)},n.onend=()=>{i=!1,e.onFinal(a.trim()),e.onEnd?.()},{start(){if(!i){a=``,i=!0;try{n.start()}catch{i=!1}}},stop(){if(i)try{n.stop()}catch{}},get listening(){return i}}}var m=null;function h(){return m||=_e(`SpeechBridge`),m}var g=1400,_=5e3,v=class{hooks;active=!1;subs=[];lastPartial=``;heardSpeech=!1;silenceTimer=null;constructor(e){this.hooks=e}get listening(){return this.active}start(){this.active||(this.active=!0,this.lastPartial=``,this.heardSpeech=!1,this.run())}armSilence(){this.silenceTimer!==null&&clearTimeout(this.silenceTimer),this.silenceTimer=setTimeout(()=>{this.silenceTimer=null,this.stop()},this.heardSpeech?g:_)}async run(){try{let e=h();if((await e.requestPermissions()).speechRecognition!==`granted`){this.fail(`not-allowed`);return}this.subs.push(await e.addListener(`partialResults`,e=>{let t=e.matches?.[0]??``;t&&(this.heardSpeech=!0,this.lastPartial=t,this.hooks.onPartial?.(t)),this.active&&this.armSilence()})),this.subs.push(await e.addListener(`listeningState`,e=>{e.status===`stopped`&&this.finish(this.lastPartial)})),await e.start({language:typeof navigator<`u`&&navigator.language||`en-US`,partialResults:!0}),this.active&&this.armSilence()}catch(e){this.fail(e instanceof Error?e.message:String(e))}}stop(){this.active&&h().stop().catch(()=>void 0)}cleanup(){this.silenceTimer!==null&&(clearTimeout(this.silenceTimer),this.silenceTimer=null);let e=this.subs;this.subs=[];for(let t of e)t.remove();h().stop().catch(()=>void 0)}finish(e){this.active&&(this.active=!1,this.cleanup(),this.hooks.onFinal(e.trim()),this.hooks.onEnd?.())}fail(e){this.active&&(this.active=!1,this.cleanup(),this.hooks.onError?.(e),this.hooks.onEnd?.())}};function y(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function ct(e){return y(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var lt=null;function ut(){try{return lt?.()??null}catch{return null}}var b=`acid-mode`,dt=`Acid Mode`;function ft(e){return e instanceof Error?e.message:String(e)}function x(r,_e={}){rt();let f=_e.play===!0,p=document.createElement(`div`);p.className=f?`screen screen--acid acid--play`:`screen screen--acid`,p.setAttribute(`data-keyboard-surface`,``),p.dataset.state=`idle`;let it=we(De,{timeoutMs:tt,...f?{maxTokens:$e.maxTokens}:{}}),at=()=>ue()?void 0:it,m=new me,h=null,g=null,_=null,v=null,y=null,lt=0,x=null,pt=[],S=null,mt=null,C=[],w=``,T=``,ht=0,gt=0,_t=0,vt=0,E=!1,D=!1,O=document.createElement(`canvas`);O.className=`acid-canvas`;let yt=document.createElement(`div`);yt.className=`acid-scrim`;let bt=new Me(e=>{v?.setUniform(e.slot,e.value);let t=i.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});bt.setEffect(b);let k=document.createElement(`div`);k.className=`acid-overlay`;let A=document.createElement(`div`);A.className=`acid-top`;let xt=s();xt.el.classList.add(`acid-pill`);let j=document.createElement(`button`);j.type=`button`,j.className=`acid-exit`,j.textContent=f?`← Back to the show`:`I'm good ✕`,j.addEventListener(`click`,()=>r.back()),A.append(xt.el);let M=null;f&&(M=ut(),M&&(M.el.classList.add(`acid-kiosk`),A.append(M.el))),A.append(j);let St=()=>{let e=i.status;xt.set(e.state,e.text)},Ct=i.subscribe(()=>{St(),E||qt(),f&&!an&&sn()});St();let wt=document.createElement(`h1`);wt.className=`acid-title`,wt.textContent=f?`🎤 Acid Mode`:`Acid Mode`;let Tt=document.createElement(`p`);Tt.className=`acid-sub`,Tt.textContent=f?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Et=document.createElement(`div`);if(Et.className=`acid-examples`,f)for(let e of Qe){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Q(e)),Et.appendChild(t)}let N=document.createElement(`div`);N.className=`acid-busy`,N.hidden=!0;let Dt=document.createElement(`p`);Dt.textContent=f?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let P=document.createElement(`button`);P.type=`button`,P.className=`acid-busy-btn`,P.textContent=f?`Back to the effects`:`AI settings`,P.addEventListener(`click`,()=>{f?r.back():location.hash=`#/settings/ai`}),N.append(Dt,P);let F=document.createElement(`details`);F.className=`acid-free-note`;let Ot=document.createElement(`summary`);Ot.textContent=`Free AI · shared & limited`;let kt=document.createElement(`p`);kt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,F.append(Ot,kt);let I=document.createElement(`div`);I.className=`acid-feed`;function L(){I.scrollTop=I.scrollHeight}function R(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,I.appendChild(n),L(),n}let z=null,At=!1;function jt(e){e===`Thinking…`&&At||(e!==`Thinking…`&&(At=!0),z===null&&(z=document.createElement(`div`),z.className=`acid-msg acid-msg--think acid-live`),z.textContent=e,I.appendChild(z),L())}function Mt(){At=!1,z!==null&&(z.remove(),z=null)}let B=document.createElement(`div`);B.className=`acid-colors`,B.hidden=!0;let Nt=new Map;function Pt(e){Nt.clear();let t=e.filter(e=>e.ui.kind===`color`);B.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let n=u({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{Nt.set(e.slot,t),v?.setUniform(e.slot,t);let n=i.client;n?.isConnected&&n.live.setUniform(e.slot,t)}}),r=document.createElement(`span`);return r.textContent=e.name.replace(/_/g,` `),t.append(n.el,r),t})),B.hidden=t.length===0}let V=document.createElement(`button`);V.type=`button`,V.className=`acid-mic`,V.setAttribute(`aria-label`,`Hold to talk`),V.appendChild(ce(`mic`));let H=document.createElement(`div`);H.className=`acid-mic-hint`,H.textContent=`Tap to talk`;let U=!1,W=null,G=null,K;function q(e,t){p.dataset.state=e,K!==void 0&&clearTimeout(K),V.classList.toggle(`acid-mic--listening`,e===`listening`),V.classList.toggle(`acid-mic--thinking`,e===`thinking`),V.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),H.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(K=setTimeout(()=>q(`idle`),8e3))}ot()&&(W=st({onPartial:e=>{H.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){G=null,Q(t);return}G===null?q(`idle`,`Didn't hear anything — tap and talk`):q(`idle`,G)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(G=`Mic is blocked — type it below instead`,J.style.display=``):G=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,q(`idle`,G??void 0)}}),V.addEventListener(`click`,()=>{U||(W.listening?W.stop():(G=null,q(`listening`),W.start()))}));let J=document.createElement(`form`);J.className=`acid-fallback`;let Y=document.createElement(`input`);Y.type=`text`,Y.placeholder=`…or type what you want here`,J.appendChild(Y),J.addEventListener(`submit`,e=>{e.preventDefault();let t=Y.value.trim();t&&!U&&(Y.value=``,Q(t))}),ot()?J.style.display=`none`:(V.style.display=`none`,H.textContent=f?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),k.append(A,wt,Tt),f&&k.append(Et),k.append(I,B,N,V,H,J,F),p.append(O,yt,k);let X=[],Ft=de(),It=0,Lt=new o,Z=[],Rt={surface:`web-acid`,history:Lt,conversation:()=>Z,client:()=>i.client};function zt(e,t){let n=Ye(()=>{Je(Rt,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let Bt=null,Vt=null;function Ht(){Vt?.remove(),Vt=null}function Ut(){Ht();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{U||(Ht(),Q(`Continue`,{resume:!0}))}),I.appendChild(e),L(),Vt=e}async function Q(t,n={}){if(U)return;let r=at();F.hidden=r===void 0,N.hidden=!0,Ht(),R(`you`,t);let a=f?T:w,o=be({source:a||`(no effect yet)`,compileSummary:f?a?`OK (playing now)`:`nothing playing yet`:x?`OK — ${C.length} uniforms, ${x.length} bytes`:`nothing compiled yet`});f&&et(X,7);let ne=X.length,ie=n.resume===!0&&!f&&ve(X),ae=f?an?`\n\nPreview: the fixture's real layout (${h?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;Se(X,ie?Ce:`${o}${ae}\n\nUser (spoken): ${t}`),U=!0,V.disabled=!0,q(`thinking`),It+=1;let s,c,oe=T,ce=new te({turn:It,ask:t,sourceBefore:w});Z.push({role:`user`,text:t});let l=null;jt(`Thinking`);let u;if(!f)try{let{table:e,stored:t}=await ke.resolveTable();u=He(e,t!==null)}catch{u=void 0}try{let t=await ye(X,{onThinking:()=>jt(`Thinking…`),onStatus:e=>jt(e),onToolUse:e=>{Mt(),R(`think`,he(e))},onSetScript:e=>Wt(e),onPrompt:e=>ce.onPrompt(e),onTrace:e=>ce.onTrace(e),onCapturePreview:async()=>Zt(r!==void 0),...f?{}:{onListMidi:async()=>Qt(),onSetMidiMapping:async e=>$t(e),onEstimatePerformance:async()=>en()},...r===void 0&&We(Ue(i.client))?{onMeasureOnDevice:async e=>tn(e)}:{},...r===void 0?{onFileBug:ee({surface:`web-acid`,source:()=>w,client:()=>i.client,ai:e,confirm:e=>se({...re(e),trippy:!0})})}:{}},u,f?Ze:Xe,r,f?{...$e,finishAfterScript:nt}:{});Mt(),c=t.outcome;let n=t.text;f&&T===oe?(R(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),q(`idle`),t.outcome===`exhausted`&&(X.length=Math.min(X.length,ne))):t.outcome===`exhausted`?(f?(X.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),R(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(l=R(`agent`,xe(t)),Ut()),q(`idle`,`Stopped before finishing`)):(l=R(`agent`,n||`Done.`),q(`done`))}catch(e){Mt(),s=ft(e),c=`error`,f&&(X.length=Math.min(X.length,ne)),Te(e)?(N.hidden=!1,q(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(l=R(`agent`,f?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${s}`),q(`idle`),!f&&ve(X)&&Ut())}finally{U=!1,V.disabled=!1;let e=l?.textContent??``;for(Z.push({role:`assistant`,text:e});Z.length>40;)Z.shift();let t=ce.finish({reply:e,outcome:c??`complete`,error:s,sourceAfter:w});Lt.push(t),l&&!f&&r===void 0&&zt(l,t.turn),L(),le.record({id:Ft,screen:`acidMode`,effectId:b,effectName:`Acid Mode`,turns:It,errored:s!==void 0,lastError:s,outcome:c,messages:X})}}async function Wt(e){w=e;let t=await m.compile(e);if(!t.ok&&t.compilerUnavailable!==void 0)return D=!0,ne(t.compilerUnavailable);if(D=!1,!t.ok){let e=t.diagnostics[0];return x=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(f){let e=await Jt(t.bytecode,t.uniforms);if(e!==null)return R(`think`,`🔁 Not quite right — trying again`),e}x=t.bytecode,pt=t.warnings??[],C=t.uniforms,T=e,await Xt(t.bytecode,t.uniforms),bt.setManifest(t.uniforms),d.autoBind(b,t.uniforms.filter(Ne).map(e=>e.name)),f||Yt(e);let n=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,r=i.client;if(r?.isConnected){let e=await Gt(r,t.bytecode,t.uniforms);n=e===null?`SENT: uploaded and now playing on your device`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else R(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${n}.${ie(t.warnings)}`}async function Gt(e,t,n){try{await ze(()=>e.submitEffect(b,t,!0)),S=t,mt=l.activeId();let r=n.map(e=>({slot:e.slot,value:Nt.get(e.slot)??e.default}));return r.length>0&&e.setUniforms(r),R(`think`,`📤 Sent it to your lights`),null}catch(e){return R(`think`,`⚠️ Couldn't reach your device`),ft(e)}}let Kt=i.client?.isConnected??!1;function qt(){let e=i.client,t=e?.isConnected??!1,n=je({autoPush:!0,connected:t,wasConnected:Kt,compiled:x,pushed:{fxb:S,device:mt},device:l.activeId()});Kt=t,n&&e&&x&&Gt(e,x,C)}async function Jt(e,t){let n=[];if(h!==null&&_!==null){let r=null;try{r=await a.create(e);for(let e of t)r.setUniform(e.slot,e.default);y!==null&&r.setTopology(y);let i=h.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,i),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(_).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await ke.resolveTable();r=n?.origin===`calibrated`?Fe(e,[Pe(t,Math.max(h?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return ct({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function Yt(e){try{if(await c.get(b))await c.save(b,e);else{let t=new Date().toISOString();await c.createWithId({id:b,name:dt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function Xt(e,t){if(v?.dispose(),v=await a.create(e),E){v.dispose(),v=null;return}for(let e of t)v.setUniform(e.slot,e.default);Pt(t),y!==null&&v.setTopology(y),ht=performance.now(),gt=0}function Zt(e=!1){if(v!==null&&g!==null&&h!==null&&_!==null){let e=(performance.now()-ht)/1e3;v.tick(e,1/60,gt++,h.leds.length),g.setLedColors(v.shadeAll(_))}return e?Ee(O):O.toDataURL(`image/png`)}function Qt(){return Ge.enable().catch(()=>void 0),Ie({uniforms:C,semantics:d.semantics(),bindings:d.bindings(b),midiEnabled:Ge.enabled})}function $t(e){let{applied:t,skipped:n}=Re(e,C);return d.replaceBindings(b,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function en(){if(x===null)return`Nothing compiles yet — author an effect first.`;let e=await Ae(h?h.leds.length:256);return Le(Fe(x,e),{bytecode:x,source:w,warnings:pt})}async function tn(e){let t=x;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:n,stored:r}=await ke.resolveTable(),{values:a,unknown:ee}=Be(e.uniforms,C),o=await Ve(Ue(i.client),{effectId:b,bytecode:t,alreadyRunning:S===t,seconds:e.seconds,uniforms:a,table:n,calibrated:r!==null,predict:e=>{let r=Oe({bytecode:t,ledCount:e,table:n});return{totalMs:r.totalMs,lowMs:r.errorBand.lowMs,highMs:r.errorBand.highMs}}});return o.deployed&&(S=t,mt=l.activeId()),ee.length>0?`${o.text}\n(Ignored unknown uniforms: ${ee.join(`, `)}.)`:o.text}function $(e,t){g?.setMesh(null),h=e,_=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;_[t*3]=n[0],_[t*3+1]=n[1],_[t*3+2]=n[2]}g===null?(g=new pe(O,e),g.showStats=!1,g.setLedColors(new Uint8Array(e.leds.length*3)),g.start()):(g.update(e),g.setLedColors(new Uint8Array(e.leds.length*3))),nn(e,t)}async function nn(e,r){let i=++lt,a=r;a===void 0&&(a=await t(e).catch(()=>void 0)),!(i!==lt||E||h!==e)&&(y=n(e,a),v?.setTopology(y))}function rn(e){vt=requestAnimationFrame(rn);let t=_t===0?16:Math.min(100,e-_t);if(_t=e,v===null||g===null||h===null||_===null)return;let n=(e-ht)/1e3;v.tick(n,t/1e3,gt++,h.leds.length),g.setLedColors(v.shadeAll(_))}let an=!1,on=null;async function sn(){let e=i.client;if(!(!e||e===on)){on=e;try{let t=await qe.ensureLocal(e),n=await oe.get(t);if(E||i.client!==e||!n)return;$(n.map,n.topology),g?.setMesh(n.mesh??null),an=!0}catch{}}}async function cn(){if(f){$(ge(`grid`,{count:240,seed:31,jitterFrac:.04})),sn();return}try{let e=i.selectedMapId??(await oe.list({sort:`updated`}))[0]?.id??null,t=e?await oe.get(e):void 0;if(E)return;t?($(t.map,t.topology),g?.setMesh(t.mesh??null)):$(ge(`tree`,{count:160,seed:3,jitterFrac:.06}))}catch{E||$(ge(`tree`,{count:160,seed:3,jitterFrac:.06}))}}let ln=null,un=m.onStatus(e=>{if(E)return;let t=e.phase===`downloading`?null:ae(e);t&&(ln?.isConnected?ln.textContent=t:ln=R(`think`,t)),e.phase===`ready`&&(ln=null),e.phase===`ready`&&e.recovered&&D&&w&&(D=!1,Wt(w))});return{el:p,onMount:()=>{m.warm(),cn(),vt=requestAnimationFrame(rn),bt.attach(),Bt=Ke(e=>Q(e)),F.hidden=ue(),!f&&!ue()&&R(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{E=!0,Bt?.(),M?.dispose?.(),K!==void 0&&clearTimeout(K),cancelAnimationFrame(vt),Ct(),un(),bt.detach(),W?.stop(),v?.dispose(),g?.stop(),m.dispose(),fe(`Left Acid Mode`)}}}export{x as AcidModeScreen};