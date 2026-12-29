import{Vc as e,bo as t,ct as n,il as r,jc as i,lt as a,ot as o,sl as s,wr as c}from"./app-startup-DFf2TDoA.js";function l(e){let t=Math.max(1,Math.floor(e)),n=[];return t>1&&n.push({start:0,count:t-1,rgb:[.12,.12,.12]}),n.push({start:t-1,count:1,rgb:[0,.8,0]}),n}function u(e=3){let t=Math.max(1,Math.floor(e));return[{start:0,count:t,rgb:[1,0,0]},{start:t,count:t,rgb:[0,1,0]},{start:2*t,count:t,rgb:[0,0,1]}]}function d(e,t){if(!Number.isFinite(e))return 0;let n=Math.max(0,Math.floor(e));return t>0?Math.min(n,t):n}var f=!1;function p(){if(f||typeof document>`u`)return;f=!0;let e=document.createElement(`style`);e.textContent=m,document.head.appendChild(e)}var m=`
.nf {
  max-width: 520px;
  margin: 0 auto;
  /* Side padding of its own: .nf replaces .screen's padding (phone gutter). */
  padding: var(--sp-2) var(--sp-4) var(--sp-8);
  box-sizing: border-box;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--sp-4);
}
.nf p { margin: 0; }
.nf-progress { display: flex; flex-direction: column; gap: var(--sp-2); }
.nf-progress-text { font-size: var(--f-caption); color: var(--text-dim); }
.nf-progress-bar { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: var(--sp-1); }
.nf-progress-bar > i { height: 4px; border-radius: 2px; background: var(--border); }
.nf-progress-bar > i.on { background: var(--accent); }
.nf-title { font-size: var(--f-display); line-height: 1.2; margin: 0; }
.nf-lead { color: var(--text-dim); line-height: 1.5; }
.nf-note { color: var(--text-dim); font-size: var(--f-caption); line-height: 1.45; }
.nf-err {
  color: var(--err); font-size: var(--f-caption); line-height: 1.4;
  border: 1px solid color-mix(in srgb, var(--err) 45%, transparent);
  background: color-mix(in srgb, var(--err) 8%, transparent);
  border-radius: var(--r-ctrl); padding: var(--sp-2) var(--sp-3);
}
.nf-err:empty { display: none; }
.nf-field { display: flex; flex-direction: column; gap: var(--sp-2); }
.nf-field label { font-size: var(--f-caption); color: var(--text-dim); }
.nf-field input {
  font: inherit; color: var(--text); background: var(--surface);
  border: 1px solid var(--border); border-radius: var(--r-ctrl);
  padding: var(--sp-3); min-height: 48px; box-sizing: border-box; width: 100%;
}

/* LED count: one card per output. */
.nf-ports { display: flex; flex-direction: column; gap: var(--sp-3); }
.nf-port {
  display: flex; flex-direction: column; gap: var(--sp-3);
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--r-card);
  padding: var(--sp-4);
}
.nf-port--live { border-color: var(--accent); }
.nf-port-head { display: flex; flex-direction: column; gap: 2px; }
.nf-port-name { font-weight: 600; }
.nf-port-hint { color: var(--text-dim); font-size: var(--f-caption); }
.nf-stepper { display: flex; align-items: center; gap: var(--sp-3); }
.nf-stepper input {
  flex: 1; min-width: 0; text-align: center; font: inherit; font-size: var(--f-title);
  color: var(--text); background: var(--bg); border: 1px solid var(--border);
  border-radius: var(--r-ctrl); padding: var(--sp-2); min-height: 48px; box-sizing: border-box;
}
.nf-stepper .k-btn { min-width: 56px; min-height: 48px; justify-content: center; }

/* Colour order: six full-width rows of three dots. */
.nf-orders { display: flex; flex-direction: column; gap: var(--sp-3); }
.nf-order {
  display: flex; align-items: center; gap: var(--sp-3);
  width: 100%; min-height: 56px; box-sizing: border-box;
  padding: var(--sp-3) var(--sp-4);
  background: var(--surface); color: var(--text);
  border: 1px solid var(--border); border-radius: var(--r-card);
  font: inherit; cursor: pointer; text-align: left;
}
.nf-order:active { background: var(--surface-2); }
.nf-dots { display: inline-flex; gap: var(--sp-2); }
.nf-dot { width: 22px; height: 22px; border-radius: 50%; border: 1px solid rgba(0, 0, 0, 0.25); }
.nf-order-name { color: var(--text-dim); font-size: var(--f-caption); margin-left: auto; }

.nf-actions { display: flex; flex-direction: column; gap: var(--sp-3); margin-top: var(--sp-2); }
.nf-actions > .k-btn { width: 100%; min-height: 48px; }
@media (min-width: 720px) {
  .nf-actions { flex-direction: row-reverse; flex-wrap: wrap; justify-content: flex-start; }
  .nf-actions > .k-btn { width: auto; min-width: 160px; }
}
`,h={R:`#ff4d4d`,G:`#3ccf5a`,B:`#4d7cff`},g=60,_=e=>e.ledType!==`ddp`;function v(e){return e instanceof Error?e.message:String(e)}function y(f){p();let m=document.createElement(`div`);m.className=`screen nf`;let h=t.activeId();h&&n.mark(h);let y=[],x=0,S=new Map,C=0,w=null,T=null,E=!1,D=!1,O=()=>c.client?.isConnected?c.client:null;function k(){return a(y.filter(e=>_(e)&&(S.get(e.channel)??0)>0).map(e=>e.channel))}async function A(e,t,n=`RGB`){let r=O();r&&(w!==null&&w!==e&&await r.setCountingPattern([],w).catch(()=>void 0),w=e,await r.setCountingPattern(t,e,n).catch(()=>void 0))}async function j(){let e=O(),t=w;w=null,e&&t!==null&&await e.setCountingPattern([],t).catch(()=>void 0)}function M(e){j(),f.navigate(e)}function N(e,t,n,r){let i=k(),a=Math.min(C,i.length-1),o=document.createElement(`div`);o.className=`nf-progress`;let s=document.createElement(`div`);s.className=`nf-progress-text`,s.textContent=`Step ${a+1} of ${i.length}`;let c=document.createElement(`div`);c.className=`nf-progress-bar`;for(let e=0;e<i.length;e++){let t=document.createElement(`i`);e<=a&&(t.className=`on`),c.append(t)}o.append(s,c);let l=document.createElement(`h2`);l.className=`nf-title`,l.textContent=e;let u=document.createElement(`p`);u.className=`nf-lead`,u.textContent=t;let d=document.createElement(`div`);d.className=`nf-err`,d.setAttribute(`role`,`alert`);let f=document.createElement(`div`);f.className=`nf-actions`,f.append(...r),m.replaceChildren(o,l,u,...n,d,f)}function P(e){let t=m.querySelector(`.nf-err`);t&&(t.textContent=e)}function F(){C++,T=null,H()}let I=()=>e({label:`Skip setup`,variant:`quiet`,onClick:()=>M(`/effects`)});function L(){let n=c.client?.welcome,r=document.createElement(`input`);r.id=`nf-name`,r.value=t.active()?.label||n?.deviceName||``,r.placeholder=`e.g. Desk lamp`,r.maxLength=32,r.autocomplete=`off`,r.enterKeyHint=`next`;let i=document.createElement(`label`);i.htmlFor=`nf-name`,i.textContent=`Fixture name`;let a=document.createElement(`div`);a.className=`nf-field`,a.append(i,r);let l=e({label:`Next`,onClick:()=>{(async()=>{let e=o(r.value),n=O();if(e&&n&&h&&e!==n.welcome?.deviceName){E=!0,l.disabled=!0,t.rename(h,e);try{let r=await n.setDeviceName(e);t.applyWelcome(h,{mac:r.mac,deviceName:r.deviceName}),t.takePending(h)}catch{}finally{E=!1}}F()})()}});N(`Name your fixture`,`The name shows in the app and when your phone looks for it over Bluetooth.`,[a],[l,I()]),r.addEventListener(`keydown`,e=>{e.key!==`Enter`||s(e)||(e.preventDefault(),l.click())})}function R(){let t=y.filter(_),n=document.createElement(`div`);n.className=`nf-ports`;let i=new Map,a=e=>{for(let[t,n]of i)n.classList.toggle(`nf-port--live`,t===e)};for(let r of t){S.has(r.channel)||S.set(r.channel,r.ledCount>0?r.ledCount:r.channel===0?g:0);let o=document.createElement(`div`);o.className=`nf-port`;let s=document.createElement(`div`);s.className=`nf-port-head`;let c=document.createElement(`div`);c.className=`nf-port-name`,c.textContent=t.length>1?`Output ${r.channel+1}`:`LED strip`;let u=document.createElement(`div`);u.className=`nf-port-hint`,u.textContent=r.gpio>=0?`GPIO ${r.gpio}. Set 0 if nothing is plugged in here.`:`Set 0 if nothing is plugged in here.`,s.append(c,u);let f=document.createElement(`input`);f.type=`number`,f.inputMode=`numeric`,f.min=`0`,x>0&&(f.max=String(x)),f.value=String(S.get(r.channel)??0),f.setAttribute(`aria-label`,`${c.textContent}: number of LEDs`);let p=e=>{let t=d(e,x);S.set(r.channel,t),f.value=String(t),a(r.channel),t>0?A(r.channel,l(t)):j()};f.addEventListener(`change`,()=>p(Number(f.value))),f.addEventListener(`focus`,()=>p(Number(f.value)));let m=e({label:`−`,variant:`quiet`,onClick:()=>p((S.get(r.channel)??0)-1)});m.setAttribute(`aria-label`,`One LED fewer`);let h=e({label:`+`,variant:`quiet`,onClick:()=>p((S.get(r.channel)??0)+1)});h.setAttribute(`aria-label`,`One LED more`);let _=document.createElement(`div`);_.className=`nf-stepper`,_.append(m,f,h),o.append(s,_),i.set(r.channel,o),n.append(o)}let o=document.createElement(`p`);o.className=`nf-note`,o.textContent=x>0?`This fixture drives up to ${x} LEDs per output.`:``;let s=e({label:`Next`,onClick:()=>{(async()=>{let e=O();if(!e){P(`The fixture disconnected. Reconnect it, then try again.`);return}if(![...S.values()].some(e=>e>0)){P(`Set how many LEDs at least one output has.`);return}s.disabled=!0,E=!0;let n=!1;try{for(let r of t){let t=S.get(r.channel)??0;if(t===r.ledCount)continue;let i=await e.setHardwareConfig({channel:r.channel,ledCount:t,commit:!0});y=i.channels.map(e=>({...e})),n||=i.rebootRequired===!0}}catch(e){E=!1,s.disabled=!1,P(`Couldn't save the LED count: ${v(e)}`);return}E=!1,await j(),n&&r(`The fixture is restarting to make room for the LEDs. It reconnects in a few seconds.`),F()})()}});N(`How many LEDs?`,`Change the number until the green LED is the last one on the strip. Everything before it glows dim white.`,[n,o],[s,I()]);let c=t.find(e=>(S.get(e.channel)??0)>0);c&&(a(c.channel),A(c.channel,l(S.get(c.channel))))}function z(t){let n=y.filter(_).length>1?`output ${t+1}`:`the strip`;if(T===null){A(t,u(),`RGB`);let e=document.createElement(`div`);e.className=`nf-orders`;for(let n of i){let r=document.createElement(`button`);r.type=`button`,r.className=`nf-order`,r.setAttribute(`aria-label`,`Pick ${n}`),r.append(b(n));let i=document.createElement(`span`);i.className=`nf-order-name`,i.textContent=n,r.append(i),r.addEventListener(`click`,()=>{T=n,A(t,u(),n),H()}),e.append(r)}N(`Check the colours`,`The first LEDs of ${n} show three colours. Tap the row that matches them, starting from the beginning of the strip.`,[e],[I()]);return}let r=T,a=e({label:`Yes, red, green, blue`,onClick:()=>{(async()=>{let e=O();if(!e){P(`The fixture disconnected. Reconnect it, then try again.`);return}a.disabled=!0;try{y=(await e.setHardwareConfig({channel:t,colorOrder:r,commit:!0})).channels.map(e=>({...e}))}catch(e){a.disabled=!1,P(`Couldn't save the colour order: ${v(e)}`);return}await j(),F()})()}}),o=e({label:`No, pick again`,variant:`quiet`,onClick:()=>{T=null,H()}});N(`Do they read red, green, blue now?`,`The same LEDs should now show red, then green, then blue.`,[b(`RGB`)],[a,o])}function B(){N(`All set`,`The name, LED count and colours are saved on the fixture. Pick an effect to light it up. Mapping it in 3D is optional, for effects that follow its shape.`,[],[e({label:`Choose an effect`,onClick:()=>M(`/effects`)}),e({label:`Map it in 3D`,variant:`quiet`,onClick:()=>M(`/maps`)})])}function V(e){let t=document.createElement(`p`);t.className=`nf-lead`,t.textContent=e,m.replaceChildren(t,I())}function H(){if(D||E)return;if(!O()){V(`Waiting for the fixture to connect…`);return}if(y.length===0){V(`Reading the fixture's outputs…`);return}let e=k(),t=e[Math.min(C,e.length-1)];t.step===`name`?L():t.step===`leds`?R():t.step===`order`?z(t.port):B()}let U=null;async function W(){let e=O();if(!(!e||U===e)){U=e;try{let t=await e.getHardwareConfig();y=t.channels.map(e=>({...e})),x=t.board?.maxLedsPerChannel||t.board?.maxLeds||0,y.some(_)||(y=[{channel:0,gpio:-1,ledType:`ws2812`,colorOrder:`GRB`,ledCount:0}])}catch{y=[{channel:0,gpio:-1,ledType:`ws2812`,colorOrder:`GRB`,ledCount:0}]}H()}}let G=c.subscribe(()=>{D||(O()&&U!==c.client?W():O()||H())});return{el:m,onMount:()=>{H(),W()},onUnmount:()=>{D=!0,G(),j()}}}function b(e){let t=document.createElement(`span`);t.className=`nf-dots`;for(let n of e){let e=document.createElement(`span`);e.className=`nf-dot`,e.style.background=h[n]??`#888`,t.append(e)}return t}export{y as NewFixtureScreen};