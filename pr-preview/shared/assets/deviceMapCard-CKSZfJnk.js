import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bi as t,Dt as n,Fi as r,Gc as i,Mi as a,Pi as o,Tr as s,Tt as c,bn as l,cl as u,cn as d,en as f,fl as p,ji as m,ki as h,ra as g,wo as _,xn as v,zi as y}from"./app-startup-B0xuGUox.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await l.findByMapId(e);if(!t)return;let n=await l.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?r(n.map):{}}},importBundleObject:(e,t)=>l.importBundleObject(e,t)},S=new h(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:c(e.createdAt,!0)}}async function D(e,n){let r=s.client;if(!r?.isConnected){u(`No device connected`,{error:!0});return}try{e(await m(S,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let n=e.code;u(n===`no_map`?`This device has no map to calibrate against yet`:e instanceof t?y:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let r=document.createElement(`section`);r.className=`devmap`,r.setAttribute(`aria-label`,`Map on the connected device`),r.hidden=!0;let c={kind:`hidden`},m=`none`,h=null,g=0,v=0,b=``,w=i({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=s.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++g,t=s.client,n=k(),r=n!==b;if(b=n,!t?.isConnected){c={kind:`hidden`},m=`none`,z();return}r&&(m=o(t)??`none`),(c.kind===`hidden`||r)&&(c={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let i=_.activeId(),l=()=>e===g&&t===s.client&&n===k(),[u,d]=await Promise.all([S.probe(t),a(t)]);if(!l())return;u.kind===`saved`&&i&&f(i,u.local.id);let p=M(u)!==M(c)||d!==m;c=u,m=d,p&&z()}function P(e,t){h||(h={label:e,frac:0},z(),t(e=>{if(!h)return;h.frac=e;let t=r.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{h=null,z()}))}async function I(n){let r=s.client;if(r?.isConnected)try{let t=await S.save(r,(e,t)=>n(t>0?e/t:0));u(`Map saved to library`),e.navigate(`/map/${t}`)}catch(e){u(e instanceof t?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=s.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){u(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=c;if(r.hidden=t.kind===`hidden`,r.dataset.state=t.kind,r.replaceChildren(),t.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(p(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,a.append(o),r.append(a);let s=document.createElement(`div`);s.className=`devmap-body`;let l=document.createElement(`div`);l.className=`map-thumb devmap-thumb`;let u=document.createElement(`div`);u.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&u.classList.add(`map-info--with-date`);let f=document.createElement(`div`);f.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,u.append(f,g),s.append(l,u),l.append(p(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:f.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,r.append(s);return;case`none`:f.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,r.append(s);return;case`unsupported`:f.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,r.append(s);return;case`error`:f.textContent=`Couldn't read the device's map`,g.textContent=t.message,_.append(i({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),r.append(s,_);return;case`saved`:f.textContent=d(t.info.mapId,t.local.name),f.textContent!==t.local.name&&(f.title=t.local.name),n(g,E(t.info)),u.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(l,t.local.thumbnail),_.append(i({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(f.textContent=T(t.info),n(g,E(t.info)),u.append(j(`Not in library`,`warn`)),t.bundle&&F(l,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=y,u.append(e)}else _.append(i({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));_.append(i({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(m!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=m!==`ready`,_.append(w)),h){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=h.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(h.frac*100)}%`,n.append(i),e.append(t,n),r.append(s,e);return}r.append(s,_)}let B=s.subscribe(()=>{k()!==b&&A()}),V=l.subscribe(()=>{!h&&(c.kind===`saved`||c.kind===`unsaved`)&&H()});async function H(){let e=c;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++v,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==v||e!==c)){if(r)c={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)c={kind:`unsaved`,info:e.info};else return;z()}}return{el:r,refresh:()=>void A(),dispose:()=>{g++,B(),V()}}}function A(){if(s.client||!g())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await v(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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