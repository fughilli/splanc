import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$a as t,$t as n,Di as r,Et as i,Mi as a,Ni as o,Oi as s,Pc as c,Rc as l,Si as u,Ti as d,Ui as f,_c as p,bn as m,sn as h,wi as g,wr as _,wt as v,yn as y}from"./app-startup-DQNG2RU4.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await y.findByMapId(e);if(!t)return;let n=await y.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?s(n.map):{}}},importBundleObject:(e,t)=>y.importBundleObject(e,t)},S=new u(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:v(e.createdAt,!0)}}async function D(e,t){let n=_.client;if(!n?.isConnected){c(`No device connected`,{error:!0});return}try{e(await g(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;c(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof o?a:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let s=document.createElement(`section`);s.className=`devmap`,s.setAttribute(`aria-label`,`Map on the connected device`),s.hidden=!0;let u={kind:`hidden`},f=`none`,m=null,g=0,v=0,b=``,w=p({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=_.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++g,i=_.client,a=k(),o=a!==b;if(b=a,!i?.isConnected){u={kind:`hidden`},f=`none`,z();return}o&&(f=r(i)??`none`),(u.kind===`hidden`||o)&&(u={kind:`loading`,deviceName:i.welcome?.deviceName||`device`},z());let s=t.activeId(),c=()=>e===g&&i===_.client&&a===k(),[l,p]=await Promise.all([S.probe(i),d(i)]);if(!c())return;l.kind===`saved`&&s&&n(s,l.local.id);let m=M(l)!==M(u)||p!==f;u=l,f=p,m&&z()}function P(e,t){m||(m={label:e,frac:0},z(),t(e=>{if(!m)return;m.frac=e;let t=s.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{m=null,z()}))}async function I(t){let n=_.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));c(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){c(e instanceof o?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=_.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){c(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=u;if(s.hidden=t.kind===`hidden`,s.dataset.state=t.kind,s.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(l(`device`));let r=document.createElement(`span`);r.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(r),s.append(n);let o=document.createElement(`div`);o.className=`devmap-body`;let c=document.createElement(`div`);c.className=`map-thumb devmap-thumb`;let d=document.createElement(`div`);d.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&d.classList.add(`map-info--with-date`);let g=document.createElement(`div`);g.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,d.append(g,_),o.append(c,d),c.append(l(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,t.kind){case`loading`:g.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,s.append(o);return;case`none`:g.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,s.append(o);return;case`unsupported`:g.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,s.append(o);return;case`error`:g.textContent=`Couldn't read the device's map`,_.textContent=t.message,v.append(p({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),s.append(o,v);return;case`saved`:g.textContent=h(t.info.mapId,t.local.name),g.textContent!==t.local.name&&(g.title=t.local.name),i(_,E(t.info)),d.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(c,t.local.thumbnail),v.append(p({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(g.textContent=T(t.info),i(_,E(t.info)),d.append(j(`Not in library`,`warn`)),t.bundle&&F(c,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=a,d.append(e)}else v.append(p({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(p({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(f!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=f!==`ready`,v.append(w)),m){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=m.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(m.frac*100)}%`,n.append(r),e.append(t,n),s.append(o,e);return}s.append(o,v)}let B=_.subscribe(()=>{k()!==b&&A()}),V=y.subscribe(()=>{!m&&(u.kind===`saved`||u.kind===`unsaved`)&&H()});async function H(){let e=u;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++v,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==v||e!==u)){if(r)u={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)u={kind:`unsaved`,info:e.info};else return;z()}}return{el:s,refresh:()=>void A(),dispose:()=>{g++,B(),V()}}}function A(){if(_.client||!f())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await m(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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