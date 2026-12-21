import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Br as t,Et as n,Hr as r,Kn as i,Lr as a,Ot as o,Qt as s,Ur as c,_n as l,_s as u,an as d,es as f,oi as p,vn as m,xs as h,zr as g}from"./app-startup-DD5wVSdg.js";import{i as _}from"./bridgeLive-CVoDAD3D.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await l.findByMapId(e);if(!t)return;let n=await l.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?c(n.map):{}}},importBundleObject:(e,t)=>l.importBundleObject(e,t)},b=new a(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:n(e.createdAt,!0)}}async function T(e,t){let n=i.client;if(!n?.isConnected){u(`No device connected`,{error:!0});return}try{e(await g(b,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;u(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let n=document.createElement(`section`);n.className=`devmap`,n.setAttribute(`aria-label`,`Map on the connected device`),n.hidden=!0;let a={kind:`hidden`},c=`none`,m=null,g=0,_=0,v=``,S=f({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=i.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,n=i.client,o=D(),l=o!==v;if(v=o,!n?.isConnected){a={kind:`hidden`},c=`none`,L();return}l&&(c=r(n)??`none`),(a.kind===`hidden`||l)&&(a={kind:`loading`,deviceName:n.welcome?.deviceName||`device`},L());let u=p.activeId(),d=()=>e===g&&n===i.client&&o===D(),[f,m]=await Promise.all([b.probe(n),t(n)]);if(!d())return;f.kind===`saved`&&u&&s(u,f.local.id);let h=A(f)!==A(a)||m!==c;a=f,c=m,h&&L()}function M(e,t){m||(m={label:e,frac:0},L(),t(e=>{if(!m)return;m.frac=e;let t=n.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{m=null,L()}))}async function P(t){let n=i.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));u(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){u(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=i.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){u(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let t=a;if(n.hidden=t.kind===`hidden`,n.dataset.state=t.kind,n.replaceChildren(),t.kind===`hidden`)return;let r=document.createElement(`div`);r.className=`devmap-eyebrow`,r.append(h(`device`));let i=document.createElement(`span`);i.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,r.append(i),n.append(r);let s=document.createElement(`div`);s.className=`devmap-body`;let l=document.createElement(`div`);l.className=`map-thumb devmap-thumb`;let u=document.createElement(`div`);u.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&u.classList.add(`map-info--with-date`);let p=document.createElement(`div`);p.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,u.append(p,g),s.append(l,u),l.append(h(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:p.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,n.append(s);return;case`none`:p.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,n.append(s);return;case`unsupported`:p.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,n.append(s);return;case`error`:p.textContent=`Couldn't read the device's map`,g.textContent=t.message,_.append(f({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),n.append(s,_);return;case`saved`:p.textContent=d(t.info.mapId,t.local.name),p.textContent!==t.local.name&&(p.title=t.local.name),o(g,w(t.info)),u.append(k(`Saved in library`,`ok`)),t.local.thumbnail&&j(l,t.local.thumbnail),_.append(f({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:p.textContent=C(t.info),o(g,w(t.info)),u.append(k(`Not in library`,`warn`)),t.bundle&&N(l,t.bundle),_.append(f({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),f({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(c!==`none`&&(S.disabled=c!==`ready`,_.append(S)),m){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=m.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(m.frac*100)}%`,r.append(i),e.append(t,r),n.append(s,e);return}n.append(s,_)}let R=i.subscribe(()=>{D()!==v&&O()}),z=l.subscribe(()=>{!m&&(a.kind===`saved`||a.kind===`unsaved`)&&B()});async function B(){let e=a;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==_||e!==a)){if(r)a={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)a={kind:`unsaved`,info:e.info};else return;L()}}return{el:n,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(i.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await m(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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