import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Dt as t,Gn as n,Ir as r,Lr as i,Nr as a,Pr as o,Tt as s,Zt as c,_n as l,ei as u,gn as d,in as f,jr as p,ms as m,qo as h,us as g}from"./app-startup-DmS2E4FO.js";import{i as _}from"./bridgeLive-CszHh7DT.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await d.findByMapId(e);if(!t)return;let n=await d.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?i(n.map):{}}},importBundleObject:(e,t)=>d.importBundleObject(e,t)},b=new p(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:s(e.createdAt,!0)}}async function T(e,t){let r=n.client;if(!r?.isConnected){g(`No device connected`,{error:!0});return}try{e(await a(b,r,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;g(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let i=document.createElement(`section`);i.className=`devmap`,i.setAttribute(`aria-label`,`Map on the connected device`),i.hidden=!0;let a={kind:`hidden`},s=`none`,l=null,p=0,_=0,v=``,S=h({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=n.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++p,t=n.client,i=D(),l=i!==v;if(v=i,!t?.isConnected){a={kind:`hidden`},s=`none`,L();return}l&&(s=r(t)??`none`),(a.kind===`hidden`||l)&&(a={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let d=u.activeId(),f=()=>e===p&&t===n.client&&i===D(),[m,h]=await Promise.all([b.probe(t),o(t)]);if(!f())return;m.kind===`saved`&&d&&c(d,m.local.id);let g=A(m)!==A(a)||h!==s;a=m,s=h,g&&L()}function M(e,t){l||(l={label:e,frac:0},L(),t(e=>{if(!l)return;l.frac=e;let t=i.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{l=null,L()}))}async function P(t){let r=n.client;if(r?.isConnected)try{let n=await b.save(r,(e,n)=>t(n>0?e/n:0));g(`Map saved to library`),e.navigate(`/map/${n}`)}catch(e){g(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let r=n.client;if(r?.isConnected)try{await b.pull(r,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){g(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let n=a;if(i.hidden=n.kind===`hidden`,i.dataset.state=n.kind,i.replaceChildren(),n.kind===`hidden`)return;let r=document.createElement(`div`);r.className=`devmap-eyebrow`,r.append(m(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,r.append(o),i.append(r);let c=document.createElement(`div`);c.className=`devmap-body`;let u=document.createElement(`div`);u.className=`map-thumb devmap-thumb`;let d=document.createElement(`div`);d.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&d.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,d.append(p,g),c.append(u,d),u.append(m(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,n.kind){case`loading`:p.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,i.append(c);return;case`none`:p.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,i.append(c);return;case`unsupported`:p.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,i.append(c);return;case`error`:p.textContent=`Couldn't read the device's map`,g.textContent=n.message,_.append(h({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),i.append(c,_);return;case`saved`:p.textContent=f(n.info.mapId,n.local.name),p.textContent!==n.local.name&&(p.title=n.local.name),t(g,w(n.info)),d.append(k(`Saved in library`,`ok`)),n.local.thumbnail&&j(u,n.local.thumbnail),_.append(h({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:p.textContent=C(n.info),t(g,w(n.info)),d.append(k(`Not in library`,`warn`)),n.bundle&&N(u,n.bundle),_.append(h({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),h({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(s!==`none`&&(S.disabled=s!==`ready`,_.append(S)),l){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=l.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(l.frac*100)}%`,n.append(r),e.append(t,n),i.append(c,e);return}i.append(c,_)}let R=n.subscribe(()=>{D()!==v&&O()}),z=d.subscribe(()=>{!l&&(a.kind===`saved`||a.kind===`unsaved`)&&B()});async function B(){let e=a;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=p,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==p||n!==_||e!==a)){if(r)a={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)a={kind:`unsaved`,info:e.info};else return;L()}}return{el:i,refresh:()=>void O(),dispose:()=>{p++,R(),z()}}}function O(){if(n.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await l(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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