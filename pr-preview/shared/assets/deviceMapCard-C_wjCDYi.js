import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$t as t,Ai as n,Di as r,Et as i,Li as a,Mi as o,Ni as s,Pc as c,Ri as l,Zc as u,bn as d,ki as f,po as p,sn as m,ta as h,tl as g,wr as _,wt as v,yn as y}from"./app-startup-4OWtZMOi.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await y.findByMapId(e);if(!t)return;let n=await y.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?s(n.map):{}}},importBundleObject:(e,t)=>y.importBundleObject(e,t)},S=new r(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:v(e.createdAt,!0)}}async function D(e,t){let n=_.client;if(!n?.isConnected){u(`No device connected`,{error:!0});return}try{e(await f(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;u(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof l?a:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let r=document.createElement(`section`);r.className=`devmap`,r.setAttribute(`aria-label`,`Map on the connected device`),r.hidden=!0;let s={kind:`hidden`},d=`none`,f=null,h=0,v=0,b=``,w=c({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=_.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++h,r=_.client,i=k(),a=i!==b;if(b=i,!r?.isConnected){s={kind:`hidden`},d=`none`,z();return}a&&(d=o(r)??`none`),(s.kind===`hidden`||a)&&(s={kind:`loading`,deviceName:r.welcome?.deviceName||`device`},z());let c=p.activeId(),l=()=>e===h&&r===_.client&&i===k(),[u,f]=await Promise.all([S.probe(r),n(r)]);if(!l())return;u.kind===`saved`&&c&&t(c,u.local.id);let m=M(u)!==M(s)||f!==d;s=u,d=f,m&&z()}function P(e,t){f||(f={label:e,frac:0},z(),t(e=>{if(!f)return;f.frac=e;let t=r.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{f=null,z()}))}async function I(t){let n=_.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));u(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){u(e instanceof l?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=_.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){u(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=s;if(r.hidden=t.kind===`hidden`,r.dataset.state=t.kind,r.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(g(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(o),r.append(n);let l=document.createElement(`div`);l.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,p.append(h,_),l.append(u,p),u.append(g(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,t.kind){case`loading`:h.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,r.append(l);return;case`none`:h.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,r.append(l);return;case`unsupported`:h.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,r.append(l);return;case`error`:h.textContent=`Couldn't read the device's map`,_.textContent=t.message,v.append(c({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),r.append(l,v);return;case`saved`:h.textContent=m(t.info.mapId,t.local.name),h.textContent!==t.local.name&&(h.title=t.local.name),i(_,E(t.info)),p.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(u,t.local.thumbnail),v.append(c({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(h.textContent=T(t.info),i(_,E(t.info)),p.append(j(`Not in library`,`warn`)),t.bundle&&F(u,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=a,p.append(e)}else v.append(c({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(c({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(d!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=d!==`ready`,v.append(w)),f){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=f.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(f.frac*100)}%`,n.append(i),e.append(t,n),r.append(l,e);return}r.append(l,v)}let B=_.subscribe(()=>{k()!==b&&A()}),V=y.subscribe(()=>{!f&&(s.kind===`saved`||s.kind===`unsaved`)&&H()});async function H(){let e=s;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=h,n=++v,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==h||n!==v||e!==s)){if(r)s={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)s={kind:`unsaved`,info:e.info};else return;z()}}return{el:r,refresh:()=>void A(),dispose:()=>{h++,B(),V()}}}function A(){if(_.client||!h())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await d(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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