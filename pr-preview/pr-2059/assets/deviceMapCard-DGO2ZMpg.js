import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$t as t,Ei as n,Et as r,Ii as i,Li as a,Mi as o,Oi as s,Pc as c,Qa as l,Rc as u,_c as d,bn as f,ji as p,ki as m,sn as h,wr as g,wt as _,yn as v}from"./app-startup-DyndDP1L.js";import{i as y}from"./bridgeLive-lZEao6H8.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await v.findByMapId(e);if(!t)return;let n=await v.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?o(n.map):{}}},importBundleObject:(e,t)=>v.importBundleObject(e,t)},S=new n(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:_(e.createdAt,!0)}}async function D(e,t){let n=g.client;if(!n?.isConnected){c(`No device connected`,{error:!0});return}try{e(await s(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;c(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof a?i:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let n=document.createElement(`section`);n.className=`devmap`,n.setAttribute(`aria-label`,`Map on the connected device`),n.hidden=!0;let o={kind:`hidden`},s=`none`,f=null,_=0,y=0,b=``,w=d({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=g.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++_,n=g.client,r=k(),i=r!==b;if(b=r,!n?.isConnected){o={kind:`hidden`},s=`none`,z();return}i&&(s=p(n)??`none`),(o.kind===`hidden`||i)&&(o={kind:`loading`,deviceName:n.welcome?.deviceName||`device`},z());let a=l.activeId(),c=()=>e===_&&n===g.client&&r===k(),[u,d]=await Promise.all([S.probe(n),m(n)]);if(!c())return;u.kind===`saved`&&a&&t(a,u.local.id);let f=M(u)!==M(o)||d!==s;o=u,s=d,f&&z()}function P(e,t){f||(f={label:e,frac:0},z(),t(e=>{if(!f)return;f.frac=e;let t=n.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{f=null,z()}))}async function I(t){let n=g.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));c(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){c(e instanceof a?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=g.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){c(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=o;if(n.hidden=t.kind===`hidden`,n.dataset.state=t.kind,n.replaceChildren(),t.kind===`hidden`)return;let a=document.createElement(`div`);a.className=`devmap-eyebrow`,a.append(u(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,a.append(c),n.append(a);let l=document.createElement(`div`);l.className=`devmap-body`;let p=document.createElement(`div`);p.className=`map-thumb devmap-thumb`;let m=document.createElement(`div`);m.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&m.classList.add(`map-info--with-date`);let g=document.createElement(`div`);g.className=`map-name`;let _=document.createElement(`div`);_.className=`map-meta metric`,m.append(g,_),l.append(p,m),p.append(u(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,t.kind){case`loading`:g.textContent=`Checking the device's map…`,_.textContent=`Reading its size and id`,n.append(l);return;case`none`:g.textContent=`No map on this device yet`,_.textContent=`Map it with +, or send a map from your library.`,n.append(l);return;case`unsupported`:g.textContent=`Can't read this device's map`,_.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,n.append(l);return;case`error`:g.textContent=`Couldn't read the device's map`,_.textContent=t.message,v.append(d({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),n.append(l,v);return;case`saved`:g.textContent=h(t.info.mapId,t.local.name),g.textContent!==t.local.name&&(g.title=t.local.name),r(_,E(t.info)),m.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(p,t.local.thumbnail),v.append(d({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(g.textContent=T(t.info),r(_,E(t.info)),m.append(j(`Not in library`,`warn`)),t.bundle&&F(p,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=i,m.append(e)}else v.append(d({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(d({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(s!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=s!==`ready`,v.append(w)),f){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=f.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(f.frac*100)}%`,r.append(i),e.append(t,r),n.append(l,e);return}n.append(l,v)}let B=g.subscribe(()=>{k()!==b&&A()}),V=v.subscribe(()=>{!f&&(o.kind===`saved`||o.kind===`unsaved`)&&H()});async function H(){let e=o;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=_,n=++y,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==_||n!==y||e!==o)){if(r)o={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)o={kind:`unsaved`,info:e.info};else return;z()}}return{el:n,refresh:()=>void A(),dispose:()=>{_++,B(),V()}}}function A(){if(g.client||!y())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await f(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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