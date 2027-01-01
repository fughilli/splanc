import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bi as t,Dn as n,Dt as r,En as i,Fi as a,Fl as o,Gi as s,Jo as c,Ki as l,Li as u,Mr as d,Ql as f,Ri as p,Tt as m,Vi as h,ma as g,mn as _,nu as v,on as y}from"./app-startup-xj91mweG.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await i.findByMapId(e);if(!t)return;let n=await i.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?h(n.map):{}}},importBundleObject:(e,t)=>i.importBundleObject(e,t)},S=new a(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:m(e.createdAt,!0)}}async function D(e,t){let n=d.client;if(!n?.isConnected){f(`No device connected`,{error:!0});return}try{e(await u(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;f(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof l?s:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let n=document.createElement(`section`);n.className=`devmap`,n.setAttribute(`aria-label`,`Map on the connected device`),n.hidden=!0;let a={kind:`hidden`},u=`none`,m=null,h=0,g=0,b=``,w=o({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=d.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++h,n=d.client,r=k(),i=r!==b;if(b=r,!n?.isConnected){a={kind:`hidden`},u=`none`,z();return}i&&(u=t(n)??`none`),(a.kind===`hidden`||i)&&(a={kind:`loading`,deviceName:n.welcome?.deviceName||`device`},z());let o=c.activeId(),s=()=>e===h&&n===d.client&&r===k(),[l,f]=await Promise.all([S.probe(n),p(n)]);if(!s())return;l.kind===`saved`&&o&&y(o,l.local.id);let m=M(l)!==M(a)||f!==u;a=l,u=f,m&&z()}function P(e,t){m||(m={label:e,frac:0},z(),t(e=>{if(!m)return;m.frac=e;let t=n.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{m=null,z()}))}async function I(t){let n=d.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));f(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){f(e instanceof l?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=d.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){f(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=a;if(n.hidden=t.kind===`hidden`,n.dataset.state=t.kind,n.replaceChildren(),t.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(v(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,i.append(c),n.append(i);let l=document.createElement(`div`);l.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,f.append(p,h),l.append(d,f),d.append(v(`map`));let g=document.createElement(`div`);switch(g.className=`devmap-actions`,t.kind){case`loading`:p.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,n.append(l);return;case`none`:p.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,n.append(l);return;case`unsupported`:p.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,n.append(l);return;case`error`:p.textContent=`Couldn't read the device's map`,h.textContent=t.message,g.append(o({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),n.append(l,g);return;case`saved`:p.textContent=_(t.info.mapId,t.local.name),p.textContent!==t.local.name&&(p.title=t.local.name),r(h,E(t.info)),f.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(d,t.local.thumbnail),g.append(o({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(p.textContent=T(t.info),r(h,E(t.info)),f.append(j(`Not in library`,`warn`)),t.bundle&&F(d,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=s,f.append(e)}else g.append(o({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));g.append(o({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(u!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=u!==`ready`,g.append(w)),m){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=m.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(m.frac*100)}%`,r.append(i),e.append(t,r),n.append(l,e);return}n.append(l,g)}let B=d.subscribe(()=>{k()!==b&&A()}),V=i.subscribe(()=>{!m&&(a.kind===`saved`||a.kind===`unsaved`)&&H()});async function H(){let e=a;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=h,n=++g,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==h||n!==g||e!==a)){if(r)a={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)a={kind:`unsaved`,info:e.info};else return;z()}}return{el:n,refresh:()=>void A(),dispose:()=>{h++,B(),V()}}}function A(){if(d.client||!g())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let r=P.get(t);r===void 0&&(r=t.map?await n(t.map,128).catch(()=>``):``,P.set(t,r)),r&&e.isConnected&&N(e,r)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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