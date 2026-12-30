import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bi as t,Do as n,Dt as r,Fi as i,Jc as a,Mi as o,Pi as s,Tr as c,Tt as l,bn as u,cn as d,dl as f,en as p,hl as m,ji as h,ki as g,ra as _,xn as v,zi as y}from"./app-startup-DfnlKBHE.js";var b=e({BridgeMapNote:()=>A,DEVICE_MAP_PREVIEW_ROUTE:()=>C,DeviceMapCard:()=>k,calibrateFromDevice:()=>D,deviceMapMeta:()=>E,deviceMapTitle:()=>T,deviceMaps:()=>S,devicePreviewRecord:()=>w}),x={async findByMapId(e){let t=await u.findByMapId(e);if(!t)return;let n=await u.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?i(n.map):{}}},importBundleObject:(e,t)=>u.importBundleObject(e,t)},S=new g(x),C=`/device-map`;function w(){let e=S.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:T(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function T(e){return`${e.deviceName}'s map`}function E(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.partial?`${e.mapped+(e.interpolated??0)} loaded`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:l(e.createdAt,!0)}}async function D(e,n){let r=c.client;if(!r?.isConnected){f(`No device connected`,{error:!0});return}try{e(await h(S,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let n=e.code;f(n===`no_map`?`This device has no map to calibrate against yet`:e instanceof t?y:`Couldn't copy the map: ${O(e)}`,{error:!0})}}function O(e){return e instanceof Error?e.message:String(e)}function k(e){L();let i=document.createElement(`section`);i.className=`devmap`,i.setAttribute(`aria-label`,`Map on the connected device`),i.hidden=!0;let l={kind:`hidden`},h=`none`,g=null,_=0,v=0,b=``,w=a({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>P(`Copying the map…`,t=>D(t=>e.navigate(t),t))});w.classList.add(`k-fade-disabled`);let k=()=>{let e=c.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function A(){let e=++_,t=c.client,r=k(),i=r!==b;if(b=r,!t?.isConnected){l={kind:`hidden`},h=`none`,z();return}i&&(h=s(t)??`none`),(l.kind===`hidden`||i)&&(l={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},z());let a=n.activeId(),u=()=>e===_&&t===c.client&&r===k(),[d,f]=await Promise.all([S.probe(t),o(t)]);if(!u())return;d.kind===`saved`&&a&&p(a,d.local.id);let m=M(d)!==M(l)||f!==h;l=d,h=f,m&&z()}function P(e,t){g||(g={label:e,frac:0},z(),t(e=>{if(!g)return;g.frac=e;let t=i.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{g=null,z()}))}async function I(n){let r=c.client;if(r?.isConnected)try{let t=await S.save(r,(e,t)=>n(t>0?e/t:0));f(`Map saved to library`),e.navigate(`/map/${t}`)}catch(e){f(e instanceof t?e.message:`Couldn't copy the map: ${O(e)}`,{error:!0}),A()}}async function R(t){let n=c.client;if(n?.isConnected)try{await S.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(C)}catch(e){f(`Couldn't read the map: ${O(e)}`,{error:!0})}}function z(){let t=l;if(i.hidden=t.kind===`hidden`,i.dataset.state=t.kind,i.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(m(`device`));let o=document.createElement(`span`);o.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(o),i.append(n);let s=document.createElement(`div`);s.className=`devmap-body`;let c=document.createElement(`div`);c.className=`map-thumb devmap-thumb`;let u=document.createElement(`div`);u.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&u.classList.add(`map-info--with-date`);let f=document.createElement(`div`);f.className=`map-name`;let p=document.createElement(`div`);p.className=`map-meta metric`,u.append(f,p),s.append(c,u),c.append(m(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:f.textContent=`Checking the device's map…`,p.textContent=`Reading its size and id`,i.append(s);return;case`none`:f.textContent=`No map on this device yet`,p.textContent=`Map it with +, or send a map from your library.`,i.append(s);return;case`unsupported`:f.textContent=`Can't read this device's map`,p.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,i.append(s);return;case`error`:f.textContent=`Couldn't read the device's map`,p.textContent=t.message,_.append(a({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void A()})),i.append(s,_);return;case`saved`:f.textContent=d(t.info.mapId,t.local.name),f.textContent!==t.local.name&&(f.title=t.local.name),r(p,E(t.info)),u.append(j(`Saved in library`,`ok`)),t.local.thumbnail&&N(c,t.local.thumbnail),_.append(a({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:if(f.textContent=T(t.info),r(p,E(t.info)),u.append(j(`Not in library`,`warn`)),t.bundle&&F(c,t.bundle),t.info.partial){let e=document.createElement(`p`);e.className=`devmap-note metric`,e.textContent=y,u.append(e)}else _.append(a({label:`Save to library`,icon:`download`,onClick:()=>P(`Copying the map…`,I)}));_.append(a({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>P(`Reading the map…`,R)}));break}if(h!==`none`&&!(t.kind===`unsaved`&&t.info.partial)&&(w.disabled=h!==`ready`,_.append(w)),g){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=g.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(g.frac*100)}%`,n.append(r),e.append(t,n),i.append(s,e);return}i.append(s,_)}let B=c.subscribe(()=>{k()!==b&&A()}),V=u.subscribe(()=>{!g&&(l.kind===`saved`||l.kind===`unsaved`)&&H()});async function H(){let e=l;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=_,n=++v,r=e.info.mapId?await x.findByMapId(e.info.mapId):void 0;if(!(t!==_||n!==v||e!==l)){if(r)l={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)l={kind:`unsaved`,info:e.info};else return;z()}}return{el:i,refresh:()=>void A(),dispose:()=>{_++,B(),V()}}}function A(){if(c.client||!_())return null;L();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function j(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function M(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function N(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var P=new WeakMap;async function F(e,t){let n=P.get(t);n===void 0&&(n=t.map?await v(t.map,128).catch(()=>``):``,P.set(t,n)),n&&e.isConnected&&N(e,n)}var I=!1;function L(){if(I||typeof document>`u`)return;I=!0;let e=document.createElement(`style`);e.textContent=R,document.head.appendChild(e)}var R=`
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