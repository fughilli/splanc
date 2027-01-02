import{Jl as e,K as t,Nr as n,X as r,Y as i,Yl as a,Z as o,ar as s,au as c,bn as l,cr as u,du as d,ir as f,lr as ee,lu as p,nr as m,or as h,os as g,qt as te,rr as _,sr as v,su as ne,ur as y,uu as re,xn as ie}from"./app-startup-DpsDGW1h.js";import{n as ae,r as oe,t as se}from"./brightnessSetpoint-ChxWou1X.js";var b=!1;function x(){if(b||typeof document>`u`)return;b=!0;let e=document.createElement(`style`);e.textContent=S,document.head.appendChild(e)}var S=`
.screen--cc .cc-group { margin-bottom: var(--sp-4); }
.cc-group + .cc-group { margin-top: var(--sp-4); }
.cc-legend {
  font-size: var(--f-caption);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-dim);
  margin: 0 0 var(--sp-2);
}
.cc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) 0;
}
.cc-row.cc-full { display: block; }
.cc-row-name { font-weight: 600; }
.cc-row-hint { color: var(--text-dim); font-size: var(--f-caption); }
.cc-row-ctl { flex: 0 0 auto; display: flex; align-items: center; gap: var(--sp-2); }
.cc-unsure {
  margin: 0 0 var(--sp-3);
  padding: var(--sp-3);
  border: 1px solid var(--warn);
  border-radius: var(--r-2, 8px);
}
.cc-hint { color: var(--text-dim); font-size: var(--f-caption); margin: var(--sp-1) 0 var(--sp-2); }

.cc-select {
  background: var(--surface-2, rgba(255,255,255,0.06));
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--r-2, 8px);
  padding: var(--sp-1) var(--sp-2);
  font: inherit;
}

.cc-plot {
  display: block;
  width: 100%;
  max-width: 360px;
  margin: 0 auto var(--sp-2);
  border: 1px solid var(--border);
  border-radius: var(--r-2, 8px);
  touch-action: none; /* let the pointer drag the curve, not scroll */
  cursor: crosshair;
}

.cc-push { display: flex; flex-direction: column; gap: var(--sp-2); }

/* Save (floppy) button: flips green on a successful commit, until the next edit. */
.cc-save.cc-save--ok {
  background: #1f7a3d;
  border-color: #2e9d52;
  color: #fff;
}

.cc-sim-row { margin: var(--sp-1) 0; }
.cc-sim-cap { color: var(--text-dim); font-size: var(--f-caption); margin-bottom: 2px; }
.cc-sim-bar {
  display: block;
  width: 100%;
  height: 26px;
  border-radius: var(--r-1, 4px);
  border: 1px solid var(--border);
  image-rendering: pixelated;
}
`,C=[`R`,`G`,`B`],w=[`#ff5d5d`,`#57d16a`,`#5d8bff`],T=200;function E(a){x();let s=g.activeId(),u=r(s),y=h(u),b=n.client?.isConnected?se(n.client.welcome):null,S=b??ae(s),w=!0,E=!1,D=!1,O=null,k=document.createElement(`div`);k.className=`screen screen--cc`;let M=document.createElement(`h1`);M.className=`screen-headline`,M.textContent=`Color correction`;let N=document.createElement(`p`);N.className=`screen-sub`;let P=s?g.get(s):null;N.textContent=P?`Gamma & white balance for ${P.label}. Saved on this device.`:`Gamma & white balance for the LED strip. Connect a device to push live.`;let F=null,z=document.createElement(`p`);z.className=`cc-unsure`;let B=e=>{F=e,z.textContent=e??``,z.hidden=!e};B(null),k.append(M,N,z);let V=document.createElement(`canvas`);V.className=`cc-plot`;let H=new ce,U=document.createElement(`div`),W=!1,G=new t(U,(e,t)=>{let r=n.client;r?.isConnected&&r.live.setUniform(e,t)});async function le(e){let t=n.client;if(!t?.isConnected){d(`Connect a device first`,{error:!0});return}e.disabled=!0;try{let e=await te(ie);if(!e.ok){d(`Color test failed to compile`,{error:!0});return}await t.submitEffect(l,e.bytecode,!0),G.setManifest(e.uniforms),W=!0;let n=G.values();n.length&&t.setUniforms(n),Q(),d(`Color test loaded — tune the gradient below`)}catch{d(`Couldn't load the color test`,{error:!0})}finally{e.disabled=!1}}let K=0;function q(e){let t=n.client;t?.isConnected&&t.setColorCorrection({gamma:u.gamma,luminance:u.luminance,commit:e}).catch(()=>void 0)}function ue(){w&&(window.clearTimeout(K),K=window.setTimeout(()=>q(!1),T))}function de(){E=!0,D=!1,O?.classList.remove(`cc-save--ok`)}function fe(){E=!1,D=!0,B(null),y=h(u),O?.classList.add(`cc-save--ok`)}async function pe(){F&&n.client?.isConnected&&!await re({title:`Replace the lamp's curves?`,message:`The lamp may have its own saved curves, and they may differ from the ones shown here. Saving replaces them.`,confirmLabel:`Save`})||await J()}async function J(){let e=n.client;if(!e?.isConnected)return d(`No device connected`,{error:!0}),!1;try{await e.setColorCorrection({gamma:u.gamma,luminance:u.luminance,commit:!0})}catch{return d(`Save failed`,{error:!0}),!1}return fe(),d(`Saved to device`),!0}function me(){u=h(y),o(s,u);let e=n.client;e?.isConnected&&e.setColorCorrection({gamma:u.gamma,luminance:u.luminance,commit:!1}).catch(()=>void 0),E=!1,D=!1,A(V,u),H.draw(u),Q()}async function he(){if(!E||!(n.client?.isConnected??!1))return!0;let e=await p({title:`Unsaved changes`,message:`Save your color-correction changes to the device before leaving?`+(F?` This replaces the lamp's own curves, which may differ from the ones shown here.`:``),choices:[{id:`save`,label:`Save`,variant:`primary`},{id:`discard`,label:`Discard`,variant:`danger`}]});return e===null?!1:e===`save`?await J():(me(),!0)}let Y=0;function ge(){window.clearTimeout(Y),Y=window.setTimeout(()=>{let e=n.client;e?.isConnected&&e.setBrightness(S).catch(()=>void 0)},T)}function X(e){A(V,u),H.draw(u),o(s,u),de(),e&&Q(),ue()}let Z=document.createElement(`div`);function Q(){Z.replaceChildren(ye(),_e(),be(),xe(),ve(),Se())}function _e(){let e=I(`Brightness`),t=document.createElement(`div`);return t.className=`cc-hint`,t.textContent=`Master output dimmer for the whole strip, applied after the curves below. `+(b===null?`This lamp returns to full brightness when it restarts. `:`The lamp keeps this level after a restart, at 5 % or more. `)+`The performance test also drops this to 0 while it measures, then restores your level.`,e.append(t),e.append(R(c({label:`Output level`,min:0,max:1,step:.01,value:S,format:e=>`${Math.round(e*100)}%`,onInput:e=>{S=e,oe(s,e),ge()}}).el)),e}function ve(){let t=I(`Color test`),n=document.createElement(`div`);n.className=`cc-hint`,n.textContent=`Load a two-tone gradient onto the strip to check color reproduction under the current curves. Set the endpoint colors, the span length (e.g. 10 vs 100 LEDs), and where it starts — to probe voltage droop along the run.`,t.append(n);let r=e({label:W?`Reload color test`:`Load color test`,block:!0,onClick:()=>void le(r)});if(t.append(r,U),!W){let e=document.createElement(`div`);e.className=`cc-hint`,e.textContent=`The gradient controls appear here once loaded.`,t.append(e)}return t}function ye(){let e=I(`Profile`),t=document.createElement(`select`);t.className=`cc-select`;let n=ee(u);for(let e of _){let r=document.createElement(`option`);r.value=e.id,r.textContent=e.label,e.id===n&&(r.selected=!0),t.appendChild(r)}if(n===null){let e=document.createElement(`option`);e.value=`__custom`,e.textContent=`Custom`,e.selected=!0,t.appendChild(e)}return t.addEventListener(`change`,()=>{let e=_.find(e=>e.id===t.value);e&&(u=h(e.profile),X(!0))}),e.append(L(`Preset`,`Start from a built-in curve, then tune below.`,t)),e}function be(){let e=I(`Gamma`);e.append(V);let t=document.createElement(`div`);t.className=`cc-hint`,t.textContent=`Drag a curve to reshape that channel's gamma, or use the sliders. Higher gamma darkens the midtones (fixes washed-out output); 1.0 is linear.`,e.append(t);for(let t=0;t<3;t++)e.append(R(c({label:`${C[t]} gamma`,min:m,max:6,step:.05,value:u.gamma[t],format:e=>e.toFixed(2),onInput:e=>{u.gamma[t]=e,X(!1)}}).el));return e}function xe(){let e=I(`White balance`),t=document.createElement(`div`);t.className=`cc-hint`,t.textContent=`Attenuate each channel toward the dimmest so full white renders neutral. The brightest channel sits at 100%.`,e.append(t);let n=f(u);for(let t=0;t<3;t++)e.append(R(c({label:`${C[t]} level`,min:.1,max:1,step:.01,value:n[t],format:e=>`${Math.round(e*100)}%`,onInput:e=>{u.luminance[t]=1/Math.max(.01,e),X(!1)},onChange:()=>Q()}).el));return e}function Se(){let t=I(`Device`),r=n.client?.isConnected??!1,i=ne({on:w,label:`Live update`,onChange:e=>{w=e,w&&q(!1)}});t.append(L(`Live update`,`Push curve edits to the strip as you make them.`,i.el));let a=e({label:r?`Save to device`:`Connect a device to save`,icon:`save`,block:!0,disabled:!r,onClick:()=>void pe()});if(a.classList.add(`cc-save`),D&&!E&&a.classList.add(`cc-save--ok`),O=a,t.append(a),!r){let e=document.createElement(`div`);e.className=`cc-hint`,e.textContent=`You can still preview curves offline; they'll be saved and pushed on connect.`,t.append(e)}return t}j(V,()=>u,(e,t,n)=>{let r=f(u)[e];u.gamma[e]=v(t,n,r),X(!1)},()=>Q()),k.append(Z,H.el),Q(),A(V,u),H.draw(u);async function $(){let e=n.client;if(e?.isConnected)try{let t=await e.getColorCorrection(),n=i({gamma:[t.gammaR,t.gammaG,t.gammaB],luminance:[t.lumR,t.lumG,t.lumB]},r(s));u=n.profile,B(n.unsure),y=h(u),o(s,u),E=!1,D=!1,A(V,u),H.draw(u),Q()}catch{}}return n.client?.isConnected&&(b===null&&n.client.setBrightness(S).catch(()=>void 0),$()),{el:k,beforeLeave:he,onUnmount:()=>{window.clearTimeout(K),window.clearTimeout(Y)}}}function D(e,t,n){let r=Math.min(3,Math.max(1,window.devicePixelRatio||1));e.width=Math.round(t*r),e.height=Math.round(n*r),e.style.aspectRatio=`${t} / ${n}`;let i=e.getContext(`2d`);return i?(i.setTransform(r,0,0,r,0,0),i):null}var O=320,k=220;function A(e,t){let n=D(e,O,k);if(!n)return;let r=O-20,i=k-20,a=e=>10+e*r,o=e=>10+(1-e)*i;n.clearRect(0,0,O,k),n.fillStyle=`rgba(255,255,255,0.03)`,n.fillRect(10,10,r,i),n.strokeStyle=`rgba(255,255,255,0.10)`,n.lineWidth=1,n.beginPath();for(let e=1;e<4;e++)n.moveTo(a(e/4),o(0)),n.lineTo(a(e/4),o(1)),n.moveTo(a(0),o(e/4)),n.lineTo(a(1),o(e/4));n.stroke(),n.strokeStyle=`rgba(255,255,255,0.25)`,n.setLineDash([4,4]),n.beginPath(),n.moveTo(a(0),o(0)),n.lineTo(a(1),o(1)),n.stroke(),n.setLineDash([]);for(let e=0;e<3;e++){n.strokeStyle=w[e],n.lineWidth=2,n.beginPath();for(let r=0;r<=64;r++){let i=r/64,s=y(t,e,i);r===0?n.moveTo(a(i),o(s)):n.lineTo(a(i),o(s))}n.stroke();let r=.5,i=y(t,e,r);n.fillStyle=w[e],n.beginPath(),n.arc(a(r),o(i),5,0,Math.PI*2),n.fill(),n.strokeStyle=`rgba(0,0,0,0.5)`,n.lineWidth=1,n.stroke()}}function j(e,t,n,r){let i=O-20,a=k-20,o=-1,s=t=>{let n=e.getBoundingClientRect(),r=(t.clientX-n.left)/n.width*O,o=(t.clientY-n.top)/n.height*k;return{x:Math.min(1,Math.max(0,(r-10)/i)),y:Math.min(1,Math.max(0,1-(o-10)/a))}};e.addEventListener(`pointerdown`,r=>{let{x:i,y:a}=s(r),c=t(),l=0,u=1/0;for(let e=0;e<3;e++){let t=Math.abs(y(c,e,i)-a);t<u&&(u=t,l=e)}o=l,e.setPointerCapture(r.pointerId),n(o,i,a),r.preventDefault()}),e.addEventListener(`pointermove`,e=>{if(o<0)return;let{x:t,y:r}=s(e);n(o,t,r)});let c=t=>{if(!(o<0)){o=-1;try{e.releasePointerCapture(t.pointerId)}catch{}r()}};e.addEventListener(`pointerup`,c),e.addEventListener(`pointercancel`,c)}var M=256,N=26,ce=class{el;rampIn=document.createElement(`canvas`);rampFwd=document.createElement(`canvas`);rampRev=document.createElement(`canvas`);hueIn=document.createElement(`canvas`);hueFwd=document.createElement(`canvas`);constructor(){this.el=I(`Palette transfer simulator`);let e=document.createElement(`div`);e.className=`cc-hint`,e.textContent=`How the curves remap colors. Forward is what the strip shows for a given input; reverse is the correction undone (the input needed for a linear result).`,this.el.append(e,P(`Grayscale — input`,this.rampIn),P(`Grayscale — on device (forward)`,this.rampFwd),P(`Grayscale — reverse`,this.rampRev),P(`Hue sweep — input`,this.hueIn),P(`Hue sweep — on device (forward)`,this.hueFwd))}draw(e){let[t,n,r]=s(e),i=u(t),a=u(n),o=u(r),c=(e,t,n)=>[e,t,n];this.paint(this.rampIn,e=>c(e,e,e)),this.paint(this.rampFwd,e=>c(t[e],n[e],r[e])),this.paint(this.rampRev,e=>c(i[e],a[e],o[e])),this.paint(this.hueIn,e=>F(e/255)),this.paint(this.hueFwd,e=>{let[i,a,o]=F(e/255);return c(t[i],n[a],r[o])})}paint(e,t){let n=D(e,M,N);if(!n)return;let r=n.createImageData(M,1);for(let e=0;e<M;e++){let[n,i,a]=t(e);r.data[e*4]=n,r.data[e*4+1]=i,r.data[e*4+2]=a,r.data[e*4+3]=255}let i=document.createElement(`canvas`);i.width=M,i.height=1,i.getContext(`2d`)?.putImageData(r,0,0),n.imageSmoothingEnabled=!1,n.drawImage(i,0,0,M,1,0,0,M,N)}};function P(e,t){t.className=`cc-sim-bar`;let n=document.createElement(`div`);n.className=`cc-sim-row`;let r=document.createElement(`div`);return r.className=`cc-sim-cap`,r.textContent=e,n.append(r,t),n}function F(e){let t=Math.floor(e*6),n=e*6-t,r=1*(1-n*1),i=1*(1-(1-n)*1),a=0,o=0,s=0;switch(t%6){case 0:[a,o,s]=[1,i,0];break;case 1:[a,o,s]=[r,1,0];break;case 2:[a,o,s]=[0,1,i];break;case 3:[a,o,s]=[0,r,1];break;case 4:[a,o,s]=[i,0,1];break;default:[a,o,s]=[1,0,r];break}return[Math.round(a*255),Math.round(o*255),Math.round(s*255)]}function I(e){let t=a();t.classList.add(`cc-group`);let n=document.createElement(`div`);return n.className=`cc-legend`,n.textContent=e,t.appendChild(n),t}function L(e,t,n){let r=document.createElement(`div`);r.className=`cc-row`;let i=document.createElement(`div`);i.className=`cc-row-label`;let a=document.createElement(`div`);a.className=`cc-row-name`,a.textContent=e;let o=document.createElement(`div`);o.className=`cc-row-hint`,o.textContent=t,i.append(a,o);let s=document.createElement(`div`);return s.className=`cc-row-ctl`,s.appendChild(n),r.append(i,s),r}function R(e){let t=document.createElement(`div`);return t.className=`cc-row cc-full`,t.appendChild(e),t}export{E as ColorCorrectionScreen};