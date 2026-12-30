import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ei as t,Eo as n,Er as r,Et as i,Ii as a,Li as o,Mi as s,Oi as c,Sl as l,bn as u,cn as d,en as f,ji as p,ki as m,sa as h,tl as g,vl as _,wt as v,xn as y}from"./app-startup-D1O2wCv_.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await u.findByMapId(e);if(!t)return;let n=await u.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?s(n.map):{}}},importBundleObject:(e,t)=>u.importBundleObject(e,t)},S=new t(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:v(e.createdAt,!0)}}async function D(e,t){let n=r.client;if(!n?.isConnected){_(`No device connected`,{error:!0});return}try{e(await c(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;_(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof o?a:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let s={kind:`hidden`},c=`none`,h=null,v=0,y=0,b=``,w=g({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=r.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++v,t=r.client,i=k(),a=i!==b;if(b=i,!t?.isConnected){s={kind:`hidden`},c=`none`,z();return}a&&(c=p(t)??`none`),(s.kind===`hidden`||a)&&(s={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let o=n.activeId(),l=()=>e===v&&t===r.client&&i===k(),[u,d]=await Promise.all([S.probe(t),m(t)]);if(!l())return;u.kind===`saved`&&o&&f(o,u.local.id);let h=M(u)!==M(s)||d!==c;s=u,c=d,h&&z()}function P(e,n){h||(h={label:e,frac:0},z(),n(e=>{if(!h)return;h.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{h=null,z()}))}async function I(t){let n=r.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));_(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){_(e instanceof o?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=r.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){_(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let n=s;if(t.hidden=n.kind===`hidden`,t.dataset.state=n.kind,t.replaceChildren(),n.kind===`hidden`)return;let r=document.createElement(`div`);r.className=`devmap-eyebrow`,r.append(l(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,r.append(o),t.append(r);let u=document.createElement(`div`);u.className=`devmap-body`;let f=document.createElement(`div`);f.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,p.append(m,_),u.append(f,p),f.append(l(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,n.kind){case`loading`:m.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,t.append(u);return;case`none`:m.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,t.append(u);return;case`unsupported`:m.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(u);return;case`error`:m.textContent=`Couldn't read the device's map`,_.textContent=n.message,v.append(g({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(u,v);return;case`saved`:m.textContent=d(n.info.mapId,n.local.name),m.textContent!==n.local.name&&(m.title=n.local.name),i(_,E(n.info)),p.append(j(`Saved in library`,`ok`)),n.local.thumbnail&&N(f,n.local.thumbnail),v.append(g({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:if(m.textContent=T(n.info),i(_,E(n.info)),p.append(j(`Not in library`,`warn`)),n.bundle&&F(f,n.bundle),n.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=a,p.append(e)}else v.append(g({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(g({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(c!==`none`&&!(n.kind===`unsaved`&&n.info.partial)&&(w.disabled=c!==`ready`,v.append(w)),h){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=h.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(h.frac*100)}%`,r.append(i),e.append(n,r),t.append(u,e);return}t.append(u,v)}let B=r.subscribe(()=>{k()!==b&&A()}),V=u.subscribe(()=>{!h&&(s.kind===`saved`||s.kind===`unsaved`)&&H()});async function H(){let e=s;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=v,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==v||n!==y||e!==s)){if(r)s={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)s={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{v++,B(),V()}}}function A(){if(r.client||!h())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await y(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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