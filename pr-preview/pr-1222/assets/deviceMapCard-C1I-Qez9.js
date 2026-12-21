import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Br as t,Et as n,Ir as r,Kn as i,Lr as a,Ot as o,Pr as s,Qo as c,Qt as l,_n as u,an as d,hs as f,ri as p,vn as m,ys as h,zr as g}from"./app-startup-DHAORgcJ.js";import{i as _}from"./bridgeLive-DQq9p6ve.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let n=await u.findByMapId(e);if(!n)return;let r=await u.get(n.id);return{id:n.id,name:n.name,thumbnail:n.thumbnail,...r?t(r.map):{}}},importBundleObject:(e,t)=>u.importBundleObject(e,t)},b=new s(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:n(e.createdAt,!0)}}async function T(e,t){let n=i.client;if(!n?.isConnected){f(`No device connected`,{error:!0});return}try{e(await r(b,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;f(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let n={kind:`hidden`},r=`none`,s=null,m=0,_=0,v=``,S=c({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=i.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++m,t=i.client,o=D(),s=o!==v;if(v=o,!t?.isConnected){n={kind:`hidden`},r=`none`,L();return}s&&(r=g(t)??`none`),(n.kind===`hidden`||s)&&(n={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let c=p.activeId(),u=()=>e===m&&t===i.client&&o===D(),[d,f]=await Promise.all([b.probe(t),a(t)]);if(!u())return;d.kind===`saved`&&c&&l(c,d.local.id);let h=A(d)!==A(n)||f!==r;n=d,r=f,h&&L()}function M(e,n){s||(s={label:e,frac:0},L(),n(e=>{if(!s)return;s.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{s=null,L()}))}async function P(t){let n=i.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));f(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){f(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=i.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){f(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let i=n;if(t.hidden=i.kind===`hidden`,t.dataset.state=i.kind,t.replaceChildren(),i.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(h(`device`));let l=document.createElement(`span`);l.textContent=`On ${`info`in i?i.info.deviceName:i.deviceName}`,a.append(l),t.append(a);let u=document.createElement(`div`);u.className=`devmap-body`;let f=document.createElement(`div`);f.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(i.kind===`saved`||i.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,p.append(m,g),u.append(f,p),f.append(h(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,i.kind){case`loading`:m.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,t.append(u);return;case`none`:m.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,t.append(u);return;case`unsupported`:m.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(u);return;case`error`:m.textContent=`Couldn't read the device's map`,g.textContent=i.message,_.append(c({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),t.append(u,_);return;case`saved`:m.textContent=d(i.info.mapId,i.local.name),m.textContent!==i.local.name&&(m.title=i.local.name),o(g,w(i.info)),p.append(k(`Saved in library`,`ok`)),i.local.thumbnail&&j(f,i.local.thumbnail),_.append(c({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${i.local.id}`)}));break;case`unsaved`:m.textContent=C(i.info),o(g,w(i.info)),p.append(k(`Not in library`,`warn`)),i.bundle&&N(f,i.bundle),_.append(c({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),c({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(r!==`none`&&(S.disabled=r!==`ready`,_.append(S)),s){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=s.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(s.frac*100)}%`,r.append(i),e.append(n,r),t.append(u,e);return}t.append(u,_)}let R=i.subscribe(()=>{D()!==v&&O()}),z=u.subscribe(()=>{!s&&(n.kind===`saved`||n.kind===`unsaved`)&&B()});async function B(){let e=n;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=m,r=++_,i=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==m||r!==_||e!==n)){if(i)n={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)n={kind:`unsaved`,info:e.info};else return;L()}}return{el:t,refresh:()=>void O(),dispose:()=>{m++,R(),z()}}}function O(){if(i.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await m(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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