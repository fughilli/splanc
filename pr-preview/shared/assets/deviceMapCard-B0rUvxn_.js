import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$t as t,Bi as n,Et as r,Fi as i,Jc as a,Mi as o,Pi as s,Tr as c,bn as l,dl as u,hl as d,ji as f,ki as p,ra as m,sn as h,wt as g,xo as _,yn as v,zi as y}from"./app-startup-BjOeDaTH.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await v.findByMapId(e);if(!t)return;let n=await v.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?i(n.map):{}}},importBundleObject:(e,t)=>v.importBundleObject(e,t)},S=new p(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:g(e.createdAt,!0)}}async function D(e,t){let r=c.client;if(!r?.isConnected){u(`No device connected`,{error:!0});return}try{e(await f(S,r,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;u(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof n?y:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let i=document.createElement(`section`);i.className=`devmap`,i.setAttribute(`aria-label`,`Map on the connected device`),i.hidden=!0;let l={kind:`hidden`},f=`none`,p=null,m=0,g=0,b=``,w=a({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=c.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++m,n=c.client,r=k(),i=r!==b;if(b=r,!n?.isConnected){l={kind:`hidden`},f=`none`,z();return}i&&(f=s(n)??`none`),(l.kind===`hidden`||i)&&(l={kind:`loading`,deviceName:n.welcome?.deviceName||`device`},z());let a=_.activeId(),u=()=>e===m&&n===c.client&&r===k(),[d,p]=await Promise.all([S.probe(n),o(n)]);if(!u())return;d.kind===`saved`&&a&&t(a,d.local.id);let h=M(d)!==M(l)||p!==f;l=d,f=p,h&&z()}function P(e,t){p||(p={label:e,frac:0},z(),t(e=>{if(!p)return;p.frac=e;let t=i.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{p=null,z()}))}async function I(t){let r=c.client;if(r?.isConnected)try{let n=await S.save(r,(e,n)=>t(n>0?e/n:0));u(`Map saved to library`),e.navigate(`/map/${n}`)}catch(e){u(e instanceof n?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=c.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){u(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=l;if(i.hidden=t.kind===`hidden`,i.dataset.state=t.kind,i.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(d(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(o),i.append(n);let s=document.createElement(`div`);s.className=`devmap-body`;let c=document.createElement(`div`);c.className=`map-thumb devmap-thumb`;let u=document.createElement(`div`);u.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&u.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,u.append(m,g),s.append(c,u),c.append(d(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:m.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,i.append(s);return;case`none`:m.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,i.append(s);return;case`unsupported`:m.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,i.append(s);return;case`error`:m.textContent=`Couldn't read the device's map`,g.textContent=t.message,_.append(a({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),i.append(s,_);return;case`saved`:m.textContent=h(t.info.mapId,t.local.name),m.textContent!==t.local.name&&(m.title=t.local.name),r(g,E(t.info)),u.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(c,t.local.thumbnail),_.append(a({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(m.textContent=T(t.info),r(g,E(t.info)),u.append(j(`Not in library`,`warn`)),t.bundle&&F(c,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=y,u.append(e)}else _.append(a({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));_.append(a({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(f!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=f!==`ready`,_.append(w)),p){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=p.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(p.frac*100)}%`,n.append(r),e.append(t,n),i.append(s,e);return}i.append(s,_)}let B=c.subscribe(()=>{k()!==b&&A()}),V=v.subscribe(()=>{!p&&(l.kind===`saved`||l.kind===`unsaved`)&&H()});async function H(){let e=l;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=m,n=++g,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==m||n!==g||e!==l)){if(r)l={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)l={kind:`unsaved`,info:e.info};else return;z()}}return{el:i,refresh:()=>void A(),dispose:()=>{m++,B(),V()}}}function A(){if(c.client||!m())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await l(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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
`;export{T as a,b as i,k as n,S as o,D as r,w as s,A as t};