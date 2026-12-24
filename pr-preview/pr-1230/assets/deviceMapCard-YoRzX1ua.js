import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Ds as t,Et as n,Jr as r,Kn as i,Kr as a,Ot as o,Qr as s,Qt as c,Yr as l,Zr as u,_n as d,an as f,hi as p,js as m,us as h,vn as g}from"./app-startup-Beg7k0C0.js";import{i as _}from"./bridgeLive-BiRF1yJ6.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await d.findByMapId(e);if(!t)return;let n=await d.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?s(n.map):{}}},importBundleObject:(e,t)=>d.importBundleObject(e,t)},b=new a(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:n(e.createdAt,!0)}}async function T(e,n){let a=i.client;if(!a?.isConnected){t(`No device connected`,{error:!0});return}try{e(await r(b,a,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let n=e.code;t(n===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let n=document.createElement(`section`);n.className=`devmap`,n.setAttribute(`aria-label`,`Map on the connected device`),n.hidden=!0;let r={kind:`hidden`},a=`none`,s=null,g=0,_=0,v=``,S=h({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=i.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,t=i.client,n=D(),o=n!==v;if(v=n,!t?.isConnected){r={kind:`hidden`},a=`none`,L();return}o&&(a=u(t)??`none`),(r.kind===`hidden`||o)&&(r={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let s=p.activeId(),d=()=>e===g&&t===i.client&&n===D(),[f,m]=await Promise.all([b.probe(t),l(t)]);if(!d())return;f.kind===`saved`&&s&&c(s,f.local.id);let h=A(f)!==A(r)||m!==a;r=f,a=m,h&&L()}function M(e,t){s||(s={label:e,frac:0},L(),t(e=>{if(!s)return;s.frac=e;let t=n.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{s=null,L()}))}async function P(n){let r=i.client;if(r?.isConnected)try{let i=await b.save(r,(e,t)=>n(t>0?e/t:0));t(`Map saved to library`),e.navigate(`/map/${i}`)}catch(e){t(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(n){let r=i.client;if(r?.isConnected)try{await b.pull(r,(e,t)=>n(t>0?e/t:0)),e.navigate(x)}catch(e){t(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let t=r;if(n.hidden=t.kind===`hidden`,n.dataset.state=t.kind,n.replaceChildren(),t.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(m(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,i.append(c),n.append(i);let l=document.createElement(`div`);l.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let d=document.createElement(`div`);d.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&d.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,d.append(p,g),l.append(u,d),u.append(m(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:p.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,n.append(l);return;case`none`:p.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,n.append(l);return;case`unsupported`:p.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,n.append(l);return;case`error`:p.textContent=`Couldn't read the device's map`,g.textContent=t.message,_.append(h({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),n.append(l,_);return;case`saved`:p.textContent=f(t.info.mapId,t.local.name),p.textContent!==t.local.name&&(p.title=t.local.name),o(g,w(t.info)),d.append(k(`Saved in library`,`ok`)),t.local.thumbnail&&j(u,t.local.thumbnail),_.append(h({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:p.textContent=C(t.info),o(g,w(t.info)),d.append(k(`Not in library`,`warn`)),t.bundle&&N(u,t.bundle),_.append(h({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),h({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(a!==`none`&&(S.disabled=a!==`ready`,_.append(S)),s){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=s.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(s.frac*100)}%`,r.append(i),e.append(t,r),n.append(l,e);return}n.append(l,_)}let R=i.subscribe(()=>{D()!==v&&O()}),z=d.subscribe(()=>{!s&&(r.kind===`saved`||r.kind===`unsaved`)&&B()});async function B(){let e=r;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++_,i=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==_||e!==r)){if(i)r={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)r={kind:`unsaved`,info:e.info};else return;L()}}return{el:n,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(i.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await g(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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