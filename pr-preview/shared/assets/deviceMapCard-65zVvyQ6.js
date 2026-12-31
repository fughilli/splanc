import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Al as t,Cn as n,Dt as r,Hi as i,Ii as a,Li as o,Ni as s,Pi as c,Pl as l,Ro as u,Vi as d,dn as f,fa as p,ji as m,kr as h,kt as g,pl as _,rn as v,wn as y}from"./app-startup-CM0NYBQ7.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await n.findByMapId(e);if(!t)return;let r=await n.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...r?o(r.map):{}}},importBundleObject:(e,t)=>n.importBundleObject(e,t)},S=new m(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:r(e.createdAt,!0)}}async function D(e,n){let r=h.client;if(!r?.isConnected){t(`No device connected`,{error:!0});return}try{e(await s(S,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let n=e.code;t(n===`no_map`?`This device has no map to calibrate against yet`:e instanceof i?d:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let r=document.createElement(`section`);r.className=`devmap`,r.setAttribute(`aria-label`,`Map on the connected device`),r.hidden=!0;let o={kind:`hidden`},s=`none`,p=null,m=0,y=0,b=``,w=_({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=h.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++m,t=h.client,n=k(),r=n!==b;if(b=n,!t?.isConnected){o={kind:`hidden`},s=`none`,z();return}r&&(s=a(t)??`none`),(o.kind===`hidden`||r)&&(o={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let i=u.activeId(),l=()=>e===m&&t===h.client&&n===k(),[d,f]=await Promise.all([S.probe(t),c(t)]);if(!l())return;d.kind===`saved`&&i&&v(i,d.local.id);let p=M(d)!==M(o)||f!==s;o=d,s=f,p&&z()}function P(e,t){p||(p={label:e,frac:0},z(),t(e=>{if(!p)return;p.frac=e;let t=r.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{p=null,z()}))}async function I(n){let r=h.client;if(r?.isConnected)try{let i=await S.save(r,(e,t)=>n(t>0?e/t:0));t(`Map saved to library`),e.navigate(`/map/${i}`)}catch(e){t(e instanceof i?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(n){let r=h.client;if(r?.isConnected)try{await S.pull(r,(e,t)=>n(t>0?e/t:0)),e.navigate(C)}catch(e){t(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=o;if(r.hidden=t.kind===`hidden`,r.dataset.state=t.kind,r.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(l(`device`));let i=document.createElement(`span`);i.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(i),r.append(n);let a=document.createElement(`div`);a.className=`devmap-body`;let c=document.createElement(`div`);c.className=`map-thumb devmap-thumb`;let u=document.createElement(`div`);u.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&u.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,u.append(m,h),a.append(c,u),c.append(l(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,t.kind){case`loading`:m.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,r.append(a);return;case`none`:m.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,r.append(a);return;case`unsupported`:m.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,r.append(a);return;case`error`:m.textContent=`Couldn't read the device's map`,h.textContent=t.message,v.append(_({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),r.append(a,v);return;case`saved`:m.textContent=f(t.info.mapId,t.local.name),m.textContent!==t.local.name&&(m.title=t.local.name),g(h,E(t.info)),u.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(c,t.local.thumbnail),v.append(_({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(m.textContent=T(t.info),g(h,E(t.info)),u.append(j(`Not in library`,`warn`)),t.bundle&&F(c,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=d,u.append(e)}else v.append(_({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(_({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(s!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=s!==`ready`,v.append(w)),p){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=p.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(p.frac*100)}%`,n.append(i),e.append(t,n),r.append(a,e);return}r.append(a,v)}let B=h.subscribe(()=>{k()!==b&&A()}),V=n.subscribe(()=>{!p&&(o.kind===`saved`||o.kind===`unsaved`)&&H()});async function H(){let e=o;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=m,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==m||n!==y||e!==o)){if(r)o={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)o={kind:`unsaved`,info:e.info};else return;z()}}return{el:r,refresh:()=>void A(),dispose:()=>{m++,B(),V()}}}function A(){if(h.client||!p())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await y(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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