import{n as e}from"./rolldown-runtime-QTnfLwEv.js";import{$n as t,Ci as n,Ht as r,Ps as i,Rs as a,Xt as o,_s as s,ai as c,cn as l,ei as u,ht as d,ln as f,ni as p,oi as m,pt as h,ri as g}from"./app-startup-B1RXq2pc.js";import{i as _}from"./bridgeLive-D7rlzAZK.js";var v=e({BridgeMapNote:()=>O,DEVICE_MAP_PREVIEW_ROUTE:()=>x,DeviceMapCard:()=>D,calibrateFromDevice:()=>T,deviceMapMeta:()=>w,deviceMapTitle:()=>C,deviceMaps:()=>b,devicePreviewRecord:()=>S}),y={async findByMapId(e){let t=await l.findByMapId(e);if(!t)return;let n=await l.get(t.id);return{id:t.id,name:t.name,thumbnail:t.thumbnail,...n?m(n.map):{}}},importBundleObject:(e,t)=>l.importBundleObject(e,t)},b=new u(y),x=`/device-map`;function S(){let e=b.lastPulled();if(!e||!e.bundle.map)return null;let{info:t,bundle:n}=e,r=new Date().toISOString(),i={id:``,name:C(t),description:``,tags:[],createdAt:t.createdAt||r,updatedAt:t.createdAt||r,source:`pull`,ledCount:n.map.ledCount,units:n.map.units,frame:n.map.frame,rmsReprojPx:n.map.stats?.rmsReprojPxGlobal??0,hasTopology:(n.topology?.segments.length??0)>0,thumbnail:``,map:n.map};return n.topology&&(i.topology=n.topology),i}function C(e){return`${e.deviceName}'s map`}function w(e){let t=e.mapped===void 0?`${Math.max(1,Math.round(e.totalLen/1024))} KB`:e.interpolated?`${e.interpolated} interpolated`:`all mapped`;return{ledCount:e.ledCount,detail:t,date:h(e.createdAt,!0)}}async function T(e,n){let r=t.client;if(!r?.isConnected){i(`No device connected`,{error:!0});return}try{e(await p(b,r,(e,t)=>n?.(t>0?e/t:0)))}catch(e){let t=e.code;i(t===`no_map`?`This device has no map to calibrate against yet`:`Couldn't copy the map: ${E(e)}`,{error:!0})}}function E(e){return e instanceof Error?e.message:String(e)}function D(e){F();let u=document.createElement(`section`);u.className=`devmap`,u.setAttribute(`aria-label`,`Map on the connected device`),u.hidden=!0;let f={kind:`hidden`},p=`none`,m=null,h=0,_=0,v=``,S=s({label:`Calibrate IMU`,icon:`camera`,variant:`quiet`,disabled:!0,onClick:()=>M(`Copying the map…`,t=>T(t=>e.navigate(t),t))});S.classList.add(`k-fade-disabled`);let D=()=>{let e=t.client;return e?.isConnected?`${e.url}|${e.welcome?.sessionId??``}`:``};async function O(){let e=++h,i=t.client,a=D(),o=a!==v;if(v=a,!i?.isConnected){f={kind:`hidden`},p=`none`,L();return}o&&(p=c(i)??`none`),(f.kind===`hidden`||o)&&(f={kind:`loading`,deviceName:i.welcome?.deviceName||`device`},L());let s=n.activeId(),l=()=>e===h&&i===t.client&&a===D(),[u,d]=await Promise.all([b.probe(i),g(i)]);if(!l())return;u.kind===`saved`&&s&&r(s,u.local.id);let m=A(u)!==A(f)||d!==p;f=u,p=d,m&&L()}function M(e,t){m||(m={label:e,frac:0},L(),t(e=>{if(!m)return;m.frac=e;let t=u.querySelector(`.devmap-progress-fill`);t&&(t.style.width=`${Math.round(e*100)}%`)}).finally(()=>{m=null,L()}))}async function P(n){let r=t.client;if(r?.isConnected)try{let t=await b.save(r,(e,t)=>n(t>0?e/t:0));i(`Map saved to library`),e.navigate(`/map/${t}`)}catch(e){i(`Couldn't copy the map: ${E(e)}`,{error:!0}),O()}}async function I(n){let r=t.client;if(r?.isConnected)try{await b.pull(r,(e,t)=>n(t>0?e/t:0)),e.navigate(x)}catch(e){i(`Couldn't read the map: ${E(e)}`,{error:!0})}}function L(){let t=f;if(u.hidden=t.kind===`hidden`,u.dataset.state=t.kind,u.replaceChildren(),t.kind===`hidden`)return;let n=document.createElement(`div`);n.className=`devmap-eyebrow`,n.append(a(`device`));let r=document.createElement(`span`);r.textContent=`On ${`info`in t?t.info.deviceName:t.deviceName}`,n.append(r),u.append(n);let i=document.createElement(`div`);i.className=`devmap-body`;let c=document.createElement(`div`);c.className=`map-thumb devmap-thumb`;let l=document.createElement(`div`);l.className=`map-info`,(t.kind===`saved`||t.kind===`unsaved`)&&l.classList.add(`map-info--with-date`);let h=document.createElement(`div`);h.className=`map-name`;let g=document.createElement(`div`);g.className=`map-meta metric`,l.append(h,g),i.append(c,l),c.append(a(`map`));let _=document.createElement(`div`);switch(_.className=`devmap-actions`,t.kind){case`loading`:h.textContent=`Checking the device's map…`,g.textContent=`Reading its size and id`,u.append(i);return;case`none`:h.textContent=`No map on this device yet`,g.textContent=`Map it with +, or send a map from your library.`,u.append(i);return;case`unsupported`:h.textContent=`Can't read this device's map`,g.textContent=`Its firmware doesn't share the stored map. Update the firmware to copy it here.`,u.append(i);return;case`error`:h.textContent=`Couldn't read the device's map`,g.textContent=t.message,_.append(s({label:`Retry`,icon:`reset`,variant:`quiet`,onClick:()=>void O()})),u.append(i,_);return;case`saved`:h.textContent=o(t.info.mapId,t.local.name),h.textContent!==t.local.name&&(h.title=t.local.name),d(g,w(t.info)),l.append(k(`Saved in library`,`ok`)),t.local.thumbnail&&j(c,t.local.thumbnail),_.append(s({label:`Open`,icon:`map`,onClick:()=>e.navigate(`/map/${t.local.id}`)}));break;case`unsaved`:h.textContent=C(t.info),d(g,w(t.info)),l.append(k(`Not in library`,`warn`)),t.bundle&&N(c,t.bundle),_.append(s({label:`Save to library`,icon:`download`,onClick:()=>M(`Copying the map…`,P)}),s({label:`Preview`,icon:`eye`,variant:`quiet`,onClick:()=>M(`Reading the map…`,I)}));break}if(p!==`none`&&(S.disabled=p!==`ready`,_.append(S)),m){let e=document.createElement(`div`);e.className=`devmap-progress`;let t=document.createElement(`span`);t.className=`metric`,t.textContent=m.label;let n=document.createElement(`div`);n.className=`devmap-progress-track`;let r=document.createElement(`div`);r.className=`devmap-progress-fill`,r.style.width=`${Math.round(m.frac*100)}%`,n.append(r),e.append(t,n),u.append(i,e);return}u.append(i,_)}let R=t.subscribe(()=>{D()!==v&&O()}),z=l.subscribe(()=>{!m&&(f.kind===`saved`||f.kind===`unsaved`)&&B()});async function B(){let e=f;if(e.kind!==`saved`&&e.kind!==`unsaved`)return;let t=h,n=++_,r=e.info.mapId?await y.findByMapId(e.info.mapId):void 0;if(!(t!==h||n!==_||e!==f)){if(r)f={kind:`saved`,info:e.info,local:r};else if(e.kind===`saved`)f={kind:`unsaved`,info:e.info};else return;L()}}return{el:u,refresh:()=>void O(),dispose:()=>{h++,R(),z()}}}function O(){if(t.client||!_())return null;F();let e=document.createElement(`p`);return e.className=`devmap-note metric`,e.textContent=`Paired with a bridge: a fixture's stored map can't be copied through the bridge yet. Connect to the fixture directly (Device tab) to copy its map.`,e}function k(e,t){let n=document.createElement(`span`);return n.className=`devmap-badge devmap-badge--${t}`,n.textContent=e,n}function A(e){return JSON.stringify(e,(e,t)=>e===`bundle`?+!!t:t)}function j(e,t){let n=document.createElement(`img`);n.src=t,n.alt=``,e.replaceChildren(n)}var M=new WeakMap;async function N(e,t){let n=M.get(t);n===void 0&&(n=t.map?await f(t.map,128).catch(()=>``):``,M.set(t,n)),n&&e.isConnected&&j(e,n)}var P=!1;function F(){if(P||typeof document>`u`)return;P=!0;let e=document.createElement(`style`);e.textContent=I,document.head.appendChild(e)}var I=`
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