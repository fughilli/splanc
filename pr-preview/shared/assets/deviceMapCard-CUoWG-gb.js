import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ar as t,At as n,Fi as r,Hi as i,Li as a,Mi as o,No as s,Ot as c,Pi as l,Ri as u,Tl as d,Tn as f,Ui as p,cl as m,fn as h,in as g,kl as _,pa as v,wn as y}from"./app-startup-ChisRYGe.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await y.findByMapId(e);if(!t)return;let n=await y.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?u(n.map):{}}},importBundleObject:(e,t)=>y.importBundleObject(e,t)},S=new o(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:c(e.createdAt,!0)}}async function D(e,n){let r=t.client;if(!r?.isConnected){d(`No device connected`,{error:!0});return}try{e(await l(S,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let t=e.code;d(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof p?i:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let o=document.createElement(`section`);o.className=`devmap`,o.setAttribute(`aria-label`,`Map on the connected device`),o.hidden=!0;let c={kind:`hidden`},l=`none`,u=null,f=0,v=0,b=``,w=m({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=t.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++f,n=t.client,i=k(),o=i!==b;if(b=i,!n?.isConnected){c={kind:`hidden`},l=`none`,z();return}o&&(l=a(n)??`none`),(c.kind===`hidden`||o)&&(c={kind:`loading`,deviceName:n.welcome?.deviceName||`device`},z());let u=s.activeId(),d=()=>e===f&&n===t.client&&i===k(),[p,m]=await Promise.all([S.probe(n),r(n)]);if(!d())return;p.kind===`saved`&&u&&g(u,p.local.id);let h=M(p)!==M(c)||m!==l;c=p,l=m,h&&z()}function P(e,t){u||(u={label:e,frac:0},z(),t(e=>{if(!u)return;u.frac=e;let t=o.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{u=null,z()}))}async function I(n){let r=t.client;if(r?.isConnected)try{let t=await S.save(r,(e,t)=>n(t>0?e/t:0));d(`Map saved to library`),e.navigate(`/map/${t}`)}catch(e){d(e instanceof p?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(n){let r=t.client;if(r?.isConnected)try{await S.pull(r,(e,t)=>n(t>0?e/t:0)),e.navigate(C)}catch(e){d(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=c;if(o.hidden=t.kind===`hidden`,o.dataset.state=t.kind,o.replaceChildren(),t.kind===`hidden`)return;let r=document.createElement(`div`);r.className=`devmap-eyebrow`,r.append(_(`device`));let a=document.createElement(`span`);a.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,r.append(a),o.append(r);let s=document.createElement(`div`);s.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,f.append(p,g),s.append(d,f),d.append(_(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,t.kind){case`loading`:p.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,o.append(s);return;case`none`:p.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,o.append(s);return;case`unsupported`:p.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,o.append(s);return;case`error`:p.textContent=`Couldn't read the device's map`,g.textContent=t.message,v.append(m({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),o.append(s,v);return;case`saved`:p.textContent=h(t.info.mapId,t.local.name),p.textContent!==t.local.name&&(p.title=t.local.name),n(g,E(t.info)),f.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(d,t.local.thumbnail),v.append(m({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(p.textContent=T(t.info),n(g,E(t.info)),f.append(j(`Not in library`,`warn`)),t.bundle&&F(d,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=i,f.append(e)}else v.append(m({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(m({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(l!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=l!==`ready`,v.append(w)),u){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=u.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(u.frac*100)}%`,n.append(r),e.append(t,n),o.append(s,e);return}o.append(s,v)}let B=t.subscribe(()=>{k()!==b&&A()}),V=y.subscribe(()=>{!u&&(c.kind===`saved`||c.kind===`unsaved`)&&H()});async function H(){let e=c;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=f,n=++v,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==f||n!==v||e!==c)){if(r)c={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)c={kind:`unsaved`,info:e.info};else return;z()}}return{el:o,refresh:()=>void A(),dispose:()=>{f++,B(),V()}}}function A(){if(t.client||!v())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await f(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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