import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Cn as t,Dl as n,Dt as r,Fo as i,Hi as a,Ii as o,Li as s,Ni as c,Pi as l,Vi as u,dn as d,fa as f,ji as p,jl as m,kr as h,kt as g,rn as _,ul as v,wn as y}from"./app-startup-Bmo_c2GO.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let n=await t.findByMapId(e);if(!n)return;let r=await t.get(n.id);return{id:n.id,name:n.name,thumbnail:n.thumbnail,...r?s(r.map):{}}},importBundleObject:(e,n)=>t.importBundleObject(e,n)},S=new p(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:r(e.createdAt,!0)}}async function D(e,t){let r=h.client;if(!r?.isConnected){n(`No device connected`,{error:!0});return}try{e(await c(S,r,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;n(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof a?u:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let r=document.createElement(`section`);r.className=`devmap`,r.setAttribute(`aria-label`,`Map on the connected device`),r.hidden=!0;let s={kind:`hidden`},c=`none`,f=null,p=0,y=0,b=``,w=v({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=h.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++p,t=h.client,n=k(),r=n!==b;if(b=n,!t?.isConnected){s={kind:`hidden`},c=`none`,z();return}r&&(c=o(t)??`none`),(s.kind===`hidden`||r)&&(s={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let a=i.activeId(),u=()=>e===p&&t===h.client&&n===k(),[d,f]=await Promise.all([S.probe(t),l(t)]);if(!u())return;d.kind===`saved`&&a&&_(a,d.local.id);let m=M(d)!==M(s)||f!==c;s=d,c=f,m&&z()}function P(e,t){f||(f={label:e,frac:0},z(),t(e=>{if(!f)return;f.frac=e;let t=r.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{f=null,z()}))}async function I(t){let r=h.client;if(r?.isConnected)try{let i=await S.save(r,(e,n)=>t(n>0?e/n:0));n(`Map saved to library`),e.navigate(`/map/${i}`)}catch(e){n(e instanceof a?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let r=h.client;if(r?.isConnected)try{await S.pull(r,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){n(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=s;if(r.hidden=t.kind===`hidden`,r.dataset.state=t.kind,r.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(m(`device`));let i=document.createElement(`span`);i.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(i),r.append(n);let a=document.createElement(`div`);a.className=`devmap-body`;let o=document.createElement(`div`);o.className=`map-thumb devmap-thumb`;let l=document.createElement(`div`);l.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&l.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,l.append(p,h),a.append(o,l),o.append(m(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:p.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,r.append(a);return;case`none`:p.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,r.append(a);return;case`unsupported`:p.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,r.append(a);return;case`error`:p.textContent=`Couldn't read the device's map`,h.textContent=t.message,_.append(v({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),r.append(a,_);return;case`saved`:p.textContent=d(t.info.mapId,t.local.name),p.textContent!==t.local.name&&(p.title=t.local.name),g(h,E(t.info)),l.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(o,t.local.thumbnail),_.append(v({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(p.textContent=T(t.info),g(h,E(t.info)),l.append(j(`Not in library`,`warn`)),t.bundle&&F(o,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=u,l.append(e)}else _.append(v({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));_.append(v({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(c!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=c!==`ready`,_.append(w)),f){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=f.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(f.frac*100)}%`,n.append(i),e.append(t,n),r.append(a,e);return}r.append(a,_)}let B=h.subscribe(()=>{k()!==b&&A()}),V=t.subscribe(()=>{!f&&(s.kind===`saved`||s.kind===`unsaved`)&&H()});async function H(){let e=s;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=p,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==p||n!==y||e!==s)){if(r)s={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)s={kind:`unsaved`,info:e.info};else return;z()}}return{el:r,refresh:()=>void A(),dispose:()=>{p++,B(),V()}}}function A(){if(h.client||!f())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await y(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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
`;export{T as a,b as i,k as n,S as o,D as r,w as s,A as t};