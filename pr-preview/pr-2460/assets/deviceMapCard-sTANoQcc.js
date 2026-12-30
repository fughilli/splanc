import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ai as t,Bi as n,Cn as r,Et as i,Fi as a,Ii as o,Mi as s,Ni as c,Nl as l,No as u,Or as d,Ot as f,Sn as p,Vi as m,da as h,fl as g,kl as _,nn as v,un as y}from"./app-startup-BPzOBZ4v.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await p.findByMapId(e);if(!t)return;let n=await p.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?o(n.map):{}}},importBundleObject:(e,t)=>p.importBundleObject(e,t)},S=new t(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:i(e.createdAt,!0)}}async function D(e,t){let r=d.client;if(!r?.isConnected){_(`No device connected`,{error:!0});return}try{e(await s(S,r,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;_(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof m?n:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let r={kind:`hidden`},i=`none`,o=null,s=0,h=0,b=``,w=g({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=d.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++s,t=d.client,n=k(),o=n!==b;if(b=n,!t?.isConnected){r={kind:`hidden`},i=`none`,z();return}o&&(i=a(t)??`none`),(r.kind===`hidden`||o)&&(r={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let l=u.activeId(),f=()=>e===s&&t===d.client&&n===k(),[p,m]=await Promise.all([S.probe(t),c(t)]);if(!f())return;p.kind===`saved`&&l&&v(l,p.local.id);let h=M(p)!==M(r)||m!==i;r=p,i=m,h&&z()}function P(e,n){o||(o={label:e,frac:0},z(),n(e=>{if(!o)return;o.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{o=null,z()}))}async function I(t){let n=d.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));_(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){_(e instanceof m?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=d.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){_(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let a=r;if(t.hidden=a.kind===`hidden`,t.dataset.state=a.kind,t.replaceChildren(),a.kind===`hidden`)return;let s=document.createElement(`div`);s.className=`devmap-eyebrow`,s.append(l(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in a?a.info.deviceName:a.deviceName}`,s.append(c),t.append(s);let u=document.createElement(`div`);u.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(a.kind===`saved`||a.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,p.append(m,h),u.append(d,p),d.append(l(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,a.kind){case`loading`:m.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,t.append(u);return;case`none`:m.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,t.append(u);return;case`unsupported`:m.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(u);return;case`error`:m.textContent=`Couldn't read the device's map`,h.textContent=a.message,_.append(g({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(u,_);return;case`saved`:m.textContent=y(a.info.mapId,a.local.name),m.textContent!==a.local.name&&(m.title=a.local.name),f(h,E(a.info)),p.append(j(`Saved in library`,`ok`)),a.local.thumbnail&&N(d,a.local.thumbnail),_.append(g({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${a.local.id}`)}));break;case`unsaved`:if(m.textContent=T(a.info),f(h,E(a.info)),p.append(j(`Not in library`,`warn`)),a.bundle&&F(d,a.bundle),a.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=n,p.append(e)}else _.append(g({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));_.append(g({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(i!==`none`&&!(a.kind===`unsaved`&&a.info.partial)&&(w.disabled=i!==`ready`,_.append(w)),o){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=o.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(o.frac*100)}%`,r.append(i),e.append(n,r),t.append(u,e);return}t.append(u,_)}let B=d.subscribe(()=>{k()!==b&&A()}),V=p.subscribe(()=>{!o&&(r.kind===`saved`||r.kind===`unsaved`)&&H()});async function H(){let e=r;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=s,n=++h,i=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==s||n!==h||e!==r)){if(i)r={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)r={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{s++,B(),V()}}}function A(){if(d.client||!h())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await r(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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