import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Dn as t,Dt as n,En as r,Hl as i,Ki as a,Mr as o,Qi as s,Tt as c,Ui as l,Vi as u,Wi as d,Zi as f,au as p,ba as m,es as h,lu as g,mn as _,on as v,qi as y}from"./app-startup-CXbq-ZSx.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await r.findByMapId(e);if(!t)return;let n=await r.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?y(n.map):{}}},importBundleObject:(e,t)=>r.importBundleObject(e,t)},S=new u(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:c(e.createdAt,!0)}}async function D(e,t){let n=o.client;if(!n?.isConnected){p(`No device connected`,{error:!0});return}try{e(await l(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;p(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof s?f:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let c={kind:`hidden`},l=`none`,u=null,m=0,y=0,b=``,w=i({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=o.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++m,t=o.client,n=k(),r=n!==b;if(b=n,!t?.isConnected){c={kind:`hidden`},l=`none`,z();return}r&&(l=a(t)??`none`),(c.kind===`hidden`||r)&&(c={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let i=h.activeId(),s=()=>e===m&&t===o.client&&n===k(),[u,f]=await Promise.all([S.probe(t),d(t)]);if(!s())return;u.kind===`saved`&&i&&v(i,u.local.id);let p=M(u)!==M(c)||f!==l;c=u,l=f,p&&z()}function P(e,n){u||(u={label:e,frac:0},z(),n(e=>{if(!u)return;u.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{u=null,z()}))}async function I(t){let n=o.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));p(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){p(e instanceof s?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=o.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){p(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let r=c;if(t.hidden=r.kind===`hidden`,t.dataset.state=r.kind,t.replaceChildren(),r.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(g(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in r?r.info.deviceName:r.deviceName}`,a.append(o),t.append(a);let s=document.createElement(`div`);s.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(r.kind===`saved`||r.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,p.append(m,h),s.append(d,p),d.append(g(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,r.kind){case`loading`:m.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,t.append(s);return;case`none`:m.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,t.append(s);return;case`unsupported`:m.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(s);return;case`error`:m.textContent=`Couldn't read the device's map`,h.textContent=r.message,v.append(i({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(s,v);return;case`saved`:m.textContent=_(r.info.mapId,r.local.name),m.textContent!==r.local.name&&(m.title=r.local.name),n(h,E(r.info)),p.append(j(`Saved in library`,`ok`)),r.local.thumbnail&&N(d,r.local.thumbnail),v.append(i({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${r.local.id}`)}));break;case`unsaved`:if(m.textContent=T(r.info),n(h,E(r.info)),p.append(j(`Not in library`,`warn`)),r.bundle&&F(d,r.bundle),r.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=f,p.append(e)}else v.append(i({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(i({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(l!==`none`&&!(r.kind===`unsaved`&&r.info.partial)&&(w.disabled=l!==`ready`,v.append(w)),u){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=u.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(u.frac*100)}%`,r.append(i),e.append(n,r),t.append(s,e);return}t.append(s,v)}let B=o.subscribe(()=>{k()!==b&&A()}),V=r.subscribe(()=>{!u&&(c.kind===`saved`||c.kind===`unsaved`)&&H()});async function H(){let e=c;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=m,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==m||n!==y||e!==c)){if(r)c={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)c={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{m++,B(),V()}}}function A(){if(o.client||!m())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,n){let r=P.get(n);r===void 0&&(r=n.map?await t(n.map,128).catch(()=>``):``,P.set(n,r)),r&&e.isConnected&&N(e,r)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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