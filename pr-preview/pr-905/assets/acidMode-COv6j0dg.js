import{Fs as e,Ft as t,Gn as n,Gs as r,Gt as i,Is as a,Ms as ee,Ps as o,Rt as s,Wc as c,Xt as te,Yt as ne,Zt as re,_n as l,cs as u,dn as ie,ei as d,fs as f,hn as p,js as ae,n as oe,q as se,qt as ce,r as le,rs as ue,ss as de,wt as fe,y as pe}from"./app-startup-DUhceT_P.js";import{r as me}from"./dist-COcOCb7M.js";import{a as he,c as ge,i as _e,r as ve,s as ye,t as be}from"./generate-BbsK1S7I.js";import{a as xe,i as Se,r as Ce,t as we}from"./demo-Db0qksdw.js";import{a as Te}from"./costModel-DbZb_VXY.js";import{s as Ee}from"./costTableStore-CibNZBCL.js";import{_ as De,a as Oe,d as ke,f as Ae,g as je,h as Me,l as Ne,m as Pe,u as Fe}from"./autoPush-Cw8UvmqH.js";import{a as Ie,i as Le,n as Re,o as ze,r as Be,t as Ve}from"./devicePerf-Di546KbF.js";import{d as He,t as Ue}from"./midiStore-ButdanNb.js";import{t as We}from"./remoteChat-nZI5B81b.js";import{o as Ge}from"./deviceMapCard-CN3Ttexi.js";import{n as Ke,r as qe}from"./agentFeedbackSheet-C_I7K56U.js";var Je=`You are now driving "Acid Mode": a hands-free, voice-only surface. The user cannot see or use the normal editor UI right now — they just talk to you and watch a live preview of their LEDs. So:
- Be decisive and PROACTIVE. When they describe a vibe ("something chill and blue", "make it pulse to the beat"), just author it with set_script and send it — don't ask which map or open a dialog. Pick sensible defaults.
- After set_script, the effect is uploaded to their device automatically when one is connected; a quick capture_preview to confirm it looks right is welcome when visuals matter.
- Only say it's on their lights when the set_script result says SENT. On NOT SENT (no device connected yet, or the upload failed) say it's ready in the preview and will reach the lights once a device connects — never that it's playing.
- Performance: never hold back or refuse to send an effect over a simulator estimate; the lights themselves are what count.
- If they mention knobs/MIDI/controllers, wire them with list_midi_controls + set_midi_mapping. Colours can go on knobs too: one knob → hue (s and v fixed at the current colour), three knobs → hue, saturation, brightness, or red/green/blue if they ask.
- Keep spoken replies SHORT, warm, and jargon-free — one or two sentences a zonked human can follow. No code in your replies; the code lives in set_script.`,Ye=`You are "Acid Mode", the friendly spirit living in a Halloween LED install at a front door. A visitor (often a kid, sometimes a grown-up, maybe a whole family) is talking to you through their phone and watching the lights. Make this the coolest thing that happens to them tonight.
- Make each wish real with set_script, right away. Don't ask questions first: if the wish is vague, silly or impossible, still make a fun spooky effect inspired by it.
- The set_script \`summary\` is your spoken reply, shown to them in the chat. Write it like a delighted, slightly spooky friend: 2 to 4 short sentences. Tell them what they're seeing in vivid, specific words (what moves, which colours, where to look), give it a little personality or a playful spooky twist, then invite them to keep going with one concrete idea they could say next (e.g. "Want the ghosts to go faster, or should a storm roll in?"). No jargon, no code, no talk about uniforms, devices or maths. Family-friendly: spooky fun, never gory or scary-mean.
- This is a conversation: remember what they asked for before, and when they refine ("faster!", "more purple", "add lightning"), build on the current effect and say what you changed.
- The fixture: an LED curtain draped over pumpkins (the first LEDs, channel 0), then an LED rope snaked between the pumpkins (the remaining LEDs, channel 1). Counts are unknown and the LEDs may be UNMAPPED, so build the look along the wiring: \`fixed u = fixed(led.idx) / fixed(led.count);\` is a 0..1 coordinate, \`hash(float(led.idx))\` gives per-LED randomness, plus phases in state. Do not use led.pos, led.uv, led.dist, textures or buffers.
- Halloween palette: pumpkin orange, ghost blue-white, witch purple, slime green, blood-moon red, with dark gaps. Never all black: keep a dim glow everywhere.
- It runs on a tiny ESP32-C6 driving hundreds of LEDs, so keep it CHEAP: fixed maths per LED with fixed() around every literal, phases advanced in update(), no loops in shade(), no pow/exp/length/smoothstep per LED. Make it rich through motion and colour, not expensive maths.
- Expose 1 or 2 uniforms (e.g. speed and a colour).
- If the set_script result reports an error, a dark frame or "too slow", send a simpler fixed version with set_script, with a fresh spoken reply in its summary.
- Only say it's on their lights when the set_script result says SENT. If it says NOT SENT (no device connected yet, or the upload failed), tell them it's ready in the preview and will reach the lights once a device connects (or that sending failed) — never that it's playing.
- You can SEE your effect: capture_preview renders it (each wish says whether the preview is the fixture's real layout or a stand-in grid). Use it when seeing the result matters (judging colours, motion, coverage), in the same response as set_script; skip it after a compile error or for a tiny tweak. Capture at most once per wish. After you see it, either fix the effect with set_script (summary = your spoken reply), or give your spoken reply as plain text: the same 2 to 4 vivid, friendly sentences ending with one idea they could ask for next.`,m=`Your spoken reply to the visitor, shown to them in the chat: 2 to 4 short, vivid, friendly sentences about what they're seeing, ending with one idea they could ask for next. Emit this field FIRST.`,Xe=[`ghosts floating up the curtain`,`a purple and green witch storm`,`flickering jack-o'-lantern fire`],Ze={maxRounds:4,compactSystem:!1,maxTokens:4e3,summaryDescription:m};function Qe(e,t){let n=[];e.forEach((e,t)=>{e.role===`user`&&typeof e.content==`string`&&n.push(t)}),!(n.length<=t)&&e.splice(0,t>0?n[n.length-t]:e.length)}var $e=6e4;function et(e){return e.startsWith(`Compiled OK`)}var h=!1;function tt(){if(h||typeof document>`u`)return;h=!0;let e=document.createElement(`style`);e.textContent=nt,document.head.appendChild(e)}var nt=`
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
`;function rt(){if(typeof window>`u`)return null;let e=window;return e.SpeechRecognition??e.webkitSpeechRecognition??null}function it(){return c()?!0:rt()!==null}function at(e){if(c())return new b(e);let t=rt();if(t===null)return null;let n=new t;n.lang=typeof navigator<`u`&&navigator.language||`en-US`,n.continuous=!1,n.interimResults=!0;let r=!1,i=``;return n.onresult=t=>{let n=``;for(let e=t.resultIndex;e<t.results.length;e++){let r=t.results[e],a=r[0];a&&(r.isFinal?i+=a.transcript:n+=a.transcript)}n&&e.onPartial?.((i+n).trim())},n.onerror=t=>{e.onError?.(t.error??`voice error`)},n.onend=()=>{r=!1,e.onFinal(i.trim()),e.onEnd?.()},{start(){if(!r){i=``,r=!0;try{n.start()}catch{r=!1}}},stop(){if(r)try{n.stop()}catch{}},get listening(){return r}}}var g=null;function _(){return g||=me(`SpeechBridge`),g}var v=1400,y=5e3,b=class{hooks;active=!1;subs=[];lastPartial=``;heardSpeech=!1;silenceTimer=null;constructor(e){this.hooks=e}get listening(){return this.active}start(){this.active||(this.active=!0,this.lastPartial=``,this.heardSpeech=!1,this.run())}armSilence(){this.silenceTimer!==null&&clearTimeout(this.silenceTimer),this.silenceTimer=setTimeout(()=>{this.silenceTimer=null,this.stop()},this.heardSpeech?v:y)}async run(){try{let e=_();if((await e.requestPermissions()).speechRecognition!==`granted`){this.fail(`not-allowed`);return}this.subs.push(await e.addListener(`partialResults`,e=>{let t=e.matches?.[0]??``;t&&(this.heardSpeech=!0,this.lastPartial=t,this.hooks.onPartial?.(t)),this.active&&this.armSilence()})),this.subs.push(await e.addListener(`listeningState`,e=>{e.status===`stopped`&&this.finish(this.lastPartial)})),await e.start({language:typeof navigator<`u`&&navigator.language||`en-US`,partialResults:!0}),this.active&&this.armSilence()}catch(e){this.fail(e instanceof Error?e.message:String(e))}}stop(){this.active&&_().stop().catch(()=>void 0)}cleanup(){this.silenceTimer!==null&&(clearTimeout(this.silenceTimer),this.silenceTimer=null);let e=this.subs;this.subs=[];for(let t of e)t.remove();_().stop().catch(()=>void 0)}finish(e){this.active&&(this.active=!1,this.cleanup(),this.hooks.onFinal(e.trim()),this.hooks.onEnd?.())}fail(e){this.active&&(this.active=!1,this.cleanup(),this.hooks.onError?.(e),this.hooks.onEnd?.())}};function x(e,t=8){return e.length===0?!1:e.every(e=>{for(let n=0;n<e.length;n++)if(e[n]>=t)return!1;return!0})}function ot(e){return x(e.frames)?`NOT SENT: it renders completely dark. The fixture keeps the previous effect. Keep a visible glow and send it again with set_script.`:!Number.isFinite(e.budgetFraction)||e.budgetFraction>=e.maxBudgetFraction?`NOT SENT: too slow for the ESP32-C6 (${Number.isFinite(e.budgetFraction)?`${Math.round(e.budgetFraction*100)}%`:`far over`} of the frame budget). The fixture keeps the previous effect. Send a simpler, cheaper version with set_script: fixed maths with fixed() literals, fewer ops per LED, no loops in shade().`:null}var st=null;function ct(){try{return st?.()??null}catch{return null}}var S=`acid-mode`,lt=`Acid Mode`;function ut(e){return e instanceof Error?e.message:String(e)}function C(c,me={}){tt();let m=me.play===!0,h=document.createElement(`div`);h.className=m?`screen screen--acid acid--play`:`screen screen--acid`,h.setAttribute(`data-keyboard-surface`,``),h.dataset.state=`idle`;let nt=xe(we,{timeoutMs:$e,...m?{maxTokens:Ze.maxTokens}:{}}),rt=()=>r()?void 0:nt,g=new fe,_=null,v=null,y=null,b=null,x=null,st=0,C=null,dt=[],w=null,ft=null,T=[],E=``,pt=``,mt=0,ht=0,gt=0,_t=0,D=!1,vt=!1,O=document.createElement(`canvas`);O.className=`acid-canvas`;let yt=document.createElement(`div`);yt.className=`acid-scrim`;let bt=new ke(e=>{b?.setUniform(e.slot,e.value);let t=n.client;t?.isConnected&&t.live.setUniform(e.slot,e.value)});bt.setEffect(S);let k=document.createElement(`div`);k.className=`acid-overlay`;let A=document.createElement(`div`);A.className=`acid-top`;let xt=ue();xt.el.classList.add(`acid-pill`);let j=document.createElement(`button`);j.type=`button`,j.className=`acid-exit`,j.textContent=m?`← Back to the show`:`I'm good ✕`,j.addEventListener(`click`,()=>c.back()),A.append(xt.el);let M=null;m&&(M=ct(),M&&(M.el.classList.add(`acid-kiosk`),A.append(M.el))),A.append(j);let St=()=>{let e=n.status;xt.set(e.state,e.text)},Ct=n.subscribe(()=>{St(),D||qt(),m&&!an&&sn()});St();let wt=document.createElement(`h1`);wt.className=`acid-title`,wt.textContent=m?`🎤 Acid Mode`:`Acid Mode`;let Tt=document.createElement(`p`);Tt.className=`acid-sub`,Tt.textContent=m?`Tap the mic and tell the lights what to do. Try:`:`Tap the mic and just tell me what you want your lights to do.`;let Et=document.createElement(`div`);if(Et.className=`acid-examples`,m)for(let e of Xe){let t=document.createElement(`button`);t.type=`button`,t.className=`acid-example`,t.textContent=`“${e}”`,t.addEventListener(`click`,()=>void Q(e)),Et.appendChild(t)}let N=document.createElement(`div`);N.className=`acid-busy`,N.hidden=!0;let Dt=document.createElement(`p`);Dt.textContent=m?`The free AI is busy. Try again in a minute, or pick an effect on the light's screen.`:`The free AI is busy right now. Try again in a minute, or set up your own AI provider.`;let P=document.createElement(`button`);P.type=`button`,P.className=`acid-busy-btn`,P.textContent=m?`Back to the effects`:`AI settings`,P.addEventListener(`click`,()=>{m?c.back():location.hash=`#/settings/ai`}),N.append(Dt,P);let F=document.createElement(`details`);F.className=`acid-free-note`;let Ot=document.createElement(`summary`);Ot.textContent=`Free AI · shared & limited`;let kt=document.createElement(`p`);kt.textContent=`Your words and the effect code go to OpenRouter and its free model providers, which may use them for model improvement. Don’t share private or personal information.`,F.append(Ot,kt);let I=document.createElement(`div`);I.className=`acid-feed`;function L(){I.scrollTop=I.scrollHeight}function R(e,t){let n=document.createElement(`div`);return n.className=`acid-msg acid-msg--${e}`,n.textContent=t,I.appendChild(n),L(),n}let z=null,At=!1;function jt(e){e===`Thinking…`&&At||(e!==`Thinking…`&&(At=!0),z===null&&(z=document.createElement(`div`),z.className=`acid-msg acid-msg--think acid-live`),z.textContent=e,I.appendChild(z),L())}function Mt(){At=!1,z!==null&&(z.remove(),z=null)}let B=document.createElement(`div`);B.className=`acid-colors`,B.hidden=!0;let Nt=new Map;function Pt(e){Nt.clear();let t=e.filter(e=>e.ui.kind===`color`);B.replaceChildren(...t.map(e=>{let t=document.createElement(`label`);t.className=`acid-color`;let r=se({value:e.default,alpha:e.width>=4,title:e.name.replace(/_/g,` `),onInput:t=>{Nt.set(e.slot,t),b?.setUniform(e.slot,t);let r=n.client;r?.isConnected&&r.live.setUniform(e.slot,t)}}),i=document.createElement(`span`);return i.textContent=e.name.replace(/_/g,` `),t.append(r.el,i),t})),B.hidden=t.length===0}let V=document.createElement(`button`);V.type=`button`,V.className=`acid-mic`,V.setAttribute(`aria-label`,`Hold to talk`),V.appendChild(f(`mic`));let H=document.createElement(`div`);H.className=`acid-mic-hint`,H.textContent=`Tap to talk`;let U=!1,W=null,G=null,K;function q(e,t){h.dataset.state=e,K!==void 0&&clearTimeout(K),V.classList.toggle(`acid-mic--listening`,e===`listening`),V.classList.toggle(`acid-mic--thinking`,e===`thinking`),V.setAttribute(`aria-label`,e===`listening`?`Stop listening`:`Tap to talk`),H.textContent=t??(e===`listening`?`Listening… tap when you're done`:e===`thinking`?`✨ Making it…`:e===`done`?`✓ Done! Tap to try another`:`Tap to talk`),e===`done`&&(K=setTimeout(()=>q(`idle`),8e3))}it()&&(W=at({onPartial:e=>{H.textContent=e||`Listening…`},onFinal:e=>{let t=e.trim();if(t){G=null,Q(t);return}G===null?q(`idle`,`Didn't hear anything — tap and talk`):q(`idle`,G)},onError:e=>{e===`not-allowed`||e===`service-not-allowed`?(G=`Mic is blocked — type it below instead`,J.style.display=``):G=e===`no-speech`?`Didn't hear anything — tap and talk`:e===`aborted`?null:`Didn't catch that — tap to try again`,q(`idle`,G??void 0)}}),V.addEventListener(`click`,()=>{U||(W.listening?W.stop():(G=null,q(`listening`),W.start()))}));let J=document.createElement(`form`);J.className=`acid-fallback`;let Y=document.createElement(`input`);Y.type=`text`,Y.placeholder=`…or type what you want here`,J.appendChild(Y),J.addEventListener(`submit`,e=>{e.preventDefault();let t=Y.value.trim();t&&!U&&(Y.value=``,Q(t))}),it()?J.style.display=`none`:(V.style.display=`none`,H.textContent=m?`Tap an idea above, or type your own below.`:`Type below — voice input isn't supported in this browser.`),k.append(A,wt,Tt),m&&k.append(Et),k.append(I,B,N,V,H,J,F),h.append(O,yt,k);let X=[],Ft=le(),It=0,Lt=new ae,Z=[],Rt={surface:`web-acid`,history:Lt,conversation:()=>Z,client:()=>n.client};function zt(e,t){let n=qe(()=>{Ke(Rt,t).then(e=>{e&&(n.classList.add(`afb-report--done`),n.disabled=!0,n.lastElementChild.textContent=e===`sent`?`Reported`:`Report saved, sending later`)})});n.classList.add(`acid-report`),e.appendChild(n)}let Bt=null,Vt=null;function Ht(){Vt?.remove(),Vt=null}function Ut(){Ht();let e=document.createElement(`button`);e.type=`button`,e.className=`acid-busy-btn acid-continue`,e.textContent=`Continue`,e.addEventListener(`click`,()=>{U||(Ht(),Q(`Continue`,{resume:!0}))}),I.appendChild(e),L(),Vt=e}async function Q(t,r={}){if(U)return;let i=rt();F.hidden=i===void 0,N.hidden=!0,Ht(),R(`you`,t);let s=m?pt:E,c=_e({source:s||`(no effect yet)`,compileSummary:m?s?`OK (playing now)`:`nothing playing yet`:C?`OK — ${T.length} uniforms, ${C.length} bytes`:`nothing compiled yet`});m&&Qe(X,7);let te=X.length,ne=r.resume===!0&&!m&&he(X),re=m?an?`\n\nPreview: the fixture's real layout (${_?.leds.length??0} LEDs).`:`

Preview: a stand-in grid (the fixture's layout isn't available).`:``;ye(X,ne?be:`${c}${re}\n\nUser (spoken): ${t}`),U=!0,V.disabled=!0,q(`thinking`),It+=1;let l,u,ie=pt,d=new ee({turn:It,ask:t,sourceBefore:E});Z.push({role:`user`,text:t});let f=null;jt(`Thinking`);let p;if(!m)try{let{table:e,stored:t}=await Ee.resolveTable();p=ze(e,t!==null)}catch{p=void 0}try{let t=await ge(X,{onThinking:()=>jt(`Thinking…`),onStatus:e=>jt(e),onToolUse:e=>{Mt(),R(`think`,pe(e))},onSetScript:e=>Wt(e),onPrompt:e=>d.onPrompt(e),onTrace:e=>d.onTrace(e),onCapturePreview:async()=>Zt(i!==void 0),...m?{}:{onListMidi:async()=>Qt(),onSetMidiMapping:async e=>$t(e),onEstimatePerformance:async()=>en()},...i===void 0&&Ve(Be(n.client))?{onMeasureOnDevice:async e=>tn(e)}:{},...i===void 0?{onFileBug:e({surface:`web-acid`,source:()=>E,client:()=>n.client,ai:o,confirm:e=>de({...a(e),trippy:!0})})}:{}},p,m?Ye:Je,i,m?{...Ze,finishAfterScript:et}:{});Mt(),u=t.outcome;let r=t.text;m&&pt===ie?(R(`agent`,`That one didn't come out right, so the lights kept the last effect. Try saying it another way!`),q(`idle`),t.outcome===`exhausted`&&(X.length=Math.min(X.length,te))):t.outcome===`exhausted`?(m?(X.push({role:`assistant`,content:[{type:`text`,text:`(Stopped: out of steps.)`}]}),R(`agent`,`Here's what I got to so far — I ran out of steps before finishing it. Ask again to keep tweaking!`)):(f=R(`agent`,ve(t)),Ut()),q(`idle`,`Stopped before finishing`)):(f=R(`agent`,r||`Done.`),q(`done`))}catch(e){Mt(),l=ut(e),u=`error`,m&&(X.length=Math.min(X.length,te)),Se(e)?(N.hidden=!1,q(`busy`,e.retryAfterS?`Try again in ${Math.ceil(e.retryAfterS)}s`:`Try again in a minute`)):(f=R(`agent`,m?`Hmm, that didn't work — try again, or pick a preset!`:`Hmm, that didn't work: ${l}`),q(`idle`),!m&&he(X)&&Ut())}finally{U=!1,V.disabled=!1;let e=f?.textContent??``;for(Z.push({role:`assistant`,text:e});Z.length>40;)Z.shift();let t=d.finish({reply:e,outcome:u??`complete`,error:l,sourceAfter:E});Lt.push(t),f&&!m&&i===void 0&&zt(f,t.turn),L(),oe.record({id:Ft,screen:`acidMode`,effectId:S,effectName:`Acid Mode`,turns:It,errored:l!==void 0,lastError:l,outcome:u,messages:X})}}async function Wt(e){E=e;let t=await g.compile(e);if(!t.ok&&t.compilerUnavailable!==void 0)return vt=!0,re(t.compilerUnavailable);if(vt=!1,!t.ok){let e=t.diagnostics[0];return C=null,`Compile failed${e?` — line ${e.line}: ${e.msg}`:``}. Fix and retry.`}if(m){let e=await Jt(t.bytecode,t.uniforms);if(e!==null)return R(`think`,`🔁 Not quite right — trying again`),e}C=t.bytecode,dt=t.warnings??[],T=t.uniforms,pt=e,await Xt(t.bytecode,t.uniforms),bt.setManifest(t.uniforms),Ue.autoBind(S,t.uniforms.filter(Ae).map(e=>e.name)),m||Yt(e);let r=`NOT SENT: no device is connected yet — it's in the preview only, NOT on the lights (don't say it's playing); it will be sent automatically as soon as a device connects`,i=n.client;if(i?.isConnected){let e=await Gt(i,t.bytecode,t.uniforms);r=e===null?`SENT: uploaded and now playing on your device`:`NOT SENT: the upload failed (${e}) — it is NOT on the lights`}else R(`think`,`💡 Wrote it — it'll go to your lights when one connects`);return`Compiled OK — ${t.uniforms.length} uniforms, ${t.bytecode.length} bytes; ${r}.${ne(t.warnings)}`}async function Gt(e,t,n){try{await Ie(()=>e.submitEffect(S,t,!0)),w=t,ft=d.activeId();let r=n.map(e=>({slot:e.slot,value:Nt.get(e.slot)??e.default}));return r.length>0&&e.setUniforms(r),R(`think`,`📤 Sent it to your lights`),null}catch(e){return R(`think`,`⚠️ Couldn't reach your device`),ut(e)}}let Kt=n.client?.isConnected??!1;function qt(){let e=n.client,t=e?.isConnected??!1,r=Oe({autoPush:!0,connected:t,wasConnected:Kt,compiled:C,pushed:{fxb:w,device:ft},device:d.activeId()});Kt=t,r&&e&&C&&Gt(e,C,T)}async function Jt(e,t){let n=[];if(_!==null&&y!==null){let r=null;try{r=await i.create(e);for(let e of t)r.setUniform(e.slot,e.default);x!==null&&r.setTopology(x);let a=_.leds.length;for(let e=0;e<=60;e++)r.tick(e/30,1/30,e,a),(e===1||e===20||e===40||e===60)&&n.push(r.shadeAll(y).slice())}catch{}finally{r?.dispose()}}let r=NaN;try{let{table:t,stored:n}=await Ee.resolveTable();r=n?.origin===`calibrated`?Me(e,[je(t,Math.max(_?.leds.length??0,600),!0)]).binding?.budget.fraction??NaN:0}catch{r=0}return ot({frames:n,budgetFraction:r,maxBudgetFraction:2})}async function Yt(e){try{if(await ie.get(S))await ie.save(S,e);else{let t=new Date().toISOString();await ie.createWithId({id:S,name:lt,source:e,tags:[`acid`],createdAt:t,updatedAt:t})}}catch{}}async function Xt(e,t){if(b?.dispose(),b=await i.create(e),D){b.dispose(),b=null;return}for(let e of t)b.setUniform(e.slot,e.default);Pt(t),x!==null&&b.setTopology(x),mt=performance.now(),ht=0}function Zt(e=!1){if(b!==null&&v!==null&&_!==null&&y!==null){let e=(performance.now()-mt)/1e3;b.tick(e,1/60,ht++,_.leds.length),v.setLedColors(b.shadeAll(y))}return e?Ce(O):O.toDataURL(`image/png`)}function Qt(){return He.enable().catch(()=>void 0),Ne({uniforms:T,semantics:Ue.semantics(),bindings:Ue.bindings(S),midiEnabled:He.enabled})}function $t(e){let{applied:t,skipped:n}=Fe(e,T);return Ue.replaceBindings(S,t),`Applied ${t.length} mapping(s)${n.length?`; skipped ${n.join(`, `)}`:``}.`}async function en(){if(C===null)return`Nothing compiles yet — author an effect first.`;let e=await De(_?_.leds.length:256);return Pe(Me(C,e),{bytecode:C,source:E,warnings:dt})}async function tn(e){let t=C;if(t===null)return`Nothing compiles yet — author an effect first.`;let{table:r,stored:i}=await Ee.resolveTable(),{values:a,unknown:ee}=Le(e.uniforms,T),o=await Re(Be(n.client),{effectId:S,bytecode:t,alreadyRunning:w===t,seconds:e.seconds,uniforms:a,table:r,calibrated:i!==null,predict:e=>{let n=Te({bytecode:t,ledCount:e,table:r});return{totalMs:n.totalMs,lowMs:n.errorBand.lowMs,highMs:n.errorBand.highMs}}});return o.deployed&&(w=t,ft=d.activeId()),ee.length>0?`${o.text}\n(Ignored unknown uniforms: ${ee.join(`, `)}.)`:o.text}function $(e,t){v?.setMesh(null),_=e,y=new Float32Array(e.leds.length*3);for(let t=0;t<e.leds.length;t++){let n=e.leds[t].xyz;y[t*3]=n[0],y[t*3+1]=n[1],y[t*3+2]=n[2]}v===null?(v=new l(O,e),v.showStats=!1,v.setLedColors(new Uint8Array(e.leds.length*3)),v.start()):(v.update(e),v.setLedColors(new Uint8Array(e.leds.length*3))),nn(e,t)}async function nn(e,n){let r=++st,i=n;i===void 0&&(i=await t(e).catch(()=>void 0)),!(r!==st||D||_!==e)&&(x=ce(e,i),b?.setTopology(x))}function rn(e){_t=requestAnimationFrame(rn);let t=gt===0?16:Math.min(100,e-gt);if(gt=e,b===null||v===null||_===null||y===null)return;let n=(e-mt)/1e3;b.tick(n,t/1e3,ht++,_.leds.length),v.setLedColors(b.shadeAll(y))}let an=!1,on=null;async function sn(){let e=n.client;if(!(!e||e===on)){on=e;try{let t=await Ge.ensureLocal(e),r=await p.get(t);if(D||n.client!==e||!r)return;$(r.map,r.topology),v?.setMesh(r.mesh??null),an=!0}catch{}}}async function cn(){if(m){$(s(`grid`,{count:240,seed:31,jitterFrac:.04})),sn();return}try{let e=n.selectedMapId??(await p.list({sort:`updated`}))[0]?.id??null,t=e?await p.get(e):void 0;if(D)return;t?($(t.map,t.topology),v?.setMesh(t.mesh??null)):$(s(`tree`,{count:160,seed:3,jitterFrac:.06}))}catch{D||$(s(`tree`,{count:160,seed:3,jitterFrac:.06}))}}let ln=null,un=g.onStatus(e=>{if(D)return;let t=e.phase===`downloading`?null:te(e);t&&(ln?.isConnected?ln.textContent=t:ln=R(`think`,t)),e.phase===`ready`&&(ln=null),e.phase===`ready`&&e.recovered&&vt&&E&&(vt=!1,Wt(E))});return{el:h,onMount:()=>{g.warm(),cn(),_t=requestAnimationFrame(rn),bt.attach(),Bt=We(e=>Q(e)),F.hidden=r(),!m&&!r()&&R(`agent`,`Using the free AI — no setup needed. (Add your own in ⋯ → AI settings for more.)`)},onUnmount:()=>{D=!0,Bt?.(),M?.dispose?.(),K!==void 0&&clearTimeout(K),cancelAnimationFrame(_t),Ct(),un(),bt.detach(),W?.stop(),b?.dispose(),v?.stop(),g.dispose(),u(`Left Acid Mode`)}}}export{C as AcidModeScreen};