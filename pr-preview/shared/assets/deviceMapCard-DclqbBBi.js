import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{En as t,Fi as n,Ii as r,Lo as i,Ni as a,Nl as o,Ri as s,Tn as c,Ui as l,Wi as u,an as d,fl as f,jr as p,jt as m,kl as h,kt as g,ma as _,pn as v,zi as y}from"./app-startup-CprrWBh-.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await c.findByMapId(e);if(!t)return;let n=await c.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?y(n.map):{}}},importBundleObject:(e,t)=>c.importBundleObject(e,t)},S=new a(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:g(e.createdAt,!0)}}async function D(e,t){let r=p.client;if(!r?.isConnected){h(`No device connected`,{error:!0});return}try{e(await n(S,r,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;h(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof u?l:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let n={kind:`hidden`},a=`none`,g=null,_=0,y=0,b=``,w=f({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=p.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++_,t=p.client,o=k(),c=o!==b;if(b=o,!t?.isConnected){n={kind:`hidden`},a=`none`,z();return}c&&(a=s(t)??`none`),(n.kind===`hidden`||c)&&(n={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let l=i.activeId(),u=()=>e===_&&t===p.client&&o===k(),[f,m]=await Promise.all([S.probe(t),r(t)]);if(!u())return;f.kind===`saved`&&l&&d(l,f.local.id);let h=M(f)!==M(n)||m!==a;n=f,a=m,h&&z()}function P(e,n){g||(g={label:e,frac:0},z(),n(e=>{if(!g)return;g.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{g=null,z()}))}async function I(t){let n=p.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));h(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){h(e instanceof u?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=p.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){h(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let r=n;if(t.hidden=r.kind===`hidden`,t.dataset.state=r.kind,t.replaceChildren(),r.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(o(`device`));let s=document.createElement(`span`);s.textContent=`On ${`info`in r?r.info.deviceName:r.deviceName}`,i.append(s),t.append(i);let c=document.createElement(`div`);c.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let d=document.createElement(`div`);d.className=`map-info`,(r.kind===`saved`||r.kind===`unsaved`)&&d.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,d.append(p,h),c.append(u,d),u.append(o(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,r.kind){case`loading`:p.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,t.append(c);return;case`none`:p.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,t.append(c);return;case`unsupported`:p.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(c);return;case`error`:p.textContent=`Couldn't read the device's map`,h.textContent=r.message,_.append(f({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(c,_);return;case`saved`:p.textContent=v(r.info.mapId,r.local.name),p.textContent!==r.local.name&&(p.title=r.local.name),m(h,E(r.info)),d.append(j(`Saved in library`,`ok`)),r.local.thumbnail&&N(u,r.local.thumbnail),_.append(f({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${r.local.id}`)}));break;case`unsaved`:if(p.textContent=T(r.info),m(h,E(r.info)),d.append(j(`Not in library`,`warn`)),r.bundle&&F(u,r.bundle),r.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=l,d.append(e)}else _.append(f({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));_.append(f({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(a!==`none`&&!(r.kind===`unsaved`&&r.info.partial)&&(w.disabled=a!==`ready`,_.append(w)),g){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=g.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(g.frac*100)}%`,r.append(i),e.append(n,r),t.append(c,e);return}t.append(c,_)}let B=p.subscribe(()=>{k()!==b&&A()}),V=c.subscribe(()=>{!g&&(n.kind===`saved`||n.kind===`unsaved`)&&H()});async function H(){let e=n;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=_,r=++y,i=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==_||r!==y||e!==n)){if(i)n={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)n={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{_++,B(),V()}}}function A(){if(p.client||!_())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,n){let r=P.get(n);r===void 0&&(r=n.map?await t(n.map,128).catch(()=>``):``,P.set(n,r)),r&&e.isConnected&&N(e,r)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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