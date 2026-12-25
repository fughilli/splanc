import{Es as e,Fl as t,_s as n,bs as r,ls as i}from"./app-startup-DSXEq6fB.js";import{i as a,n as o,r as s,t as c}from"./voicePause-CEDqDpFm.js";import{t as l}from"./settings.css-CI93z3VR.js";var u=!1;function d(){if(u||typeof document>`u`)return;u=!0;let e=document.createElement(`style`);e.textContent=f,document.head.appendChild(e)}var f=`
.aiset-sub { color: var(--text-dim); margin: 0 0 var(--sp-3); line-height: 1.45; }
/* Provider choices: a wrapping grid (>= 8 px gaps), full-width rows on phones. */
.aiset-kinds {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: var(--sp-2);
}
.aiset-kind {
  background: var(--surface-2);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--r-ctrl);
  font: inherit;
  text-align: left;
  padding: 0.6rem var(--sp-3);
  min-height: 44px;
  cursor: pointer;
}
.aiset-kind:hover { border-color: var(--text-dim); }
.aiset-kind.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, var(--surface-2)); font-weight: 600; }
.aiset-status {
  font-size: var(--f-caption);
  color: var(--text-dim);
  margin: 0 0 var(--sp-3);
}
.aiset-status.ok { color: var(--accent); }
.aiset-note {
  font-size: var(--f-caption);
  color: var(--text-dim);
  margin: var(--sp-2) 0 0;
  line-height: 1.4;
}
.aiset-field { display: block; margin: var(--sp-2) 0; }
.aiset-field > span {
  display: block;
  font-size: var(--f-caption);
  color: var(--text-dim);
  margin-bottom: 2px;
}
.aiset-field input, .aiset-field select {
  width: 100%;
  box-sizing: border-box;
  padding: var(--sp-2);
  background: var(--surface, #1a1a1a);
  color: inherit;
  border: 1px solid var(--border);
  border-radius: var(--radius, 8px);
  font: inherit;
}
.aiset-row { display: flex; gap: var(--sp-3); align-items: flex-end; flex-wrap: wrap; }
.aiset-row > .aiset-field { flex: 1 1 200px; margin-bottom: 0; }
.aiset-row > button { flex: 0 0 auto; }
.aiset-progress {
  height: 6px;
  border-radius: 3px;
  background: var(--border);
  overflow: hidden;
  margin: var(--sp-2) 0 0;
}
.aiset-progress > i {
  display: block;
  height: 100%;
  width: 0%;
  background: var(--accent);
  transition: width 0.2s ease;
}
.aiset-progress-text { font-size: var(--f-caption); color: var(--text-dim); margin-top: 4px; }
.aiset-warn {
  color: #f0b429;
  border: 1px solid color-mix(in srgb, #f0b429 40%, transparent);
  border-radius: var(--radius, 8px);
  padding: var(--sp-2);
  margin: var(--sp-2) 0;
}
.aiset-cards {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  margin: var(--sp-2) 0;
  max-height: 340px;
  overflow: auto;
}
.aiset-card {
  border: 1px solid var(--border);
  border-radius: var(--radius, 8px);
  padding: var(--sp-2);
  cursor: pointer;
}
.aiset-card:hover { border-color: var(--text-dim); }
.aiset-card.on { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.aiset-card-name { font-weight: 600; word-break: break-all; }
.aiset-card a { display: inline-block; margin-top: 4px; font-size: var(--f-caption); color: var(--text-dim); }
.aiset-badges { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.aiset-badge {
  font-size: var(--f-caption);
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--border);
  color: var(--text-dim);
}
.aiset-badge.tools { background: var(--accent); color: #000; font-weight: 600; }

/* Per-chip download/load/delete controls */
.aiset-card-head { display: flex; align-items: center; gap: var(--sp-2); }
.aiset-card-head .aiset-card-name { flex: 1 1 auto; }
.aiset-card-ctrls { flex: 0 0 auto; display: flex; gap: 6px; }
.aiset-ctrl {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
}
.aiset-ctrl svg { width: 18px; height: 18px; }
.aiset-ctrl:disabled { cursor: default; opacity: 0.9; }
.aiset-ctrl.blue { color: #4a9eff; border-color: color-mix(in srgb, #4a9eff 45%, var(--border)); }
.aiset-ctrl.green { color: #2fbf5f; border-color: color-mix(in srgb, #2fbf5f 55%, var(--border)); }
.aiset-ctrl.red { color: #e5484d; border-color: color-mix(in srgb, #e5484d 45%, var(--border)); }
.aiset-ctrl.gray { color: var(--text-dim); }
.aiset-ctrl.yellow { color: #f0b429; border-color: color-mix(in srgb, #f0b429 55%, var(--border)); }
.aiset-ctrl.busy {
  position: relative;
  overflow: hidden;
  color: var(--text-dim);
}
.aiset-ctrl.busy::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(
    100deg,
    transparent 20%,
    color-mix(in srgb, var(--accent) 45%, transparent) 50%,
    transparent 80%
  );
  transform: translateX(-100%);
  animation: aiset-shimmer 1.1s ease-in-out infinite;
}
@keyframes aiset-shimmer {
  to { transform: translateX(100%); }
}
.aiset-chip-progress { margin: 6px 0 0; }
.aiset-chip-progress .aiset-progress > i { background: #4a9eff; }

/* Voice card (D-541 PR 8). */
.vset .aiset-field { margin-top: var(--sp-3); }
.vset-row { flex-wrap: wrap; }
.vset-row .settings-row-label { flex: 1 1 14rem; }
.vset-row .settings-row-hint { max-width: 34rem; }
.vset-kokoro { margin-top: var(--sp-2); }
.vset-line { margin: var(--sp-2) 0 0; color: var(--text-dim); font-size: var(--f-caption); }
.vset-actions { display: flex; flex-wrap: wrap; gap: var(--sp-3); margin-top: var(--sp-3); }
.vset-actions[hidden] { display: none; }
.vset-pause { margin-top: var(--sp-4); padding-top: var(--sp-4); border-top: 1px solid var(--border); }
.vset-pause .k-slider { margin-bottom: var(--sp-1); }
.vset-pause .k-slider-head { font-size: inherit; color: var(--text); font-weight: 600; margin-bottom: var(--sp-2); }
.vset-pause .k-slider-val { font-weight: 600; }
.vset-pause input[type="range"] { min-height: 32px; }
.vset-pause-ends { display: flex; justify-content: space-between; gap: var(--sp-3); color: var(--text-dim); font-size: var(--f-caption); }
`;function p(e){let t=e.trim().length;return Math.min(9e3,700+t*62)}function m(e=ee){return{present:(t,n)=>e(p(t),n)}}function ee(e,t){return new Promise(n=>{if(t.aborted)return n();let r=setTimeout(i,e);function i(){clearTimeout(r),t.removeEventListener(`abort`,i),n()}t.addEventListener(`abort`,i)})}function te(e,t){let n=[];for(let r=0;r<=t&&r<e.length;r++){let t=e[r];t.keep||(n=[]),t.mark&&n.push(t.mark)}return n}var ne=class{o;steps=[];current=-1;busy=!1;open=!1;settled=!1;abort=null;narrator;constructor(e){this.o=e,this.narrator=e.narrator??m()}start(){this.stopPresenting(),this.steps=[],this.current=-1,this.open=!0,this.settled=!1,this.render()}add(e){if(this.steps.push(e),this.settled){this.current=this.steps.length-1,this.render();return}this.steps.length-1<=this.current+1&&this.narrator.prepare?.(e.say),this.render(),this.pump()}end(){this.open=!1,this.render()}skip(){this.stopPresenting(),this.settled=!0,this.current=this.steps.length-1,this.render()}show(e){e<0||e>=this.steps.length||(this.stopPresenting(),this.settled=!0,this.current=e,this.render())}replay(){this.steps.length!==0&&(this.stopPresenting(),this.settled=!1,this.current=-1,this.render(),this.pump())}clear(){this.stopPresenting(),this.steps=[],this.current=-1,this.open=!1,this.settled=!1,this.render()}view(){return{steps:this.steps,current:this.current,marks:te(this.steps,this.current),playing:!this.settled&&(this.busy||this.open||this.current<this.steps.length-1)}}stopPresenting(){this.abort?.abort(),this.abort=null,this.busy=!1}async pump(){if(!this.busy){for(;this.current<this.steps.length-1;){this.busy=!0,this.current++;let e=this.steps[this.current],t=this.steps[this.current+1];t&&this.narrator.prepare?.(t.say);let n=new AbortController;this.abort=n,this.render();try{await this.narrator.present(e.say,n.signal)}catch{}if(n.signal.aborted)return;this.abort=null}this.busy=!1,this.render()}}render(){this.o.onView(this.view())}},h=`https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js`,g=`onnx-community/Kokoro-82M-v1.0-ONNX`,_=`https://huggingface.co/${g}/resolve/main/onnx/model_quantized.onnx`,v=92361116,y=`transformers-cache`,b=`kokoro-voices`,x=`
let tts = null;
let chain = Promise.resolve();
self.onmessage = (e) => {
  const m = e.data;
  chain = chain.then(() => handle(m)).catch((err) => {
    self.postMessage({ t: "error", id: m.id, message: String((err && err.message) || err) });
  });
};
async function handle(m) {
  if (m.t === "load") {
    const lib = await import(m.lib);
    tts = await lib.KokoroTTS.from_pretrained(m.model, {
      dtype: m.dtype,
      device: m.device,
      progress_callback: (p) => {
        if (p && p.status === "progress") self.postMessage({ t: "progress", file: p.file, loaded: p.loaded || 0, total: p.total || 0 });
      },
    });
    self.postMessage({ t: "ready" });
  } else if (m.t === "gen") {
    if (!tts) throw new Error("the voice is not loaded");
    const a = await tts.generate(m.text, { voice: m.voice, speed: m.speed });
    const audio = a.audio;
    self.postMessage({ t: "audio", id: m.id, audio: audio, rate: a.sampling_rate }, [audio.buffer]);
  }
}
`,S=class{d;id=`kokoro`;_state=`unknown`;_error=``;_progress={loaded:0,total:v};files=new Map;worker=null;loadWaiters=[];pending=new Map;nextId=1;clips=new Map;listeners=new Set;probing=null;onDisk=!1;constructor(e){this.d=e}get state(){return this._state}get error(){return this._error}get progress(){return this._progress}subscribe(e){return this.listeners.add(e),()=>this.listeners.delete(e)}set(e,t=``){this._state=e,this._error=t;for(let e of[...this.listeners])e()}ready(){return this._state===`ready`}probe(){return this._state===`unknown`?(this.probing??=(async()=>{let e=!1,t=this.d.caches;if(t)try{e=!!await(await t.open(y)).match(_)}catch{e=!1}return this.onDisk=e,this._state===`unknown`&&this.set(e?`cached`:`absent`),this._state})(),this.probing):Promise.resolve(this._state)}download(){return this._state===`ready`?Promise.resolve():this.start(`downloading`)}load(){this._state===`cached`&&this.start(`loading`).catch(()=>void 0)}whenReady(){return this._state===`cached`?this.start(`loading`):this._state===`loading`||this._state===`downloading`?new Promise((e,t)=>this.loadWaiters.push({resolve:e,reject:t})):Promise.resolve()}start(e){let t=new Promise((e,t)=>this.loadWaiters.push({resolve:e,reject:t}));if(this._state===`downloading`||this._state===`loading`)return t;this.files.clear(),this._progress={loaded:0,total:v},this.set(e);let n;try{n=this.d.spawn()}catch(e){return this.fail(e),t}return this.worker=n,n.onmessage=e=>this.onMessage(n,e.data),n.onerror=e=>{this.worker===n&&this.fail(e.message||`the voice worker stopped`)},n.postMessage({t:`load`,lib:h,model:g,dtype:`q8`,device:`wasm`}),t}onMessage(e,t){if(this.worker===e)switch(t.t){case`progress`:{this.files.set(String(t.file),{loaded:Number(t.loaded)||0,total:Number(t.total)||0});let e=0,n=0;for(let t of this.files.values())e+=t.loaded,n+=t.total;this._progress={loaded:e,total:Math.max(n,v)};for(let e of[...this.listeners])e();break}case`ready`:this.onDisk=!!this.d.caches,this.set(`ready`);for(let e of this.loadWaiters.splice(0))e.resolve();break;case`audio`:{let e=Number(t.id),n=this.pending.get(e);this.pending.delete(e),n?.resolve({audio:t.audio,rate:Number(t.rate)||24e3});break}case`error`:{let e=t.id,n=String(t.message??`error`);if(typeof e==`number`&&this.pending.has(e)){let t=this.pending.get(e);this.pending.delete(e),t.reject(Error(n))}else (this._state===`downloading`||this._state===`loading`)&&this.fail(n);break}}}fail(e){let t=e instanceof Error?e.message:String(e);this.dropWorker(),this.set(`failed`,t);for(let e of this.loadWaiters.splice(0))e.reject(Error(t))}dropWorker(){this.worker?.terminate(),this.worker=null;for(let e of this.pending.values())e.reject(Error(`the voice was unloaded`));this.pending.clear(),this.clips.clear()}unload(){if(this.worker){this.dropWorker();for(let e of this.loadWaiters.splice(0))e.reject(Error(`cancelled`));this.set(this.onDisk?`cached`:`absent`)}}async remove(){this.unload();let e=this.d.caches;if(e)try{let t=await e.open(y);for(let e of await t.keys())e.url.includes(`onnx-community/Kokoro-82M-v1.0-ONNX`)&&await t.delete(e);await e.delete(b)}catch{}this.onDisk=!1,this.set(`absent`)}synth(e,t){let n=`${t.voice}|${t.rate}|${e}`,r=this.clips.get(n);if(r)return r;let i=this.worker;if(!i||this._state!==`ready`)return Promise.reject(Error(`the voice is not loaded`));let a=this.nextId++,o=new Promise((n,r)=>{this.pending.set(a,{resolve:n,reject:r}),i.postMessage({t:`gen`,id:a,text:e,voice:t.voice,speed:t.rate})});for(this.clips.set(n,o),o.catch(()=>this.clips.delete(n));this.clips.size>12;)this.clips.delete(this.clips.keys().next().value);return o}prepare(e,t){this.ready()&&this.synth(e,t).catch(()=>void 0)}async speak(e,t,n){if(n.aborted)return;let r=`${t.voice}|${t.rate}|${e}`,i=this.d.stallMs?.(e)??3e4+e.length*200,a,o=await Promise.race([this.synth(e,t),new Promise((e,t)=>{a=setTimeout(()=>t(Error(`the voice took too long`)),i)})]).finally(()=>clearTimeout(a));this.clips.delete(r),!n.aborted&&await this.d.audio.play(o.audio,o.rate,n)}stop(){this.d.audio.stop()}unlock(){this.d.audio.unlock()}};function C(){let e=null,t=null,n=()=>{if(e)return e;let t=globalThis.AudioContext??globalThis.webkitAudioContext;return e=t?new t:null,e};return{play(e,r,i){return new Promise(a=>{let o=n();if(!o||i.aborted)return a();o.state===`suspended`&&o.resume().catch(()=>void 0);let s=o.createBuffer(1,e.length,r);s.copyToChannel(e,0);let c=o.createBufferSource();c.buffer=s,c.connect(o.destination),t=c;let l=!1,u=()=>{l||(l=!0,clearTimeout(f),i.removeEventListener(`abort`,d),t===c&&(t=null),a())},d=()=>{try{c.stop()}catch{}u()};c.onended=u,i.addEventListener(`abort`,d);let f=setTimeout(u,s.duration*1e3+3e3);c.start()})},stop(){try{t?.stop()}catch{}t=null},unlock(){let e=n();e&&e.state===`suspended`&&e.resume().catch(()=>void 0)}}}function re(){let e=globalThis;return typeof Worker<`u`&&typeof WebAssembly<`u`&&!!(e.AudioContext||e.webkitAudioContext)}function w(){let e=typeof navigator<`u`?navigator.deviceMemory:void 0;return typeof e==`number`&&e>0&&e<=2}var T;function E(){return T===void 0?re()?(T=new S({spawn:()=>{let e=URL.createObjectURL(new Blob([x],{type:`text/javascript`})),t=new Worker(e,{type:`module`,name:`kokoro`});return setTimeout(()=>URL.revokeObjectURL(e),6e4),t},audio:C(),caches:typeof caches<`u`?caches:null}),T.probe(),T):T=null:T}var D=[{id:`af_heart`,label:`Heart (US English, female)`},{id:`af_bella`,label:`Bella (US English, female)`},{id:`af_nicole`,label:`Nicole (US English, female, soft)`},{id:`am_michael`,label:`Michael (US English, male)`},{id:`am_fenrir`,label:`Fenrir (US English, male)`},{id:`bf_emma`,label:`Emma (UK English, female)`},{id:`bm_george`,label:`George (UK English, male)`},{id:`bm_fable`,label:`Fable (UK English, male)`}],O={"0.85":`Slower`,1:`Normal`,"1.15":`Faster`,"1.3":`Fastest`},k=`splanc.voice`;function ie(){return{speak:!1,engine:`kokoro`,kokoroVoice:`af_heart`,rate:1}}function A(e){let t=ie();if(!e||typeof e!=`object`)return t;let n=e,r=typeof n.rate==`number`&&Number.isFinite(n.rate)?Math.min(2,Math.max(.5,n.rate)):t.rate,i=typeof n.kokoroVoice==`string`&&D.some(e=>e.id===n.kokoroVoice)?n.kokoroVoice:t.kokoroVoice;return{speak:n.speak===!0,engine:n.engine===`system`?`system`:`kokoro`,kokoroVoice:i,rate:r}}var j=null,M=new Set;function N(){if(j)return j;let e=null;try{let t=localStorage.getItem(k);e=t?JSON.parse(t):null}catch{e=null}return j=A(e),j}function P(e){let t=A({...N(),...e});j=t;try{localStorage.setItem(k,JSON.stringify(t))}catch{}for(let e of M)e(t);return t}function F(e){return M.add(e),()=>M.delete(e)}function I(e){let t=e.replace(/```[\s\S]*?(```|$)/g,` `);return t=t.replace(/`([^`]*)`/g,`$1`),t=t.replace(/!\[([^\]]*)\]\([^)]*\)/g,`$1`),t=t.replace(/\[([^\]]+)\]\([^)]*\)/g,`$1`),t=t.replace(/https?:\/\/\S+/g,`a link`),t=t.replace(/^\s{0,3}#{1,6}\s+/gm,``),t=t.replace(/^\s*>\s?/gm,``),t=t.replace(/^\s*[-*+]\s+/gm,``),t=t.replace(/(\*\*|__)(.+?)\1/g,`$2`),t=t.replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g,`$1$2`),t=t.replace(/\|/g,` `),t=t.split(/\n+/).map(e=>e.trim()).filter(Boolean).map(e=>/[.!?:;,]$/.test(e)?e:e+`.`).join(` `),t.replace(/\s+/g,` `).trim()}function L(e,t=220){let n=e.replace(/\s+/g,` `).trim();if(!n)return[];let r=n.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g)??[n],i=[],a=``,o=e=>{let t=e.trim();t&&i.push(t)};for(let e of r){let n=e.trim();for(;n.length>t;){let e=n.lastIndexOf(`, `,t);e<t/3&&(e=n.lastIndexOf(` `,t)),e<t/3&&(e=t),o(a),a=``,o(n.slice(0,e+ +(n[e]===`,`))),n=n.slice(e+1).trim()}a&&a.length+1+n.length>t?(o(a),a=n):a=a?`${a} ${n}`:n}return o(a),i}var R=/Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Ralph|Kathy|Grandma|Grandpa|Eddy|Flo|Reed|Rocko|Sandy|Shelley/;function z(e,t=`en-US`){let n=t.slice(0,2),r=null,i=-99;for(let a of e){let e=(a.lang||``).slice(0,2)===n?10:0;(a.lang||``)===t&&(e+=2),/premium|enhanced|neural|natural/i.test(a.name)&&(e+=5),/^(Samantha|Daniel|Karen|Moira|Ava|Zoe|Evan|Allison|Tom|Serena|Google US English|Google UK English)/.test(a.name)&&(e+=3),a.localService&&(e+=1),R.test(a.name)&&(e-=30),e>i&&(i=e,r=a)}return r}function B(e=typeof speechSynthesis<`u`?speechSynthesis:null){return!e||typeof SpeechSynthesisUtterance>`u`?null:{id:`system`,ready:()=>!0,speak(t,n,r){return new Promise((i,a)=>{if(r.aborted)return i();let o=new SpeechSynthesisUtterance(t),s=z(e.getVoices(),typeof navigator<`u`&&navigator.language||`en-US`);s&&(o.voice=s,o.lang=s.lang),o.rate=1.05*n.rate;let c=!1,l=e=>{c||(c=!0,clearTimeout(d),r.removeEventListener(`abort`,u),e&&e!==`interrupted`&&e!==`canceled`?a(Error(e)):i())},u=()=>{e.cancel(),l()};o.onend=()=>l(),o.onerror=e=>l(e.error);let d=setTimeout(()=>l(),3e3+t.length*120);r.addEventListener(`abort`,u),e.resume(),e.speak(o)})},stop:()=>e.cancel(),unlock(){try{let t=new SpeechSynthesisUtterance(``);t.volume=0,e.speak(t)}catch{}}}}var V=class{d;chain=Promise.resolve();epoch=0;current=null;settings;constructor(e){this.d=e,this.settings=e.settings??N}enabled(){return this.settings().speak&&this.engine()!==null}available(){return this.d.system!==null||this.d.kokoro!==null}engine(){let e=this.settings(),t=this.d.kokoro;if(e.engine===`kokoro`&&t){if(t.ready())return t;t.state===`cached`&&t.load()}return this.d.system??(t?.ready()?t:null)}async warm(){this.settings().engine===`kokoro`&&await this.d.kokoro?.whenReady().catch(()=>void 0)}engineId(){return this.engine()?.id??null}opts(){let e=this.settings();return{rate:e.rate,voice:e.kokoroVoice}}say(e,t){let n=L(e);if(!this.enabled()||n.length===0)return Promise.resolve();let r=this.epoch,i=this.chain.then(async()=>{for(let e=0;e<n.length;e++){if(r!==this.epoch||t?.aborted)return;let i=this.engine();if(!i||!this.settings().speak)return;let a=n[e+1];a&&i.prepare?.(a,this.opts());let o=new AbortController;this.current=o;let s=()=>o.abort();t?.addEventListener(`abort`,s);try{await i.speak(n[e],this.opts(),o.signal)}finally{t?.removeEventListener(`abort`,s),this.current===o&&(this.current=null)}}});return this.chain=i.catch(()=>void 0),i}prepare(e){if(!this.enabled())return;let t=L(e)[0];t&&this.engine()?.prepare?.(t,this.opts())}stop(){this.epoch++,this.current?.abort(),this.current=null,this.d.system?.stop(),this.d.kokoro?.stop()}unlock(){this.d.kokoro?.unlock?.(),this.d.system?.unlock?.()}};function H(e,t=m()){return{present:async(n,r)=>{if(!e.enabled()||!n.trim())return t.present(n,r);try{await e.say(n,r)}catch{r.aborted||await t.present(n,r)}},prepare:t=>e.prepare(t)}}var U=null;function W(){return U??=new V({system:B(),kokoro:E()}),U}var G=`Hello! This is how replies and code walkthroughs will sound.`;function K(){if(t())return!0;let e=globalThis;return!!(e.SpeechRecognition||e.webkitSpeechRecognition)}function q(e){return`${Math.round(e/1e6)} MB`}function J(t,n={}){let r=document.createElement(`div`);r.className=`vset-kokoro`;let a=document.createElement(`p`);a.className=`vset-line`;let o=document.createElement(`div`);o.className=`aiset-progress`;let s=document.createElement(`i`);o.appendChild(s);let c=document.createElement(`div`);c.className=`vset-actions`,r.append(a,o,c);let l=``;function u(){let r=t.state;if(o.hidden=r!==`downloading`,r===`downloading`){let e=t.progress;s.style.width=`${Math.round(100*e.loaded/Math.max(1,e.total))}%`,a.textContent=`Downloading the Kokoro voice… ${q(e.loaded)} of ${q(e.total)}. You can keep working.`}else r===`unknown`?a.textContent=`Checking for the Kokoro voice…`:r===`absent`?a.textContent=`Not on this device yet. Kokoro downloads once (about 115 MB) and then runs here, offline. Until then the system voice reads.`+(w()?` This device reports little memory: Kokoro may be slow or fail here.`:``):r===`loading`?a.textContent=`Loading the Kokoro voice…`:r===`cached`?a.textContent=`Downloaded. It loads the first time it speaks.`:r===`ready`?a.textContent=`Downloaded and ready.`:a.textContent=`The Kokoro voice didn't load (${t.error||`unknown error`}). The system voice reads meanwhile.`;if(r===l)return;l=r;let u=[];if(r===`absent`||r===`failed`){let a=typeof navigator<`u`&&navigator.onLine===!1;u.push(i({label:r===`failed`?`Try again`:`Download (115 MB)`,icon:`download`,variant:`primary`,disabled:a,onClick:()=>{n.speaker?.unlock(),t.download().then(()=>{e(`The Kokoro voice is ready.`),n.onReady?.()},n=>{t.state===`failed`&&e(`Kokoro didn't download: ${n instanceof Error?n.message:String(n)}`,{error:!0})})}}))}else r===`downloading`?u.push(i({label:`Cancel`,variant:`quiet`,onClick:()=>t.unload()})):(r===`cached`||r===`ready`)&&(n.speaker&&u.push(Y(n.speaker)),u.push(i({label:`Remove`,icon:`trash`,variant:`quiet`,onClick:()=>void t.remove().then(()=>e(`Removed the Kokoro voice from this device.`))})));c.replaceChildren(...u),c.hidden=u.length===0}let d=t.subscribe(u);return u(),t.probe().then(u),{el:r,dispose:d}}function Y(e){return i({label:`Test voice`,icon:`play`,variant:`quiet`,onClick:()=>{e.unlock(),e.stop();let t=N().speak;t||P({speak:!0}),e.warm().then(()=>e.say(G)).finally(()=>{t||P({speak:!1})})}})}function X(e,t,n){let r=document.createElement(`div`);r.className=`settings-row vset-row`;let i=document.createElement(`div`);i.className=`settings-row-label`;let a=document.createElement(`div`);a.className=`settings-row-name`,a.textContent=e;let o=document.createElement(`div`);o.className=`settings-row-hint`,o.textContent=t,i.append(a,o);let s=document.createElement(`div`);return s.className=`settings-row-ctl`,s.appendChild(n),r.append(i,s),r}function Z(e,t,n){let r=document.createElement(`div`);r.className=`settings-seg`,r.setAttribute(`role`,`radiogroup`);for(let[i,a]of e){let e=document.createElement(`button`);e.type=`button`,e.textContent=a,e.setAttribute(`role`,`radio`),e.setAttribute(`aria-checked`,String(i===t)),i===t&&e.classList.add(`on`),e.addEventListener(`click`,()=>n(i)),r.appendChild(e)}return r}function Q(e,t,n,r){let i=document.createElement(`label`);i.className=`aiset-field`;let a=document.createElement(`span`);a.textContent=e;let o=document.createElement(`select`);for(let[e,r]of Object.entries(t)){let t=document.createElement(`option`);t.value=e,t.textContent=r,e===n&&(t.selected=!0),o.appendChild(t)}return o.addEventListener(`change`,()=>r(o.value)),i.append(a,o),i}function $(e){let t=document.createElement(`p`);return t.className=`aiset-note`,t.textContent=e,t}function ae(){let e=document.createElement(`div`);e.className=`vset-pause`;let t=r({label:`Pause before I respond`,min:500,max:c,step:250,value:s(),format:o,onInput:e=>void a(e),onChange:e=>void a(e)});t.input.setAttribute(`aria-label`,`Pause before I respond, in seconds`),t.input.setAttribute(`aria-valuetext`,o(s())),t.input.addEventListener(`input`,()=>t.input.setAttribute(`aria-valuetext`,o(Number(t.input.value))));let n=document.createElement(`div`);n.className=`vset-pause-ends`,n.setAttribute(`aria-hidden`,`true`);let i=document.createElement(`span`);i.textContent=`Quick · ${o(500)}`;let l=document.createElement(`span`);l.textContent=`Patient · ${o(c)}`,n.append(i,l);let u=document.createElement(`p`);return u.className=`vset-line`,u.textContent=`How long you can stop talking before the voice agent acts on what you said. Raise it if it jumps in mid-thought. Tapping the mic again while it listens sends straight away.`,e.append(t.el,n,u),e}function oe(e,t={}){let n=t.speaker??W(),r=t.kokoro===void 0?E():t.kokoro,i=e(`Voice`);i.classList.add(`vset`);let a=document.createElement(`div`);i.appendChild(a);let o=null;function s(e){P(e),e.speak===!1&&n.stop(),(e.speak===!1||e.engine===`system`)&&r?.unload(),c()}function c(){o?.(),o=null;let e=N(),t=[];if(!n.available())t.push($(`This browser can't speak (no speech synthesis or Web Audio).`));else{t.push(X(`Read replies aloud`,`Chat replies and code walkthroughs in the effect editor (also the speaker button under the chat).`,Z([[!1,`Off`],[!0,`On`]],e.speak,e=>{n.unlock(),s({speak:e})})));let i=r?[[`kokoro`,`Kokoro`],[`system`,`System voice`]]:[[`system`,`System voice`]];if(t.push(X(`Voice`,r?`Kokoro is a natural voice that runs on this device; System is the device's built-in voice.`:`Kokoro can't run in this browser; the system voice reads.`,Z(i,r?e.engine:`system`,e=>s({engine:e})))),r&&e.engine===`kokoro`){let i=J(r,{speaker:n});o=i.dispose,t.push(i.el);let a={};for(let e of D)a[e.id]=e.label;t.push(Q(`Kokoro voice`,a,e.kokoroVoice,e=>s({kokoroVoice:e})))}else{let e=document.createElement(`div`);e.className=`vset-actions`,e.appendChild(Y(n)),t.push(e)}t.push(Q(`Speed`,O,String(e.rate),e=>s({rate:Number(e)})))}K()&&t.push(ae()),t.push($(K()?`Push to talk: hold the mic under the editor chat and speak, or tap it once and it sends after the pause set above. Your browser turns the speech into text (Chrome uses Google's service, Safari and the iOS app use Apple's); no Splanc server or API key is involved.`:`Push to talk needs speech recognition, which this browser doesn't have (Chrome, Edge and Safari do).`)),a.replaceChildren(...t)}return c(),i}function se(t,r){return l(),d(),new Promise(a=>{let o=`closed`,s=null,c=n(`Read replies aloud`,{onClose:()=>{s?.dispose(),a(o)}});c.body.classList.add(`vset-sheet`);let l=document.createElement(`p`);l.textContent=`The default voice is Kokoro, a natural voice that runs on this device. It needs a one-time download of about 115 MB, kept on this device afterwards. Until it's downloaded, your device's system voice reads.`;let u=document.createElement(`p`);u.className=`aiset-note`,u.textContent=w()?`This device reports little memory: Kokoro may be slow or fail here. The system voice works everywhere.`:`On a phone, use Wi-Fi for the download. You can remove it any time in Settings ▸ AI ▸ Voice.`;let d=document.createElement(`div`);d.className=`vset-actions vset-actions--sheet`,d.append(i({label:`Download Kokoro (115 MB)`,icon:`download`,variant:`primary`,onClick:()=>{o=`download`,r.unlock(),t.download().then(()=>e(`The Kokoro voice is ready.`),n=>{t.state===`failed`&&e(`Kokoro didn't download: ${n instanceof Error?n.message:String(n)}`,{error:!0})}),s=J(t,{onReady:()=>c.close()}),d.replaceChildren(i({label:`Done`,variant:`quiet`,onClick:()=>c.close()})),c.body.insertBefore(s.el,d)}}),i({label:`Use the system voice for now`,variant:`quiet`,onClick:()=>{o=`system`,c.close()}})),c.body.append(l,u,d)})}export{F as a,P as c,d,N as i,E as l,oe as n,I as o,W as r,H as s,se as t,ne as u};