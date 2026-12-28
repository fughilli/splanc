import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ci as t,Dt as n,Tt as r,Vi as i,_c as a,bn as o,cn as s,dr as c,ec as l,en as u,gi as d,hi as f,pi as p,vi as m,wi as h,xc as g,xn as _,yi as v}from"./app-startup-Bc3Rdey1.js";import{i as y}from"./bridgeLive-BKVaJsqx.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await o.findByMapId(e);if(!t)return;let n=await o.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?v(n.map):{}}},importBundleObject:(e,t)=>o.importBundleObject(e,t)},S=new p(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:r(e.createdAt,!0)}}async function D(e,n){let r=c.client;if(!r?.isConnected){a(`No device connected`,{error:!0});return}try{e(await f(S,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let n=e.code;a(n===`no_map`?`This device has no map to calibrate against yet`:e instanceof h?t:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let r=document.createElement(`section`);r.className=`devmap`,r.setAttribute(`aria-label`,`Map on the connected device`),r.hidden=!0;let f={kind:`hidden`},p=`none`,_=null,v=0,y=0,b=``,w=l({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=c.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++v,t=c.client,n=k(),r=n!==b;if(b=n,!t?.isConnected){f={kind:`hidden`},p=`none`,z();return}r&&(p=m(t)??`none`),(f.kind===`hidden`||r)&&(f={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let a=i.activeId(),o=()=>e===v&&t===c.client&&n===k(),[s,l]=await Promise.all([S.probe(t),d(t)]);if(!o())return;s.kind===`saved`&&a&&u(a,s.local.id);let h=M(s)!==M(f)||l!==p;f=s,p=l,h&&z()}function P(e,t){_||(_={label:e,frac:0},z(),t(e=>{if(!_)return;_.frac=e;let t=r.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{_=null,z()}))}async function I(t){let n=c.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));a(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){a(e instanceof h?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=c.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){a(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let i=f;if(r.hidden=i.kind===`hidden`,r.dataset.state=i.kind,r.replaceChildren(),i.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(g(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in i?i.info.deviceName:i.deviceName}`,a.append(o),r.append(a);let c=document.createElement(`div`);c.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let d=document.createElement(`div`);d.className=`map-info`,(i.kind===`saved`||i.kind===`unsaved`)&&d.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,d.append(m,h),c.append(u,d),u.append(g(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,i.kind){case`loading`:m.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,r.append(c);return;case`none`:m.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,r.append(c);return;case`unsupported`:m.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,r.append(c);return;case`error`:m.textContent=`Couldn't read the device's map`,h.textContent=i.message,v.append(l({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),r.append(c,v);return;case`saved`:m.textContent=s(i.info.mapId,i.local.name),m.textContent!==i.local.name&&(m.title=i.local.name),n(h,E(i.info)),d.append(j(`Saved in library`,`ok`)),i.local.thumbnail&&N(u,i.local.thumbnail),v.append(l({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${i.local.id}`)}));break;case`unsaved`:if(m.textContent=T(i.info),n(h,E(i.info)),d.append(j(`Not in library`,`warn`)),i.bundle&&F(u,i.bundle),i.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=t,d.append(e)}else v.append(l({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(l({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(p!==`none`&&!(i.kind===`unsaved`&&i.info.partial)&&(w.disabled=p!==`ready`,v.append(w)),_){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=_.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(_.frac*100)}%`,n.append(i),e.append(t,n),r.append(c,e);return}r.append(c,v)}let B=c.subscribe(()=>{k()!==b&&A()}),V=o.subscribe(()=>{!_&&(f.kind===`saved`||f.kind===`unsaved`)&&H()});async function H(){let e=f;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=v,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==v||n!==y||e!==f)){if(r)f={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)f={kind:`unsaved`,info:e.info};else return;z()}}return{el:r,refresh:()=>void A(),dispose:()=>{v++,B(),V()}}}function A(){if(c.client||!y())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await _(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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