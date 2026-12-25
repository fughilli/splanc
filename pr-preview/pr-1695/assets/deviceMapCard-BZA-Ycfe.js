import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$r as t,Et as n,Fs as r,Ot as i,Xn as a,Zr as o,bi as s,bn as c,cn as l,ei as u,en as d,js as f,ms as p,ni as m,ri as h,xn as g}from"./app-startup-3B3bvgVp.js";import{i as _}from"./bridgeLive-CwM9-jWQ.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await c.findByMapId(e);if(!t)return;let n=await c.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?h(n.map):{}}},importBundleObject:(e,t)=>c.importBundleObject(e,t)},b=new o(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:n(e.createdAt,!0)}}async function T(e,n){let r=a.client;if(!r?.isConnected){f(`No device connected`,{error:!0});return}try{e(await t(b,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let t=e.code;f(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let n={kind:`hidden`},o=`none`,h=null,g=0,_=0,v=``,S=p({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=a.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,t=a.client,r=D(),i=r!==v;if(v=r,!t?.isConnected){n={kind:`hidden`},o=`none`,L();return}i&&(o=m(t)??`none`),(n.kind===`hidden`||i)&&(n={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let c=s.activeId(),l=()=>e===g&&t===a.client&&r===D(),[f,p]=await Promise.all([b.probe(t),u(t)]);if(!l())return;f.kind===`saved`&&c&&d(c,f.local.id);let h=A(f)!==A(n)||p!==o;n=f,o=p,h&&L()}function M(e,n){h||(h={label:e,frac:0},L(),n(e=>{if(!h)return;h.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{h=null,L()}))}async function P(t){let n=a.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));f(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){f(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=a.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){f(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let a=n;if(t.hidden=a.kind===`hidden`,t.dataset.state=a.kind,t.replaceChildren(),a.kind===`hidden`)return;let s=document.createElement(`div`);s.className=`devmap-eyebrow`,s.append(r(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in a?a.info.deviceName:a.deviceName}`,s.append(c),t.append(s);let u=document.createElement(`div`);u.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(a.kind===`saved`||a.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,f.append(m,g),u.append(d,f),d.append(r(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,a.kind){case`loading`:m.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,t.append(u);return;case`none`:m.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,t.append(u);return;case`unsupported`:m.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(u);return;case`error`:m.textContent=`Couldn't read the device's map`,g.textContent=a.message,_.append(p({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),t.append(u,_);return;case`saved`:m.textContent=l(a.info.mapId,a.local.name),m.textContent!==a.local.name&&(m.title=a.local.name),i(g,w(a.info)),f.append(k(`Saved in library`,`ok`)),a.local.thumbnail&&j(d,a.local.thumbnail),_.append(p({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${a.local.id}`)}));break;case`unsaved`:m.textContent=C(a.info),i(g,w(a.info)),f.append(k(`Not in library`,`warn`)),a.bundle&&N(d,a.bundle),_.append(p({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),p({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(o!==`none`&&(S.disabled=o!==`ready`,_.append(S)),h){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=h.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(h.frac*100)}%`,r.append(i),e.append(n,r),t.append(u,e);return}t.append(u,_)}let R=a.subscribe(()=>{D()!==v&&O()}),z=c.subscribe(()=>{!h&&(n.kind===`saved`||n.kind===`unsaved`)&&B()});async function B(){let e=n;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,r=++_,i=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||r!==_||e!==n)){if(i)n={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)n={kind:`unsaved`,info:e.info};else return;L()}}return{el:t,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(a.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await g(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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