import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bi as t,Dl as n,Dr as r,Dt as i,Fi as a,Fo as o,Mi as s,Pi as c,Sn as l,Tt as u,ji as d,jl as f,ki as p,ln as m,tn as h,ua as g,ul as _,xn as v,zi as y}from"./app-startup-Dh1MVTJS.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await v.findByMapId(e);if(!t)return;let n=await v.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?a(n.map):{}}},importBundleObject:(e,t)=>v.importBundleObject(e,t)},S=new p(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:u(e.createdAt,!0)}}async function D(e,i){let a=r.client;if(!a?.isConnected){n(`No device connected`,{error:!0});return}try{e(await d(S,a,(e,t)=>i?.(t>0?e/t:0)))}catch(e){let r=e.code;n(r===`no_map`?`This device has no map to calibrate against yet`:e instanceof t?y:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let a=document.createElement(`section`);a.className=`devmap`,a.setAttribute(`aria-label`,`Map on the connected device`),a.hidden=!0;let l={kind:`hidden`},u=`none`,d=null,p=0,g=0,b=``,w=_({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=r.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++p,t=r.client,n=k(),i=n!==b;if(b=n,!t?.isConnected){l={kind:`hidden`},u=`none`,z();return}i&&(u=c(t)??`none`),(l.kind===`hidden`||i)&&(l={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let a=o.activeId(),d=()=>e===p&&t===r.client&&n===k(),[f,m]=await Promise.all([S.probe(t),s(t)]);if(!d())return;f.kind===`saved`&&a&&h(a,f.local.id);let g=M(f)!==M(l)||m!==u;l=f,u=m,g&&z()}function P(e,t){d||(d={label:e,frac:0},z(),t(e=>{if(!d)return;d.frac=e;let t=a.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{d=null,z()}))}async function I(i){let a=r.client;if(a?.isConnected)try{let t=await S.save(a,(e,t)=>i(t>0?e/t:0));n(`Map saved to library`),e.navigate(`/map/${t}`)}catch(e){n(e instanceof t?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let i=r.client;if(i?.isConnected)try{await S.pull(i,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){n(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=l;if(a.hidden=t.kind===`hidden`,a.dataset.state=t.kind,a.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(f(`device`));let r=document.createElement(`span`);r.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(r),a.append(n);let o=document.createElement(`div`);o.className=`devmap-body`;let s=document.createElement(`div`);s.className=`map-thumb devmap-thumb`;let c=document.createElement(`div`);c.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&c.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,c.append(p,h),o.append(s,c),s.append(f(`map`));let g=document.createElement(`div`);switch(g.className=`devmap-actions`,t.kind){case`loading`:p.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,a.append(o);return;case`none`:p.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,a.append(o);return;case`unsupported`:p.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,a.append(o);return;case`error`:p.textContent=`Couldn't read the device's map`,h.textContent=t.message,g.append(_({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),a.append(o,g);return;case`saved`:p.textContent=m(t.info.mapId,t.local.name),p.textContent!==t.local.name&&(p.title=t.local.name),i(h,E(t.info)),c.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(s,t.local.thumbnail),g.append(_({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(p.textContent=T(t.info),i(h,E(t.info)),c.append(j(`Not in library`,`warn`)),t.bundle&&F(s,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=y,c.append(e)}else g.append(_({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));g.append(_({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(u!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=u!==`ready`,g.append(w)),d){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=d.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(d.frac*100)}%`,n.append(r),e.append(t,n),a.append(o,e);return}a.append(o,g)}let B=r.subscribe(()=>{k()!==b&&A()}),V=v.subscribe(()=>{!d&&(l.kind===`saved`||l.kind===`unsaved`)&&H()});async function H(){let e=l;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=p,n=++g,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==p||n!==g||e!==l)){if(r)l={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)l={kind:`unsaved`,info:e.info};else return;z()}}return{el:a,refresh:()=>void A(),dispose:()=>{p++,B(),V()}}}function A(){if(r.client||!g())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await l(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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