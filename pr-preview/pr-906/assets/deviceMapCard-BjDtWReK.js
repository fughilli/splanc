import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Dt as t,Fr as n,Kn as r,Mr as i,Pr as a,Rr as o,Tt as s,Ut as c,_n as l,gn as u,in as d,ms as f,ni as p,qo as m,us as h,zr as g}from"./app-startup-BWwuzmZr.js";import{i as _}from"./bridgeLive-RSUMru2j.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await u.findByMapId(e);if(!t)return;let n=await u.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?g(n.map):{}}},importBundleObject:(e,t)=>u.importBundleObject(e,t)},b=new i(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:s(e.createdAt,!0)}}async function T(e,t){let n=r.client;if(!n?.isConnected){h(`No device connected`,{error:!0});return}try{e(await a(b,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;h(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let i=document.createElement(`section`);i.className=`devmap`,i.setAttribute(`aria-label`,`Map on the connected device`),i.hidden=!0;let a={kind:`hidden`},s=`none`,l=null,g=0,_=0,v=``,S=m({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=r.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,t=r.client,i=D(),l=i!==v;if(v=i,!t?.isConnected){a={kind:`hidden`},s=`none`,L();return}l&&(s=o(t)??`none`),(a.kind===`hidden`||l)&&(a={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let u=p.activeId(),d=()=>e===g&&t===r.client&&i===D(),[f,m]=await Promise.all([b.probe(t),n(t)]);if(!d())return;f.kind===`saved`&&u&&c(u,f.local.id);let h=A(f)!==A(a)||m!==s;a=f,s=m,h&&L()}function M(e,t){l||(l={label:e,frac:0},L(),t(e=>{if(!l)return;l.frac=e;let t=i.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{l=null,L()}))}async function P(t){let n=r.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));h(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){h(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=r.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){h(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let n=a;if(i.hidden=n.kind===`hidden`,i.dataset.state=n.kind,i.replaceChildren(),n.kind===`hidden`)return;let r=document.createElement(`div`);r.className=`devmap-eyebrow`,r.append(f(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,r.append(o),i.append(r);let c=document.createElement(`div`);c.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,p.append(h,g),c.append(u,p),u.append(f(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,n.kind){case`loading`:h.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,i.append(c);return;case`none`:h.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,i.append(c);return;case`unsupported`:h.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,i.append(c);return;case`error`:h.textContent=`Couldn't read the device's map`,g.textContent=n.message,_.append(m({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),i.append(c,_);return;case`saved`:h.textContent=d(n.info.mapId,n.local.name),h.textContent!==n.local.name&&(h.title=n.local.name),t(g,w(n.info)),p.append(k(`Saved in library`,`ok`)),n.local.thumbnail&&j(u,n.local.thumbnail),_.append(m({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:h.textContent=C(n.info),t(g,w(n.info)),p.append(k(`Not in library`,`warn`)),n.bundle&&N(u,n.bundle),_.append(m({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),m({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(s!==`none`&&(S.disabled=s!==`ready`,_.append(S)),l){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=l.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(l.frac*100)}%`,n.append(r),e.append(t,n),i.append(c,e);return}i.append(c,_)}let R=r.subscribe(()=>{D()!==v&&O()}),z=u.subscribe(()=>{!l&&(a.kind===`saved`||a.kind===`unsaved`)&&B()});async function B(){let e=a;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==_||e!==a)){if(r)a={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)a={kind:`unsaved`,info:e.info};else return;L()}}return{el:i,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(r.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await l(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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