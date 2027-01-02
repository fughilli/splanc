import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Dn as t,Dt as n,En as r,Ki as i,Mr as a,Qi as o,Tt as s,Ui as c,Vi as l,Wi as u,Wl as d,Zi as f,ba as p,du as m,mn as h,ns as g,on as _,qi as v,su as y}from"./app-startup-dMxuCsrw.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await r.findByMapId(e);if(!t)return;let n=await r.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?v(n.map):{}}},importBundleObject:(e,t)=>r.importBundleObject(e,t)},S=new l(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:s(e.createdAt,!0)}}async function D(e,t){let n=a.client;if(!n?.isConnected){y(`No device connected`,{error:!0});return}try{e(await c(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;y(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof o?f:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let s={kind:`hidden`},c=`none`,l=null,p=0,v=0,b=``,w=d({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=a.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++p,t=a.client,n=k(),r=n!==b;if(b=n,!t?.isConnected){s={kind:`hidden`},c=`none`,z();return}r&&(c=i(t)??`none`),(s.kind===`hidden`||r)&&(s={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let o=g.activeId(),l=()=>e===p&&t===a.client&&n===k(),[d,f]=await Promise.all([S.probe(t),u(t)]);if(!l())return;d.kind===`saved`&&o&&_(o,d.local.id);let m=M(d)!==M(s)||f!==c;s=d,c=f,m&&z()}function P(e,n){l||(l={label:e,frac:0},z(),n(e=>{if(!l)return;l.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{l=null,z()}))}async function I(t){let n=a.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));y(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){y(e instanceof o?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=a.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){y(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let r=s;if(t.hidden=r.kind===`hidden`,t.dataset.state=r.kind,t.replaceChildren(),r.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(m(`device`));let a=document.createElement(`span`);a.textContent=`On ${`info`in r?r.info.deviceName:r.deviceName}`,i.append(a),t.append(i);let o=document.createElement(`div`);o.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(r.kind===`saved`||r.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let g=document.createElement(`div`);g.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,p.append(g,_),o.append(u,p),u.append(m(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,r.kind){case`loading`:g.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,t.append(o);return;case`none`:g.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,t.append(o);return;case`unsupported`:g.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(o);return;case`error`:g.textContent=`Couldn't read the device's map`,_.textContent=r.message,v.append(d({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(o,v);return;case`saved`:g.textContent=h(r.info.mapId,r.local.name),g.textContent!==r.local.name&&(g.title=r.local.name),n(_,E(r.info)),p.append(j(`Saved in library`,`ok`)),r.local.thumbnail&&N(u,r.local.thumbnail),v.append(d({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${r.local.id}`)}));break;case`unsaved`:if(g.textContent=T(r.info),n(_,E(r.info)),p.append(j(`Not in library`,`warn`)),r.bundle&&F(u,r.bundle),r.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=f,p.append(e)}else v.append(d({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(d({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(c!==`none`&&!(r.kind===`unsaved`&&r.info.partial)&&(w.disabled=c!==`ready`,v.append(w)),l){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=l.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(l.frac*100)}%`,r.append(i),e.append(n,r),t.append(o,e);return}t.append(o,v)}let B=a.subscribe(()=>{k()!==b&&A()}),V=r.subscribe(()=>{!l&&(s.kind===`saved`||s.kind===`unsaved`)&&H()});async function H(){let e=s;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=p,n=++v,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==p||n!==v||e!==s)){if(r)s={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)s={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{p++,B(),V()}}}function A(){if(a.client||!p())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,n){let r=P.get(n);r===void 0&&(r=n.map?await t(n.map,128).catch(()=>``):``,P.set(n,r)),r&&e.isConnected&&N(e,r)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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