import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bo as t,En as n,Fi as r,Ii as i,Il as a,Ml as o,Ni as s,Ri as c,Tn as l,Ui as u,Wi as d,an as f,hl as p,jr as m,jt as h,kt as g,ma as _,pn as v,zi as y}from"./app-startup-BQav_rUt.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await l.findByMapId(e);if(!t)return;let n=await l.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?y(n.map):{}}},importBundleObject:(e,t)=>l.importBundleObject(e,t)},S=new s(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:g(e.createdAt,!0)}}async function D(e,t){let n=m.client;if(!n?.isConnected){o(`No device connected`,{error:!0});return}try{e(await r(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;o(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof d?u:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let n=document.createElement(`section`);n.className=`devmap`,n.setAttribute(`aria-label`,`Map on the connected device`),n.hidden=!0;let r={kind:`hidden`},s=`none`,g=null,_=0,y=0,b=``,w=p({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=m.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++_,n=m.client,a=k(),o=a!==b;if(b=a,!n?.isConnected){r={kind:`hidden`},s=`none`,z();return}o&&(s=c(n)??`none`),(r.kind===`hidden`||o)&&(r={kind:`loading`,deviceName:n.welcome?.deviceName||`device`},z());let l=t.activeId(),u=()=>e===_&&n===m.client&&a===k(),[d,p]=await Promise.all([S.probe(n),i(n)]);if(!u())return;d.kind===`saved`&&l&&f(l,d.local.id);let h=M(d)!==M(r)||p!==s;r=d,s=p,h&&z()}function P(e,t){g||(g={label:e,frac:0},z(),t(e=>{if(!g)return;g.frac=e;let t=n.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{g=null,z()}))}async function I(t){let n=m.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));o(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){o(e instanceof d?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=m.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){o(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=r;if(n.hidden=t.kind===`hidden`,n.dataset.state=t.kind,n.replaceChildren(),t.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(a(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,i.append(o),n.append(i);let c=document.createElement(`div`);c.className=`devmap-body`;let l=document.createElement(`div`);l.className=`map-thumb devmap-thumb`;let d=document.createElement(`div`);d.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&d.classList.add(`map-info--with-date`);let f=document.createElement(`div`);f.className=`map-name`;let m=document.createElement(`div`);m.className=`map-meta metric`,d.append(f,m),c.append(l,d),l.append(a(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:f.textContent=`Checking the device's map…`,m.textContent=`Reading its size and id`,n.append(c);return;case`none`:f.textContent=`No map on this device yet`,m.textContent=`Map it with +, or send a map from your library.`,n.append(c);return;case`unsupported`:f.textContent=`Can't read this device's map`,m.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,n.append(c);return;case`error`:f.textContent=`Couldn't read the device's map`,m.textContent=t.message,_.append(p({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),n.append(c,_);return;case`saved`:f.textContent=v(t.info.mapId,t.local.name),f.textContent!==t.local.name&&(f.title=t.local.name),h(m,E(t.info)),d.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(l,t.local.thumbnail),_.append(p({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(f.textContent=T(t.info),h(m,E(t.info)),d.append(j(`Not in library`,`warn`)),t.bundle&&F(l,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=u,d.append(e)}else _.append(p({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));_.append(p({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(s!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=s!==`ready`,_.append(w)),g){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=g.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(g.frac*100)}%`,r.append(i),e.append(t,r),n.append(c,e);return}n.append(c,_)}let B=m.subscribe(()=>{k()!==b&&A()}),V=l.subscribe(()=>{!g&&(r.kind===`saved`||r.kind===`unsaved`)&&H()});async function H(){let e=r;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=_,n=++y,i=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==_||n!==y||e!==r)){if(i)r={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)r={kind:`unsaved`,info:e.info};else return;z()}}return{el:n,refresh:()=>void A(),dispose:()=>{_++,B(),V()}}}function A(){if(m.client||!_())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let r=P.get(t);r===void 0&&(r=t.map?await n(t.map,128).catch(()=>``):``,P.set(t,r)),r&&e.isConnected&&N(e,r)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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