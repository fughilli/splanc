import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$n as t,At as n,Ci as r,Cn as i,Ot as a,Ps as o,Rs as s,_s as c,ai as l,dn as u,ei as d,ni as f,oi as p,ri as m,rn as h,wn as g}from"./app-startup-DneQSYBk.js";import{i as _}from"./bridgeLive-CBql1N2n.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await i.findByMapId(e);if(!t)return;let n=await i.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?p(n.map):{}}},importBundleObject:(e,t)=>i.importBundleObject(e,t)},b=new d(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:a(e.createdAt,!0)}}async function T(e,n){let r=t.client;if(!r?.isConnected){o(`No device connected`,{error:!0});return}try{e(await f(b,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let t=e.code;o(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let a=document.createElement(`section`);a.className=`devmap`,a.setAttribute(`aria-label`,`Map on the connected device`),a.hidden=!0;let d={kind:`hidden`},f=`none`,p=null,g=0,_=0,v=``,S=c({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=t.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++g,n=t.client,i=D(),a=i!==v;if(v=i,!n?.isConnected){d={kind:`hidden`},f=`none`,L();return}a&&(f=l(n)??`none`),(d.kind===`hidden`||a)&&(d={kind:`loading`,deviceName:n.welcome?.deviceName||`device`},L());let o=r.activeId(),s=()=>e===g&&n===t.client&&i===D(),[c,u]=await Promise.all([b.probe(n),m(n)]);if(!s())return;c.kind===`saved`&&o&&h(o,c.local.id);let p=A(c)!==A(d)||u!==f;d=c,f=u,p&&L()}function M(e,t){p||(p={label:e,frac:0},L(),t(e=>{if(!p)return;p.frac=e;let t=a.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{p=null,L()}))}async function P(n){let r=t.client;if(r?.isConnected)try{let t=await b.save(r,(e,t)=>n(t>0?e/t:0));o(`Map saved to library`),e.navigate(`/map/${t}`)}catch(e){o(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(n){let r=t.client;if(r?.isConnected)try{await b.pull(r,(e,t)=>n(t>0?e/t:0)),e.navigate(x)}catch(e){o(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let t=d;if(a.hidden=t.kind===`hidden`,a.dataset.state=t.kind,a.replaceChildren(),t.kind===`hidden`)return;let r=document.createElement(`div`);r.className=`devmap-eyebrow`,r.append(s(`device`));let i=document.createElement(`span`);i.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,r.append(i),a.append(r);let o=document.createElement(`div`);o.className=`devmap-body`;let l=document.createElement(`div`);l.className=`map-thumb devmap-thumb`;let m=document.createElement(`div`);m.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&m.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,m.append(h,g),o.append(l,m),l.append(s(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:h.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,a.append(o);return;case`none`:h.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,a.append(o);return;case`unsupported`:h.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,a.append(o);return;case`error`:h.textContent=`Couldn't read the device's map`,g.textContent=t.message,_.append(c({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),a.append(o,_);return;case`saved`:h.textContent=u(t.info.mapId,t.local.name),h.textContent!==t.local.name&&(h.title=t.local.name),n(g,w(t.info)),m.append(k(`Saved in library`,`ok`)),t.local.thumbnail&&j(l,t.local.thumbnail),_.append(c({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:h.textContent=C(t.info),n(g,w(t.info)),m.append(k(`Not in library`,`warn`)),t.bundle&&N(l,t.bundle),_.append(c({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),c({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(f!==`none`&&(S.disabled=f!==`ready`,_.append(S)),p){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=p.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(p.frac*100)}%`,n.append(r),e.append(t,n),a.append(o,e);return}a.append(o,_)}let R=t.subscribe(()=>{D()!==v&&O()}),z=i.subscribe(()=>{!p&&(d.kind===`saved`||d.kind===`unsaved`)&&B()});async function B(){let e=d;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=g,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==g||n!==_||e!==d)){if(r)d={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)d={kind:`unsaved`,info:e.info};else return;L()}}return{el:a,refresh:()=>void O(),dispose:()=>{g++,R(),z()}}}function O(){if(t.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await g(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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