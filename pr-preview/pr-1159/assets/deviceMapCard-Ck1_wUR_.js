import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Dt as t,Fr as n,Gn as r,Ir as i,Nr as a,Rr as o,Tt as s,Yo as c,Zt as l,_n as u,fs as d,gn as f,gs as p,in as m,ni as h,zr as g}from"./app-startup-NmPOCzSc.js";import{i as _}from"./bridgeLive-Do65Uy7b.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await f.findByMapId(e);if(!t)return;let n=await f.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?g(n.map):{}}},importBundleObject:(e,t)=>f.importBundleObject(e,t)},b=new a(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:s(e.createdAt,!0)}}async function T(e,t){let i=r.client;if(!i?.isConnected){d(`No device connected`,{error:!0});return}try{e(await n(b,i,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;d(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let n=document.createElement(`section`);n.className=`devmap`,n.setAttribute(`aria-label`,`Map on the connected device`),n.hidden=!0;let a={kind:`hidden`},s=`none`,u=null,g=0,_=0,v=``,S=c({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=r.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,t=r.client,n=D(),c=n!==v;if(v=n,!t?.isConnected){a={kind:`hidden`},s=`none`,L();return}c&&(s=o(t)??`none`),(a.kind===`hidden`||c)&&(a={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let u=h.activeId(),d=()=>e===g&&t===r.client&&n===D(),[f,p]=await Promise.all([b.probe(t),i(t)]);if(!d())return;f.kind===`saved`&&u&&l(u,f.local.id);let m=A(f)!==A(a)||p!==s;a=f,s=p,m&&L()}function M(e,t){u||(u={label:e,frac:0},L(),t(e=>{if(!u)return;u.frac=e;let t=n.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{u=null,L()}))}async function P(t){let n=r.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));d(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){d(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=r.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){d(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let r=a;if(n.hidden=r.kind===`hidden`,n.dataset.state=r.kind,n.replaceChildren(),r.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(p(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in r?r.info.deviceName:r.deviceName}`,i.append(o),n.append(i);let l=document.createElement(`div`);l.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(r.kind===`saved`||r.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,f.append(h,g),l.append(d,f),d.append(p(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,r.kind){case`loading`:h.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,n.append(l);return;case`none`:h.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,n.append(l);return;case`unsupported`:h.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,n.append(l);return;case`error`:h.textContent=`Couldn't read the device's map`,g.textContent=r.message,_.append(c({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),n.append(l,_);return;case`saved`:h.textContent=m(r.info.mapId,r.local.name),h.textContent!==r.local.name&&(h.title=r.local.name),t(g,w(r.info)),f.append(k(`Saved in library`,`ok`)),r.local.thumbnail&&j(d,r.local.thumbnail),_.append(c({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${r.local.id}`)}));break;case`unsaved`:h.textContent=C(r.info),t(g,w(r.info)),f.append(k(`Not in library`,`warn`)),r.bundle&&N(d,r.bundle),_.append(c({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),c({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(s!==`none`&&(S.disabled=s!==`ready`,_.append(S)),u){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=u.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(u.frac*100)}%`,r.append(i),e.append(t,r),n.append(l,e);return}n.append(l,_)}let R=r.subscribe(()=>{D()!==v&&O()}),z=f.subscribe(()=>{!u&&(a.kind===`saved`||a.kind===`unsaved`)&&B()});async function B(){let e=a;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==_||e!==a)){if(r)a={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)a={kind:`unsaved`,info:e.info};else return;L()}}return{el:n,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(r.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await u(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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