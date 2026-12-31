import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bi as t,Dn as n,Dt as r,En as i,Gi as a,Ii as o,Li as s,Mr as c,Pi as l,Sl as u,Tt as d,Ul as f,Vo as p,Wi as m,ha as h,mn as g,on as _,zi as v,zl as y}from"./app-startup-zWiPrVH0.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let n=await i.findByMapId(e);if(!n)return;let r=await i.get(n.id);return{id:n.id,name:n.name,thumbnail:n.thumbnail,...r?t(r.map):{}}},importBundleObject:(e,t)=>i.importBundleObject(e,t)},S=new l(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:d(e.createdAt,!0)}}async function D(e,t){let n=c.client;if(!n?.isConnected){y(`No device connected`,{error:!0});return}try{e(await o(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;y(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof a?m:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let n={kind:`hidden`},o=`none`,l=null,d=0,h=0,b=``,w=u({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=c.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++d,t=c.client,r=k(),i=r!==b;if(b=r,!t?.isConnected){n={kind:`hidden`},o=`none`,z();return}i&&(o=v(t)??`none`),(n.kind===`hidden`||i)&&(n={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let a=p.activeId(),l=()=>e===d&&t===c.client&&r===k(),[u,f]=await Promise.all([S.probe(t),s(t)]);if(!l())return;u.kind===`saved`&&a&&_(a,u.local.id);let m=M(u)!==M(n)||f!==o;n=u,o=f,m&&z()}function P(e,n){l||(l={label:e,frac:0},z(),n(e=>{if(!l)return;l.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{l=null,z()}))}async function I(t){let n=c.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));y(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){y(e instanceof a?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=c.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){y(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let i=n;if(t.hidden=i.kind===`hidden`,t.dataset.state=i.kind,t.replaceChildren(),i.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(f(`device`));let s=document.createElement(`span`);s.textContent=`On ${`info`in i?i.info.deviceName:i.deviceName}`,a.append(s),t.append(a);let c=document.createElement(`div`);c.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(i.kind===`saved`||i.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,p.append(h,_),c.append(d,p),d.append(f(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,i.kind){case`loading`:h.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,t.append(c);return;case`none`:h.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,t.append(c);return;case`unsupported`:h.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(c);return;case`error`:h.textContent=`Couldn't read the device's map`,_.textContent=i.message,v.append(u({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(c,v);return;case`saved`:h.textContent=g(i.info.mapId,i.local.name),h.textContent!==i.local.name&&(h.title=i.local.name),r(_,E(i.info)),p.append(j(`Saved in library`,`ok`)),i.local.thumbnail&&N(d,i.local.thumbnail),v.append(u({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${i.local.id}`)}));break;case`unsaved`:if(h.textContent=T(i.info),r(_,E(i.info)),p.append(j(`Not in library`,`warn`)),i.bundle&&F(d,i.bundle),i.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=m,p.append(e)}else v.append(u({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(u({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(o!==`none`&&!(i.kind===`unsaved`&&i.info.partial)&&(w.disabled=o!==`ready`,v.append(w)),l){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=l.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(l.frac*100)}%`,r.append(i),e.append(n,r),t.append(c,e);return}t.append(c,v)}let B=c.subscribe(()=>{k()!==b&&A()}),V=i.subscribe(()=>{!l&&(n.kind===`saved`||n.kind===`unsaved`)&&H()});async function H(){let e=n;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=d,r=++h,i=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==d||r!==h||e!==n)){if(i)n={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)n={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{d++,B(),V()}}}function A(){if(c.client||!h())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let r=P.get(t);r===void 0&&(r=t.map?await n(t.map,128).catch(()=>``):``,P.set(t,r)),r&&e.isConnected&&N(e,r)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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