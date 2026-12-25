import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{As as t,Es as n,Et as r,Jr as i,Kn as a,Kr as o,Ot as s,Qr as c,Qt as l,Yr as u,Zr as d,_n as f,an as p,hi as m,ls as h,vn as g}from"./app-startup-Dra4BZDo.js";import{i as _}from"./bridgeLive-CMN0K8e2.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await f.findByMapId(e);if(!t)return;let n=await f.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?c(n.map):{}}},importBundleObject:(e,t)=>f.importBundleObject(e,t)},b=new o(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:r(e.createdAt,!0)}}async function T(e,t){let r=a.client;if(!r?.isConnected){n(`No device connected`,{error:!0});return}try{e(await i(b,r,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;n(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let r=document.createElement(`section`);r.className=`devmap`,r.setAttribute(`aria-label`,`Map on the connected device`),r.hidden=!0;let i={kind:`hidden`},o=`none`,c=null,g=0,_=0,v=``,S=h({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=a.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,t=a.client,n=D(),r=n!==v;if(v=n,!t?.isConnected){i={kind:`hidden`},o=`none`,L();return}r&&(o=d(t)??`none`),(i.kind===`hidden`||r)&&(i={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let s=m.activeId(),c=()=>e===g&&t===a.client&&n===D(),[f,p]=await Promise.all([b.probe(t),u(t)]);if(!c())return;f.kind===`saved`&&s&&l(s,f.local.id);let h=A(f)!==A(i)||p!==o;i=f,o=p,h&&L()}function M(e,t){c||(c={label:e,frac:0},L(),t(e=>{if(!c)return;c.frac=e;let t=r.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{c=null,L()}))}async function P(t){let r=a.client;if(r?.isConnected)try{let i=await b.save(r,(e,n)=>t(n>0?e/n:0));n(`Map saved to library`),e.navigate(`/map/${i}`)}catch(e){n(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let r=a.client;if(r?.isConnected)try{await b.pull(r,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){n(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let n=i;if(r.hidden=n.kind===`hidden`,r.dataset.state=n.kind,r.replaceChildren(),n.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(t(`device`));let l=document.createElement(`span`);l.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,a.append(l),r.append(a);let u=document.createElement(`div`);u.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,f.append(m,g),u.append(d,f),d.append(t(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,n.kind){case`loading`:m.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,r.append(u);return;case`none`:m.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,r.append(u);return;case`unsupported`:m.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,r.append(u);return;case`error`:m.textContent=`Couldn't read the device's map`,g.textContent=n.message,_.append(h({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),r.append(u,_);return;case`saved`:m.textContent=p(n.info.mapId,n.local.name),m.textContent!==n.local.name&&(m.title=n.local.name),s(g,w(n.info)),f.append(k(`Saved in library`,`ok`)),n.local.thumbnail&&j(d,n.local.thumbnail),_.append(h({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:m.textContent=C(n.info),s(g,w(n.info)),f.append(k(`Not in library`,`warn`)),n.bundle&&N(d,n.bundle),_.append(h({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),h({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(o!==`none`&&(S.disabled=o!==`ready`,_.append(S)),c){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=c.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(c.frac*100)}%`,n.append(i),e.append(t,n),r.append(u,e);return}r.append(u,_)}let R=a.subscribe(()=>{D()!==v&&O()}),z=f.subscribe(()=>{!c&&(i.kind===`saved`||i.kind===`unsaved`)&&B()});async function B(){let e=i;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==_||e!==i)){if(r)i={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)i={kind:`unsaved`,info:e.info};else return;L()}}return{el:r,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(a.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await g(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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
`;export{C as a,v as i,D as n,b as o,T as r,S as s,O as t};