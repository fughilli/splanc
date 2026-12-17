import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bt as t,Cr as n,Da as r,Ja as i,St as a,Wa as o,Y as s,Z as c,ar as l,er as u,kt as d,mn as f,nr as p,or as m,rr as h,zt as g}from"./app-startup-uqhn5k0k.js";import{i as _}from"./bridgeLive-DApQdTIG.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await g.findByMapId(e);if(!t)return;let n=await g.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?m(n.map):{}}},importBundleObject:(e,t)=>g.importBundleObject(e,t)},b=new u(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:s(e.createdAt,!0)}}async function T(e,t){let n=f.client;if(!n?.isConnected){o(`No device connected`,{error:!0});return}try{e(await p(b,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;o(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let s={kind:`hidden`},u=`none`,p=null,m=0,_=0,v=``,S=r({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=f.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++m,t=f.client,r=D(),i=r!==v;if(v=r,!t?.isConnected){s={kind:`hidden`},u=`none`,L();return}i&&(u=l(t)??`none`),(s.kind===`hidden`||i)&&(s={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let o=n.activeId(),c=()=>e===m&&t===f.client&&r===D(),[d,p]=await Promise.all([b.probe(t),h(t)]);if(!c())return;d.kind===`saved`&&o&&a(o,d.local.id);let g=A(d)!==A(s)||p!==u;s=d,u=p,g&&L()}function M(e,n){p||(p={label:e,frac:0},L(),n(e=>{if(!p)return;p.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{p=null,L()}))}async function P(t){let n=f.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));o(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){o(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=f.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){o(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let n=s;if(t.hidden=n.kind===`hidden`,t.dataset.state=n.kind,t.replaceChildren(),n.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(i(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,a.append(o),t.append(a);let l=document.createElement(`div`);l.className=`devmap-body`;let f=document.createElement(`div`);f.className=`map-thumb devmap-thumb`;let m=document.createElement(`div`);m.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&m.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,m.append(h,g),l.append(f,m),f.append(i(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,n.kind){case`loading`:h.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,t.append(l);return;case`none`:h.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,t.append(l);return;case`unsupported`:h.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(l);return;case`error`:h.textContent=`Couldn't read the device's map`,g.textContent=n.message,_.append(r({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),t.append(l,_);return;case`saved`:h.textContent=d(n.info.mapId,n.local.name),h.textContent!==n.local.name&&(h.title=n.local.name),c(g,w(n.info)),m.append(k(`Saved in library`,`ok`)),n.local.thumbnail&&j(f,n.local.thumbnail),_.append(r({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:h.textContent=C(n.info),c(g,w(n.info)),m.append(k(`Not in library`,`warn`)),n.bundle&&N(f,n.bundle),_.append(r({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),r({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(u!==`none`&&(S.disabled=u!==`ready`,_.append(S)),p){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=p.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(p.frac*100)}%`,r.append(i),e.append(n,r),t.append(l,e);return}t.append(l,_)}let R=f.subscribe(()=>{D()!==v&&O()}),z=g.subscribe(()=>{!p&&(s.kind===`saved`||s.kind===`unsaved`)&&B()});async function B(){let e=s;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=m,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==m||n!==_||e!==s)){if(r)s={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)s={kind:`unsaved`,info:e.info};else return;L()}}return{el:t,refresh:()=>void O(),dispose:()=>{m++,R(),z()}}}function O(){if(f.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,n){let r=M.get(n);r===void 0&&(r=n.map?await t(n.map,128).catch(()=>``):``,M.set(n,r)),r&&e.isConnected&&j(e,r)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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