import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Br as t,Et as n,Gr as r,Hr as i,Kn as a,Kr as o,Ot as s,Qt as c,Ur as l,_n as u,an as d,bs as f,li as p,rs as m,vn as h,ws as g}from"./app-startup-oeX-OtkE.js";import{i as _}from"./bridgeLive-IaAJEIaQ.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await u.findByMapId(e);if(!t)return;let n=await u.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?o(n.map):{}}},importBundleObject:(e,t)=>u.importBundleObject(e,t)},b=new t(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:n(e.createdAt,!0)}}async function T(e,t){let n=a.client;if(!n?.isConnected){f(`No device connected`,{error:!0});return}try{e(await i(b,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;f(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let n={kind:`hidden`},i=`none`,o=null,h=0,_=0,v=``,S=m({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=a.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++h,t=a.client,o=D(),s=o!==v;if(v=o,!t?.isConnected){n={kind:`hidden`},i=`none`,L();return}s&&(i=r(t)??`none`),(n.kind===`hidden`||s)&&(n={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let u=p.activeId(),d=()=>e===h&&t===a.client&&o===D(),[f,m]=await Promise.all([b.probe(t),l(t)]);if(!d())return;f.kind===`saved`&&u&&c(u,f.local.id);let g=A(f)!==A(n)||m!==i;n=f,i=m,g&&L()}function M(e,n){o||(o={label:e,frac:0},L(),n(e=>{if(!o)return;o.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{o=null,L()}))}async function P(t){let n=a.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));f(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){f(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=a.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){f(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let r=n;if(t.hidden=r.kind===`hidden`,t.dataset.state=r.kind,t.replaceChildren(),r.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(g(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in r?r.info.deviceName:r.deviceName}`,a.append(c),t.append(a);let l=document.createElement(`div`);l.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(r.kind===`saved`||r.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,f.append(p,h),l.append(u,f),u.append(g(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,r.kind){case`loading`:p.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,t.append(l);return;case`none`:p.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,t.append(l);return;case`unsupported`:p.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(l);return;case`error`:p.textContent=`Couldn't read the device's map`,h.textContent=r.message,_.append(m({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),t.append(l,_);return;case`saved`:p.textContent=d(r.info.mapId,r.local.name),p.textContent!==r.local.name&&(p.title=r.local.name),s(h,w(r.info)),f.append(k(`Saved in library`,`ok`)),r.local.thumbnail&&j(u,r.local.thumbnail),_.append(m({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${r.local.id}`)}));break;case`unsaved`:p.textContent=C(r.info),s(h,w(r.info)),f.append(k(`Not in library`,`warn`)),r.bundle&&N(u,r.bundle),_.append(m({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),m({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(i!==`none`&&(S.disabled=i!==`ready`,_.append(S)),o){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=o.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(o.frac*100)}%`,r.append(i),e.append(n,r),t.append(l,e);return}t.append(l,_)}let R=a.subscribe(()=>{D()!==v&&O()}),z=u.subscribe(()=>{!o&&(n.kind===`saved`||n.kind===`unsaved`)&&B()});async function B(){let e=n;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=h,r=++_,i=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==h||r!==_||e!==n)){if(i)n={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)n={kind:`unsaved`,info:e.info};else return;L()}}return{el:t,refresh:()=>void O(),dispose:()=>{h++,R(),z()}}}function O(){if(a.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await h(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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