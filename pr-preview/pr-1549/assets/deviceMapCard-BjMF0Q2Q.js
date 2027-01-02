import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ca as t,Dn as n,Et as r,Ki as i,Nr as a,On as o,Ot as s,Wi as c,Xi as l,Yi as u,as as d,ea as f,hn as p,mu as m,qi as h,ql as g,sn as _,ta as v,uu as y}from"./app-startup-DA5kGsiA.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await n.findByMapId(e);if(!t)return;let r=await n.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...r?l(r.map):{}}},importBundleObject:(e,t)=>n.importBundleObject(e,t)},S=new c(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:r(e.createdAt,!0)}}async function D(e,t){let n=a.client;if(!n?.isConnected){y(`No device connected`,{error:!0});return}try{e(await i(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;y(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof v?f:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let r={kind:`hidden`},i=`none`,o=null,c=0,l=0,b=``,w=g({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=a.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++c,t=a.client,n=k(),o=n!==b;if(b=n,!t?.isConnected){r={kind:`hidden`},i=`none`,z();return}o&&(i=u(t)??`none`),(r.kind===`hidden`||o)&&(r={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let s=d.activeId(),l=()=>e===c&&t===a.client&&n===k(),[f,p]=await Promise.all([S.probe(t),h(t)]);if(!l())return;f.kind===`saved`&&s&&_(s,f.local.id);let m=M(f)!==M(r)||p!==i;r=f,i=p,m&&z()}function P(e,n){o||(o={label:e,frac:0},z(),n(e=>{if(!o)return;o.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{o=null,z()}))}async function I(t){let n=a.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));y(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){y(e instanceof v?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=a.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){y(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let n=r;if(t.hidden=n.kind===`hidden`,t.dataset.state=n.kind,t.replaceChildren(),n.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(m(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,a.append(c),t.append(a);let l=document.createElement(`div`);l.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let d=document.createElement(`div`);d.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&d.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,d.append(h,_),l.append(u,d),u.append(m(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,n.kind){case`loading`:h.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,t.append(l);return;case`none`:h.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,t.append(l);return;case`unsupported`:h.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(l);return;case`error`:h.textContent=`Couldn't read the device's map`,_.textContent=n.message,v.append(g({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(l,v);return;case`saved`:h.textContent=p(n.info.mapId,n.local.name),h.textContent!==n.local.name&&(h.title=n.local.name),s(_,E(n.info)),d.append(j(`Saved in library`,`ok`)),n.local.thumbnail&&N(u,n.local.thumbnail),v.append(g({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:if(h.textContent=T(n.info),s(_,E(n.info)),d.append(j(`Not in library`,`warn`)),n.bundle&&F(u,n.bundle),n.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=f,d.append(e)}else v.append(g({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(g({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(i!==`none`&&!(n.kind===`unsaved`&&n.info.partial)&&(w.disabled=i!==`ready`,v.append(w)),o){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=o.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(o.frac*100)}%`,r.append(i),e.append(n,r),t.append(l,e);return}t.append(l,v)}let B=a.subscribe(()=>{k()!==b&&A()}),V=n.subscribe(()=>{!o&&(r.kind===`saved`||r.kind===`unsaved`)&&H()});async function H(){let e=r;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=c,n=++l,i=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==c||n!==l||e!==r)){if(i)r={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)r={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{c++,B(),V()}}}function A(){if(a.client||!t())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await o(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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