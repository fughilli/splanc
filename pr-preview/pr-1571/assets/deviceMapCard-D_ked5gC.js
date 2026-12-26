import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$s as t,Bt as n,Ei as r,Is as i,Nn as a,Pn as o,Rt as s,ai as c,ci as l,li as u,lr as d,oi as f,pn as p,rc as m,ri as h,xn as g}from"./app-startup-Dx-BzZvf.js";import{i as _}from"./bridgeLive-BEb4xAO3.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await a.findByMapId(e);if(!t)return;let n=await a.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?u(n.map):{}}},importBundleObject:(e,t)=>a.importBundleObject(e,t)},b=new h(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:s(e.createdAt,!0)}}async function T(e,n){let r=d.client;if(!r?.isConnected){t(`No device connected`,{error:!0});return}try{e(await c(b,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let n=e.code;t(n===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let o=document.createElement(`section`);o.className=`devmap`,o.setAttribute(`aria-label`,`Map on the connected device`),o.hidden=!0;let s={kind:`hidden`},c=`none`,u=null,h=0,_=0,v=``,S=i({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=d.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++h,t=d.client,n=D(),i=n!==v;if(v=n,!t?.isConnected){s={kind:`hidden`},c=`none`,L();return}i&&(c=l(t)??`none`),(s.kind===`hidden`||i)&&(s={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let a=r.activeId(),o=()=>e===h&&t===d.client&&n===D(),[u,m]=await Promise.all([b.probe(t),f(t)]);if(!o())return;u.kind===`saved`&&a&&p(a,u.local.id);let g=A(u)!==A(s)||m!==c;s=u,c=m,g&&L()}function M(e,t){u||(u={label:e,frac:0},L(),t(e=>{if(!u)return;u.frac=e;let t=o.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{u=null,L()}))}async function P(n){let r=d.client;if(r?.isConnected)try{let i=await b.save(r,(e,t)=>n(t>0?e/t:0));t(`Map saved to library`),e.navigate(`/map/${i}`)}catch(e){t(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(n){let r=d.client;if(r?.isConnected)try{await b.pull(r,(e,t)=>n(t>0?e/t:0)),e.navigate(x)}catch(e){t(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let t=s;if(o.hidden=t.kind===`hidden`,o.dataset.state=t.kind,o.replaceChildren(),t.kind===`hidden`)return;let r=document.createElement(`div`);r.className=`devmap-eyebrow`,r.append(m(`device`));let a=document.createElement(`span`);a.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,r.append(a),o.append(r);let l=document.createElement(`div`);l.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,f.append(p,h),l.append(d,f),d.append(m(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:p.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,o.append(l);return;case`none`:p.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,o.append(l);return;case`unsupported`:p.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,o.append(l);return;case`error`:p.textContent=`Couldn't read the device's map`,h.textContent=t.message,_.append(i({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),o.append(l,_);return;case`saved`:p.textContent=g(t.info.mapId,t.local.name),p.textContent!==t.local.name&&(p.title=t.local.name),n(h,w(t.info)),f.append(k(`Saved in library`,`ok`)),t.local.thumbnail&&j(d,t.local.thumbnail),_.append(i({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:p.textContent=C(t.info),n(h,w(t.info)),f.append(k(`Not in library`,`warn`)),t.bundle&&N(d,t.bundle),_.append(i({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),i({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(c!==`none`&&(S.disabled=c!==`ready`,_.append(S)),u){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=u.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(u.frac*100)}%`,n.append(r),e.append(t,n),o.append(l,e);return}o.append(l,_)}let R=d.subscribe(()=>{D()!==v&&O()}),z=a.subscribe(()=>{!u&&(s.kind===`saved`||s.kind===`unsaved`)&&B()});async function B(){let e=s;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=h,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==h||n!==_||e!==s)){if(r)s={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)s={kind:`unsaved`,info:e.info};else return;L()}}return{el:o,refresh:()=>void O(),dispose:()=>{h++,R(),z()}}}function O(){if(d.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await o(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
.devmap {
  background: var(--surface);
  border: 1px solid var(--accent-quiet);
  border-radius: var(--r-card);
  padding: var(--sp-3);
  margin-bottom: var(--sp-4);
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
}
.devmap[hidden] { display: none; }
.devmap-eyebrow {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--f-caption);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--accent);
}
.devmap-eyebrow svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
}
.devmap-body {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}
.devmap:not([data-state="saved"], [data-state="unsaved"]) .map-meta { white-space: normal; }
.devmap-badge {
  display: inline-block;
  margin-top: var(--sp-1);
  padding: 1px var(--sp-2);
  border-radius: 999px;
  font-size: var(--f-caption);
  border: 1px solid currentColor;
}
.devmap-badge--ok { color: var(--ok); }
.devmap-badge--warn { color: var(--warn); }
.devmap-actions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr));
  grid-auto-rows: 1fr;
  gap: var(--sp-2);
}
.devmap-actions .k-btn {
  min-width: 0;
  padding-inline: var(--sp-1);
  overflow-wrap: anywhere;
}
.devmap-progress {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  color: var(--text-dim);
}
.devmap-progress-track {
  height: 4px;
  border-radius: 2px;
  background: var(--surface-2);
  overflow: hidden;
}
.devmap-progress-fill {
  height: 100%;
  width: 0;
  background: var(--accent);
  transition: width var(--motion-micro) linear;
}
.devmap-note {
  color: var(--text-dim);
  margin: 0 0 var(--sp-4);
}
`;export{C as a,v as i,D as n,b as o,T as r,S as s,O as t};