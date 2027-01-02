import{Jl as e,K as t,Nr as n,X as r,Y as i,Z as a,ar as o,as as s,bn as c,cr as l,cu as u,ir as d,iu as f,lr as ee,lu as te,nr as p,or as m,ou as ne,ql as h,qt as re,rr as g,sr as _,ur as v,uu as y,xn as ie}from"./app-startup-DA5kGsiA.js";import{n as b,t as ae}from"./brightnessSetpoint-Csr1oZ6v.js";var x=!1;function oe(){if(x||typeof document>`u`)return;x=!0;let e=document.createElement(`style`);e.textContent=S,document.head.appendChild(e)}var S=`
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
`,C=[`R`,`G`,`B`],w=[`#ff5d5d`,`#57d16a`,`#5d8bff`],T=200;function E(e){oe();let o=s.activeId(),l=r(o),v=m(l),x=ae(o),S=!0,w=!1,E=!1,D=null,O=document.createElement(`div`);O.className=`screen screen--cc`;let k=document.createElement(`h1`);k.className=`screen-headline`,k.textContent=`Color correction`;let j=document.createElement(`p`);j.className=`screen-sub`;let M=o?s.get(o):null;j.textContent=M?`Gamma & white balance for ${M.label}. Saved on this device.`:`Gamma & white balance for the LED strip. Connect a device to push live.`;let P=null,F=document.createElement(`p`);F.className=`cc-unsure`;let z=e=>{P=e,F.textContent=e??``,F.hidden=!e};z(null),O.append(k,j,F);let B=document.createElement(`canvas`);B.className=`cc-plot`;let V=new N,H=document.createElement(`div`),U=!1,W=new t(H,(e,t)=>{let r=n.client;r?.isConnected&&r.live.setUniform(e,t)});async function G(e){let t=n.client;if(!t?.isConnected){y(`Connect a device first`,{error:!0});return}e.disabled=!0;try{let e=await re(ie);if(!e.ok){y(`Color test failed to compile`,{error:!0});return}await t.submitEffect(c,e.bytecode,!0),W.setManifest(e.uniforms),U=!0;let n=W.values();n.length&&t.setUniforms(n),$(),y(`Color test loaded — tune the gradient below`)}catch{y(`Couldn't load the color test`,{error:!0})}finally{e.disabled=!1}}let K=0;function q(e){let t=n.client;t?.isConnected&&t.setColorCorrection({gamma:l.gamma,luminance:l.luminance,commit:e}).catch(()=>void 0)}function ce(){S&&(window.clearTimeout(K),K=window.setTimeout(()=>q(!1),T))}function le(){w=!0,E=!1,D?.classList.remove(`cc-save--ok`)}function ue(){w=!1,E=!0,z(null),v=m(l),D?.classList.add(`cc-save--ok`)}async function de(){P&&n.client?.isConnected&&!await te({title:`Replace the lamp's curves?`,message:`The lamp may have its own saved curves, and they may differ from the ones shown here. Saving replaces them.`,confirmLabel:`Save`})||await J()}async function J(){let e=n.client;if(!e?.isConnected)return y(`No device connected`,{error:!0}),!1;try{await e.setColorCorrection({gamma:l.gamma,luminance:l.luminance,commit:!0})}catch{return y(`Save failed`,{error:!0}),!1}return ue(),y(`Saved to device`),!0}function fe(){l=m(v),a(o,l);let e=n.client;e?.isConnected&&e.setColorCorrection({gamma:l.gamma,luminance:l.luminance,commit:!1}).catch(()=>void 0),w=!1,E=!1,A(B,l),V.draw(l),$()}async function Y(){if(!w||!(n.client?.isConnected??!1))return!0;let e=await u({title:`Unsaved changes`,message:`Save your color-correction changes to the device before leaving?`+(P?` This replaces the lamp's own curves, which may differ from the ones shown here.`:``),choices:[{id:`save`,label:`Save`,variant:`primary`},{id:`discard`,label:`Discard`,variant:`danger`}]});return e===null?!1:e===`save`?await J():(fe(),!0)}let X=0;function pe(){window.clearTimeout(X),X=window.setTimeout(()=>{let e=n.client;e?.isConnected&&e.setBrightness(x).catch(()=>void 0)},T)}function Z(e){A(B,l),V.draw(l),a(o,l),le(),e&&$(),ce()}let Q=document.createElement(`div`);function $(){Q.replaceChildren(ge(),me(),_e(),ve(),he(),ye())}function me(){let e=I(`Brightness`),t=document.createElement(`div`);return t.className=`cc-hint`,t.textContent=`Master output dimmer for the whole strip, applied after the curves below. Runtime only — a device reboot returns to full brightness. The performance test also drops this to 0 while it measures, then restores your level.`,e.append(t),e.append(R(f({label:`Output level`,min:0,max:1,step:.01,value:x,format:e=>`${Math.round(e*100)}%`,onInput:e=>{x=e,b(o,e),pe()}}).el)),e}function he(){let e=I(`Color test`),t=document.createElement(`div`);t.className=`cc-hint`,t.textContent=`Load a two-tone gradient onto the strip to check color reproduction under the current curves. Set the endpoint colors, the span length (e.g. 10 vs 100 LEDs), and where it starts — to probe voltage droop along the run.`,e.append(t);let n=h({label:U?`Reload color test`:`Load color test`,block:!0,onClick:()=>void G(n)});if(e.append(n,H),!U){let t=document.createElement(`div`);t.className=`cc-hint`,t.textContent=`The gradient controls appear here once loaded.`,e.append(t)}return e}function ge(){let e=I(`Profile`),t=document.createElement(`select`);t.className=`cc-select`;let n=ee(l);for(let e of g){let r=document.createElement(`option`);r.value=e.id,r.textContent=e.label,e.id===n&&(r.selected=!0),t.appendChild(r)}if(n===null){let e=document.createElement(`option`);e.value=`__custom`,e.textContent=`Custom`,e.selected=!0,t.appendChild(e)}return t.addEventListener(`change`,()=>{let e=g.find(e=>e.id===t.value);e&&(l=m(e.profile),Z(!0))}),e.append(L(`Preset`,`Start from a built-in curve, then tune below.`,t)),e}function _e(){let e=I(`Gamma`);e.append(B);let t=document.createElement(`div`);t.className=`cc-hint`,t.textContent=`Drag a curve to reshape that channel's gamma, or use the sliders. Higher gamma darkens the midtones (fixes washed-out output); 1.0 is linear.`,e.append(t);for(let t=0;t<3;t++)e.append(R(f({label:`${C[t]} gamma`,min:p,max:6,step:.05,value:l.gamma[t],format:e=>e.toFixed(2),onInput:e=>{l.gamma[t]=e,Z(!1)}}).el));return e}function ve(){let e=I(`White balance`),t=document.createElement(`div`);t.className=`cc-hint`,t.textContent=`Attenuate each channel toward the dimmest so full white renders neutral. The brightest channel sits at 100%.`,e.append(t);let n=d(l);for(let t=0;t<3;t++)e.append(R(f({label:`${C[t]} level`,min:.1,max:1,step:.01,value:n[t],format:e=>`${Math.round(e*100)}%`,onInput:e=>{l.luminance[t]=1/Math.max(.01,e),Z(!1)},onChange:()=>$()}).el));return e}function ye(){let e=I(`Device`),t=n.client?.isConnected??!1,r=ne({on:S,label:`Live update`,onChange:e=>{S=e,S&&q(!1)}});e.append(L(`Live update`,`Push curve edits to the strip as you make them.`,r.el));let i=h({label:t?`Save to device`:`Connect a device to save`,icon:`save`,block:!0,disabled:!t,onClick:()=>void de()});if(i.classList.add(`cc-save`),E&&!w&&i.classList.add(`cc-save--ok`),D=i,e.append(i),!t){let t=document.createElement(`div`);t.className=`cc-hint`,t.textContent=`You can still preview curves offline; they'll be saved and pushed on connect.`,e.append(t)}return e}se(B,()=>l,(e,t,n)=>{let r=d(l)[e];l.gamma[e]=_(t,n,r),Z(!1)},()=>$()),O.append(Q,V.el),$(),A(B,l),V.draw(l);async function be(){let e=n.client;if(e?.isConnected)try{let t=await e.getColorCorrection(),n=i({gamma:[t.gammaR,t.gammaG,t.gammaB],luminance:[t.lumR,t.lumG,t.lumB]},r(o));l=n.profile,z(n.unsure),v=m(l),a(o,l),w=!1,E=!1,A(B,l),V.draw(l),$()}catch{}}return n.client?.isConnected&&(n.client.setBrightness(x).catch(()=>void 0),be()),{el:O,beforeLeave:Y,onUnmount:()=>{window.clearTimeout(K),window.clearTimeout(X)}}}function D(e,t,n){let r=Math.min(3,Math.max(1,window.devicePixelRatio||1));e.width=Math.round(t*r),e.height=Math.round(n*r),e.style.aspectRatio=`${t} / ${n}`;let i=e.getContext(`2d`);return i?(i.setTransform(r,0,0,r,0,0),i):null}var O=320,k=220;function A(e,t){let n=D(e,O,k);if(!n)return;let r=O-20,i=k-20,a=e=>10+e*r,o=e=>10+(1-e)*i;n.clearRect(0,0,O,k),n.fillStyle=`rgba(255,255,255,0.03)`,n.fillRect(10,10,r,i),n.strokeStyle=`rgba(255,255,255,0.10)`,n.lineWidth=1,n.beginPath();for(let e=1;e<4;e++)n.moveTo(a(e/4),o(0)),n.lineTo(a(e/4),o(1)),n.moveTo(a(0),o(e/4)),n.lineTo(a(1),o(e/4));n.stroke(),n.strokeStyle=`rgba(255,255,255,0.25)`,n.setLineDash([4,4]),n.beginPath(),n.moveTo(a(0),o(0)),n.lineTo(a(1),o(1)),n.stroke(),n.setLineDash([]);for(let e=0;e<3;e++){n.strokeStyle=w[e],n.lineWidth=2,n.beginPath();for(let r=0;r<=64;r++){let i=r/64,s=v(t,e,i);r===0?n.moveTo(a(i),o(s)):n.lineTo(a(i),o(s))}n.stroke();let r=.5,i=v(t,e,r);n.fillStyle=w[e],n.beginPath(),n.arc(a(r),o(i),5,0,Math.PI*2),n.fill(),n.strokeStyle=`rgba(0,0,0,0.5)`,n.lineWidth=1,n.stroke()}}function se(e,t,n,r){let i=O-20,a=k-20,o=-1,s=t=>{let n=e.getBoundingClientRect(),r=(t.clientX-n.left)/n.width*O,o=(t.clientY-n.top)/n.height*k;return{x:Math.min(1,Math.max(0,(r-10)/i)),y:Math.min(1,Math.max(0,1-(o-10)/a))}};e.addEventListener(`pointerdown`,r=>{let{x:i,y:a}=s(r),c=t(),l=0,u=1/0;for(let e=0;e<3;e++){let t=Math.abs(v(c,e,i)-a);t<u&&(u=t,l=e)}o=l,e.setPointerCapture(r.pointerId),n(o,i,a),r.preventDefault()}),e.addEventListener(`pointermove`,e=>{if(o<0)return;let{x:t,y:r}=s(e);n(o,t,r)});let c=t=>{if(!(o<0)){o=-1;try{e.releasePointerCapture(t.pointerId)}catch{}r()}};e.addEventListener(`pointerup`,c),e.addEventListener(`pointercancel`,c)}var j=256,M=26,N=class{el;rampIn=document.createElement(`canvas`);rampFwd=document.createElement(`canvas`);rampRev=document.createElement(`canvas`);hueIn=document.createElement(`canvas`);hueFwd=document.createElement(`canvas`);constructor(){this.el=I(`Palette transfer simulator`);let e=document.createElement(`div`);e.className=`cc-hint`,e.textContent=`How the curves remap colors. Forward is what the strip shows for a given input; reverse is the correction undone (the input needed for a linear result).`,this.el.append(e,P(`Grayscale — input`,this.rampIn),P(`Grayscale — on device (forward)`,this.rampFwd),P(`Grayscale — reverse`,this.rampRev),P(`Hue sweep — input`,this.hueIn),P(`Hue sweep — on device (forward)`,this.hueFwd))}draw(e){let[t,n,r]=o(e),i=l(t),a=l(n),s=l(r),c=(e,t,n)=>[e,t,n];this.paint(this.rampIn,e=>c(e,e,e)),this.paint(this.rampFwd,e=>c(t[e],n[e],r[e])),this.paint(this.rampRev,e=>c(i[e],a[e],s[e])),this.paint(this.hueIn,e=>F(e/255)),this.paint(this.hueFwd,e=>{let[i,a,o]=F(e/255);return c(t[i],n[a],r[o])})}paint(e,t){let n=D(e,j,M);if(!n)return;let r=n.createImageData(j,1);for(let e=0;e<j;e++){let[n,i,a]=t(e);r.data[e*4]=n,r.data[e*4+1]=i,r.data[e*4+2]=a,r.data[e*4+3]=255}let i=document.createElement(`canvas`);i.width=j,i.height=1,i.getContext(`2d`)?.putImageData(r,0,0),n.imageSmoothingEnabled=!1,n.drawImage(i,0,0,j,1,0,0,j,M)}};function P(e,t){t.className=`cc-sim-bar`;let n=document.createElement(`div`);n.className=`cc-sim-row`;let r=document.createElement(`div`);return r.className=`cc-sim-cap`,r.textContent=e,n.append(r,t),n}function F(e){let t=Math.floor(e*6),n=e*6-t,r=1*(1-n*1),i=1*(1-(1-n)*1),a=0,o=0,s=0;switch(t%6){case 0:[a,o,s]=[1,i,0];break;case 1:[a,o,s]=[r,1,0];break;case 2:[a,o,s]=[0,1,i];break;case 3:[a,o,s]=[0,r,1];break;case 4:[a,o,s]=[i,0,1];break;default:[a,o,s]=[1,0,r];break}return[Math.round(a*255),Math.round(o*255),Math.round(s*255)]}function I(t){let n=e();n.classList.add(`cc-group`);let r=document.createElement(`div`);return r.className=`cc-legend`,r.textContent=t,n.appendChild(r),n}function L(e,t,n){let r=document.createElement(`div`);r.className=`cc-row`;let i=document.createElement(`div`);i.className=`cc-row-label`;let a=document.createElement(`div`);a.className=`cc-row-name`,a.textContent=e;let o=document.createElement(`div`);o.className=`cc-row-hint`,o.textContent=t,i.append(a,o);let s=document.createElement(`div`);return s.className=`cc-row-ctl`,s.appendChild(n),r.append(i,s),r}function R(e){let t=document.createElement(`div`);return t.className=`cc-row cc-full`,t.appendChild(e),t}export{E as ColorCorrectionScreen};