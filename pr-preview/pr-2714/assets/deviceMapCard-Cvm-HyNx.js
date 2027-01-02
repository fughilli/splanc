import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bi as t,Bl as n,Dn as r,Dt as i,En as a,Gi as o,Hi as s,Ki as c,Mr as l,Tt as u,Ui as d,Xi as f,Zi as p,mn as m,on as h,ru as g,su as _,ts as v,ya as y}from"./app-startup-kl6g09Ht.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await a.findByMapId(e);if(!t)return;let n=await a.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?c(n.map):{}}},importBundleObject:(e,t)=>a.importBundleObject(e,t)},S=new t(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:u(e.createdAt,!0)}}async function D(e,t){let n=l.client;if(!n?.isConnected){g(`No device connected`,{error:!0});return}try{e(await s(S,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;g(t===`no_map`?`This device has no map to calibrate against yet`:e instanceof p?f:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let t=document.createElement(`section`);t.className=`devmap`,t.setAttribute(`aria-label`,`Map on the connected device`),t.hidden=!0;let r={kind:`hidden`},s=`none`,c=null,u=0,y=0,b=``,w=n({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=l.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++u,t=l.client,n=k(),i=n!==b;if(b=n,!t?.isConnected){r={kind:`hidden`},s=`none`,z();return}i&&(s=o(t)??`none`),(r.kind===`hidden`||i)&&(r={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let a=v.activeId(),c=()=>e===u&&t===l.client&&n===k(),[f,p]=await Promise.all([S.probe(t),d(t)]);if(!c())return;f.kind===`saved`&&a&&h(a,f.local.id);let m=M(f)!==M(r)||p!==s;r=f,s=p,m&&z()}function P(e,n){c||(c={label:e,frac:0},z(),n(e=>{if(!c)return;c.frac=e;let n=t.querySelector(`.devmap-progress-fill`);n&&(n.style.width=`${Math.round(e*100)}%`)}).finally(()=>{c=null,z()}))}async function I(t){let n=l.client;if(n?.isConnected)try{let r=await S.save(n,(e,n)=>t(n>0?e/n:0));g(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){g(e instanceof p?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=l.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){g(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let a=r;if(t.hidden=a.kind===`hidden`,t.dataset.state=a.kind,t.replaceChildren(),a.kind===`hidden`)return;let o=document.createElement(`div`);o.className=`devmap-eyebrow`,o.append(_(`device`));let l=document.createElement(`span`);l.textContent=`On ${`info`in a?a.info.deviceName:a.deviceName}`,o.append(l),t.append(o);let u=document.createElement(`div`);u.className=`devmap-body`;let d=document.createElement(`div`);d.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(a.kind===`saved`||a.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,p.append(h,g),u.append(d,p),d.append(_(`map`));let v=document.createElement(`div`);switch(v.className=`devmap-actions`,a.kind){case`loading`:h.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,t.append(u);return;case`none`:h.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,t.append(u);return;case`unsupported`:h.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,t.append(u);return;case`error`:h.textContent=`Couldn't read the device's map`,g.textContent=a.message,v.append(n({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),t.append(u,v);return;case`saved`:h.textContent=m(a.info.mapId,a.local.name),h.textContent!==a.local.name&&(h.title=a.local.name),i(g,E(a.info)),p.append(j(`Saved in library`,`ok`)),a.local.thumbnail&&N(d,a.local.thumbnail),v.append(n({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${a.local.id}`)}));break;case`unsaved`:if(h.textContent=T(a.info),i(g,E(a.info)),p.append(j(`Not in library`,`warn`)),a.bundle&&F(d,a.bundle),a.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=f,p.append(e)}else v.append(n({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));v.append(n({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(s!==`none`&&!(a.kind===`unsaved`&&a.info.partial)&&(w.disabled=s!==`ready`,v.append(w)),c){let e=document.createElement(`div`);e.className=`devmap-progress`;let n=document.createElement(`span`);n.className=`metric`,n.textContent=c.label;let r=document.createElement(`div`);r.className=`devmap-progress-track`;let i=document.createElement(`div`);i.className=`devmap-progress-fill`,i.style.width=`${Math.round(c.frac*100)}%`,r.append(i),e.append(n,r),t.append(u,e);return}t.append(u,v)}let B=l.subscribe(()=>{k()!==b&&A()}),V=a.subscribe(()=>{!c&&(r.kind===`saved`||r.kind===`unsaved`)&&H()});async function H(){let e=r;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=u,n=++y,i=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==u||n!==y||e!==r)){if(i)r={kind:`saved`,info:e.info,local:i};else if(e.kind===`saved`)r={kind:`unsaved`,info:e.info};else return;z()}}return{el:t,refresh:()=>void A(),dispose:()=>{u++,B(),V()}}}function A(){if(l.client||!y())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await r(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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