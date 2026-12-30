import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Al as t,Cn as n,Dt as r,El as i,Hi as a,Ii as o,Li as s,Ni as c,Pi as l,Po as u,Vi as d,dn as f,fa as p,ji as m,kr as h,kt as g,ll as _,rn as v,wn as y}from"./app-startup-DZGUCt18.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await n.findByMapId(e);if(!t)return;let r=await n.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...r?s(r.map):{}}},importBundleObject:(e,t)=>n.importBundleObject(e,t)},S=new m(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:r(e.createdAt,!0)}}async function D(e,t){let n=h.client;if(!n?.isConnected){i(`No device connected`,{error:!0});return}try{e(await c(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;i(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof a?d:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let r=document.createElement(`section`);r.className=`devmap`,r.setAttribute(`aria-label`,`Map on the connected device`),r.hidden=!0;let s={kind:`hidden`},c=`none`,p=null,m=0,y=0,b=``,w=_({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=h.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++m,t=h.client,n=k(),r=n!==b;if(b=n,!t?.isConnected){s={kind:`hidden`},c=`none`,z();return}r&&(c=o(t)??`none`),(s.kind===`hidden`||r)&&(s={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let i=u.activeId(),a=()=>e===m&&t===h.client&&n===k(),[d,f]=await Promise.all([S.probe(t),l(t)]);if(!a())return;d.kind===`saved`&&i&&v(i,d.local.id);let p=M(d)!==M(s)||f!==c;s=d,c=f,p&&z()}function P(e,t){p||(p={label:e,frac:0},z(),t(e=>{if(!p)return;p.frac=e;let t=r.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{p=null,z()}))}async function I(t){let n=h.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));i(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){i(e instanceof a?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=h.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){i(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let n=s;if(r.hidden=n.kind===`hidden`,r.dataset.state=n.kind,r.replaceChildren(),n.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(t(`device`));let a=document.createElement(`span`);a.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,i.append(a),r.append(i);let o=document.createElement(`div`);o.className=`devmap-body`;let l=document.createElement(`div`);l.className=`map-thumb devmap-thumb`;let u=document.createElement(`div`);u.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&u.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,u.append(m,h),o.append(l,u),l.append(t(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,n.kind){case`loading`:m.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,r.append(o);return;case`none`:m.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,r.append(o);return;case`unsupported`:m.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,r.append(o);return;case`error`:m.textContent=`Couldn't read the device's map`,h.textContent=n.message,v.append(_({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),r.append(o,v);return;case`saved`:m.textContent=f(n.info.mapId,n.local.name),m.textContent!==n.local.name&&(m.title=n.local.name),g(h,E(n.info)),u.append(j(`Saved in library`,`ok`)),n.local.thumbnail&&N(l,n.local.thumbnail),v.append(_({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:if(m.textContent=T(n.info),g(h,E(n.info)),u.append(j(`Not in library`,`warn`)),n.bundle&&F(l,n.bundle),n.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=d,u.append(e)}else v.append(_({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(_({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(c!==`none`&&!(n.kind===`unsaved`&&n.info.partial)&&(w.disabled=c!==`ready`,v.append(w)),p){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=p.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(p.frac*100)}%`,n.append(i),e.append(t,n),r.append(o,e);return}r.append(o,v)}let B=h.subscribe(()=>{k()!==b&&A()}),V=n.subscribe(()=>{!p&&(s.kind===`saved`||s.kind===`unsaved`)&&H()});async function H(){let e=s;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=m,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==m||n!==y||e!==s)){if(r)s={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)s={kind:`unsaved`,info:e.info};else return;z()}}return{el:r,refresh:()=>void A(),dispose:()=>{m++,B(),V()}}}function A(){if(h.client||!p())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await y(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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