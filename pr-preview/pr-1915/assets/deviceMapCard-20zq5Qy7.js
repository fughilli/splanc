import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Dt as t,Ks as n,Ni as r,Tt as i,bn as a,cn as o,dr as s,en as c,fi as l,gi as u,hi as d,lc as f,pc as p,pi as m,ui as h,xn as g}from"./app-startup-Dtp5wkGh.js";import{i as _}from"./bridgeLive-D9H-6u1U.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await a.findByMapId(e);if(!t)return;let n=await a.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?u(n.map):{}}},importBundleObject:(e,t)=>a.importBundleObject(e,t)},b=new h(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:i(e.createdAt,!0)}}async function T(e,t){let n=s.client;if(!n?.isConnected){f(`No device connected`,{error:!0});return}try{e(await l(b,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;f(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let i=document.createElement(`section`);i.className=`devmap`,i.setAttribute(`aria-label`,`Map on the connected device`),i.hidden=!0;let l={kind:`hidden`},u=`none`,h=null,g=0,_=0,v=``,S=n({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=s.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,t=s.client,n=D(),i=n!==v;if(v=n,!t?.isConnected){l={kind:`hidden`},u=`none`,L();return}i&&(u=d(t)??`none`),(l.kind===`hidden`||i)&&(l={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let a=r.activeId(),o=()=>e===g&&t===s.client&&n===D(),[f,p]=await Promise.all([b.probe(t),m(t)]);if(!o())return;f.kind===`saved`&&a&&c(a,f.local.id);let h=A(f)!==A(l)||p!==u;l=f,u=p,h&&L()}function M(e,t){h||(h={label:e,frac:0},L(),t(e=>{if(!h)return;h.frac=e;let t=i.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{h=null,L()}))}async function P(t){let n=s.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));f(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){f(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=s.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){f(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let r=l;if(i.hidden=r.kind===`hidden`,i.dataset.state=r.kind,i.replaceChildren(),r.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(p(`device`));let s=document.createElement(`span`);s.textContent=`On ${`info`in r?r.info.deviceName:r.deviceName}`,a.append(s),i.append(a);let c=document.createElement(`div`);c.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let f=document.createElement(`div`);f.className=`map-info`,(r.kind===`saved`||r.kind===`unsaved`)&&f.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,f.append(m,g),c.append(d,f),d.append(p(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,r.kind){case`loading`:m.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,i.append(c);return;case`none`:m.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,i.append(c);return;case`unsupported`:m.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,i.append(c);return;case`error`:m.textContent=`Couldn't read the device's map`,g.textContent=r.message,_.append(n({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),i.append(c,_);return;case`saved`:m.textContent=o(r.info.mapId,r.local.name),m.textContent!==r.local.name&&(m.title=r.local.name),t(g,w(r.info)),f.append(k(`Saved in library`,`ok`)),r.local.thumbnail&&j(d,r.local.thumbnail),_.append(n({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${r.local.id}`)}));break;case`unsaved`:m.textContent=C(r.info),t(g,w(r.info)),f.append(k(`Not in library`,`warn`)),r.bundle&&N(d,r.bundle),_.append(n({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),n({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(u!==`none`&&(S.disabled=u!==`ready`,_.append(S)),h){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=h.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(h.frac*100)}%`,n.append(r),e.append(t,n),i.append(c,e);return}i.append(c,_)}let R=s.subscribe(()=>{D()!==v&&O()}),z=a.subscribe(()=>{!h&&(l.kind===`saved`||l.kind===`unsaved`)&&B()});async function B(){let e=l;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==_||e!==l)){if(r)l={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)l={kind:`unsaved`,info:e.info};else return;L()}}return{el:i,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(s.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await g(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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