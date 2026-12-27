import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Dt as t,Ks as n,Ni as r,Tt as i,ai as a,bn as o,ci as s,cn as c,di as l,dr as u,en as d,gi as f,hi as p,lc as m,pc as h,si as g,ui as _,xn as v}from"./app-startup-DphPpEg_.js";import{i as y}from"./bridgeLive-Do4PFYw7.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await o.findByMapId(e);if(!t)return;let n=await o.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?l(n.map):{}}},importBundleObject:(e,t)=>o.importBundleObject(e,t)},S=new a(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:i(e.createdAt,!0)}}async function D(e,t){let n=u.client;if(!n?.isConnected){m(`No device connected`,{error:!0});return}try{e(await g(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;m(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof f?p:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let i=document.createElement(`section`);i.className=`devmap`,i.setAttribute(`aria-label`,`Map on the connected device`),i.hidden=!0;let a={kind:`hidden`},l=`none`,g=null,v=0,y=0,b=``,w=n({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=u.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++v,t=u.client,n=k(),i=n!==b;if(b=n,!t?.isConnected){a={kind:`hidden`},l=`none`,z();return}i&&(l=_(t)??`none`),(a.kind===`hidden`||i)&&(a={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let o=r.activeId(),c=()=>e===v&&t===u.client&&n===k(),[f,p]=await Promise.all([S.probe(t),s(t)]);if(!c())return;f.kind===`saved`&&o&&d(o,f.local.id);let m=M(f)!==M(a)||p!==l;a=f,l=p,m&&z()}function P(e,t){g||(g={label:e,frac:0},z(),t(e=>{if(!g)return;g.frac=e;let t=i.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{g=null,z()}))}async function I(t){let n=u.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));m(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){m(e instanceof f?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=u.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){m(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let r=a;if(i.hidden=r.kind===`hidden`,i.dataset.state=r.kind,i.replaceChildren(),r.kind===`hidden`)return;let o=document.createElement(`div`);o.className=`devmap-eyebrow`,o.append(h(`device`));let s=document.createElement(`span`);s.textContent=`On ${`info`in r?r.info.deviceName:r.deviceName}`,o.append(s),i.append(o);let u=document.createElement(`div`);u.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(r.kind===`saved`||r.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,f.append(m,_),u.append(d,f),d.append(h(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,r.kind){case`loading`:m.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,i.append(u);return;case`none`:m.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,i.append(u);return;case`unsupported`:m.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,i.append(u);return;case`error`:m.textContent=`Couldn't read the device's map`,_.textContent=r.message,v.append(n({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),i.append(u,v);return;case`saved`:m.textContent=c(r.info.mapId,r.local.name),m.textContent!==r.local.name&&(m.title=r.local.name),t(_,E(r.info)),f.append(j(`Saved in library`,`ok`)),r.local.thumbnail&&N(d,r.local.thumbnail),v.append(n({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${r.local.id}`)}));break;case`unsaved`:if(m.textContent=T(r.info),t(_,E(r.info)),f.append(j(`Not in library`,`warn`)),r.bundle&&F(d,r.bundle),r.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=p,f.append(e)}else v.append(n({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(n({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(l!==`none`&&!(r.kind===`unsaved`&&r.info.partial)&&(w.disabled=l!==`ready`,v.append(w)),g){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=g.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(g.frac*100)}%`,n.append(r),e.append(t,n),i.append(u,e);return}i.append(u,v)}let B=u.subscribe(()=>{k()!==b&&A()}),V=o.subscribe(()=>{!g&&(a.kind===`saved`||a.kind===`unsaved`)&&H()});async function H(){let e=a;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=v,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==v||n!==y||e!==a)){if(r)a={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)a={kind:`unsaved`,info:e.info};else return;z()}}return{el:i,refresh:()=>void A(),dispose:()=>{v++,B(),V()}}}function A(){if(u.client||!y())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await v(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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