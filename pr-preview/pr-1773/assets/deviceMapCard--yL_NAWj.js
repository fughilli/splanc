import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{Bt as t,Ei as n,Ls as r,Nn as i,Pn as a,Rt as o,ai as s,ci as c,ec as l,ic as u,li as d,lr as f,oi as p,pn as m,ri as h,xn as g}from"./app-startup-BcZ8lBDP.js";import{i as _}from"./bridgeLive-DOzHnVo_.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await i.findByMapId(e);if(!t)return;let n=await i.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?d(n.map):{}}},importBundleObject:(e,t)=>i.importBundleObject(e,t)},b=new h(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:o(e.createdAt,!0)}}async function T(e,t){let n=f.client;if(!n?.isConnected){l(`No device connected`,{error:!0});return}try{e(await s(b,n,(e,n)=>t?.(n>0?e/n:0)))}catch(e){let t=e.code;l(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let a=document.createElement(`section`);a.className=`devmap`,a.setAttribute(`aria-label`,`Map on the connected device`),a.hidden=!0;let o={kind:`hidden`},s=`none`,d=null,h=0,_=0,v=``,S=r({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=f.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++h,t=f.client,r=D(),i=r!==v;if(v=r,!t?.isConnected){o={kind:`hidden`},s=`none`,L();return}i&&(s=c(t)??`none`),(o.kind===`hidden`||i)&&(o={kind:`loading`,deviceName:t.welcome?.deviceName||`device`},L());let a=n.activeId(),l=()=>e===h&&t===f.client&&r===D(),[u,d]=await Promise.all([b.probe(t),p(t)]);if(!l())return;u.kind===`saved`&&a&&m(a,u.local.id);let g=A(u)!==A(o)||d!==s;o=u,s=d,g&&L()}function M(e,t){d||(d={label:e,frac:0},L(),t(e=>{if(!d)return;d.frac=e;let t=a.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{d=null,L()}))}async function P(t){let n=f.client;if(n?.isConnected)try{let r=await b.save(n,(e,n)=>t(n>0?e/n:0));l(`Map saved to library`),e.navigate(`/map/${r}`)}catch(e){l(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(t){let n=f.client;if(n?.isConnected)try{await b.pull(n,(e,n)=>t(n>0?e/n:0)),e.navigate(x)}catch(e){l(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let n=o;if(a.hidden=n.kind===`hidden`,a.dataset.state=n.kind,a.replaceChildren(),n.kind===`hidden`)return;let i=document.createElement(`div`);i.className=`devmap-eyebrow`,i.append(u(`device`));let c=document.createElement(`span`);c.textContent=`On ${`info`in n?n.info.deviceName:n.deviceName}`,i.append(c),a.append(i);let l=document.createElement(`div`);l.className=`devmap-body`;let f=document.createElement(`div`);f.className=`map-thumb devmap-thumb`;let p=document.createElement(`div`);p.className=`map-info`,(n.kind===`saved`||n.kind===`unsaved`)&&p.classList.add(`map-info--with-date`);let m=document.createElement(`div`);m.className=`map-name`;let h=document.createElement(`div`);h.className=`map-meta metric`,p.append(m,h),l.append(f,p),f.append(u(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,n.kind){case`loading`:m.textContent=`Checking the device's map…`,h.textContent=`Reading its size and id`,a.append(l);return;case`none`:m.textContent=`No map on this device yet`,h.textContent=`Map it with +, or send a map from your library.`,a.append(l);return;case`unsupported`:m.textContent=`Can't read this device's map`,h.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,a.append(l);return;case`error`:m.textContent=`Couldn't read the device's map`,h.textContent=n.message,_.append(r({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),a.append(l,_);return;case`saved`:m.textContent=g(n.info.mapId,n.local.name),m.textContent!==n.local.name&&(m.title=n.local.name),t(h,w(n.info)),p.append(k(`Saved in library`,`ok`)),n.local.thumbnail&&j(f,n.local.thumbnail),_.append(r({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${n.local.id}`)}));break;case`unsaved`:m.textContent=C(n.info),t(h,w(n.info)),p.append(k(`Not in library`,`warn`)),n.bundle&&N(f,n.bundle),_.append(r({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),r({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(s!==`none`&&(S.disabled=s!==`ready`,_.append(S)),d){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=d.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(d.frac*100)}%`,n.append(r),e.append(t,n),a.append(l,e);return}a.append(l,_)}let R=f.subscribe(()=>{D()!==v&&O()}),z=i.subscribe(()=>{!d&&(o.kind===`saved`||o.kind===`unsaved`)&&B()});async function B(){let e=o;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=h,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==h||n!==_||e!==o)){if(r)o={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)o={kind:`unsaved`,info:e.info};else return;L()}}return{el:a,refresh:()=>void O(),dispose:()=>{h++,R(),z()}}}function O(){if(f.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await a(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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