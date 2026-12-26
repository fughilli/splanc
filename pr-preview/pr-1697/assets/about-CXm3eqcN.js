import{Hl as e,Is as t,Jt as n,Xl as r,Yl as i,Zl as a,gs as o}from"./app-startup-dlIERUxQ.js";import{openWhatsNew as s}from"./whatsNew-zuJryLIn.js";import{t as c}from"./kits-CznnykOn.js";var l=!1;function u(){if(l||typeof document>`u`)return;l=!0;let e=document.createElement(`style`);e.textContent=d,document.head.appendChild(e)}var d=`
.screen--about { padding-bottom: var(--sp-8); }

.about-wordmark {
  font-size: var(--f-display);
  font-weight: 600;
  margin: 0 0 var(--sp-1);
}
.about-tagline {
  color: var(--text-dim);
  margin: 0 0 var(--sp-4);
}
.about-heading {
  font-size: var(--f-caption);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-dim);
  margin: var(--sp-6) 0 var(--sp-2);
}

/* Tabs (mirrors the Settings screen's tab bar). */
.about-tabs {
  display: flex;
  gap: var(--sp-2);
  border-bottom: 1px solid var(--border);
  margin-bottom: var(--sp-4);
}
.about-tab {
  background: none;
  border: 0;
  border-bottom: 2px solid transparent;
  color: var(--text-dim);
  font: inherit;
  font-weight: 600;
  padding: var(--sp-2) var(--sp-1);
  cursor: pointer;
}
.about-tab.on { color: var(--text); border-bottom-color: var(--accent); }

/* Documentation tab: title + description rows inside a card. */
.about-doc {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--sp-3) 0;
  border-top: 1px solid var(--border);
  text-decoration: none;
  color: inherit;
}
.about-doc:first-child { border-top: 0; }
a.about-doc:hover .about-doc-title { color: var(--accent); }
.about-doc.is-disabled { opacity: 0.6; cursor: default; }
.about-doc-title { font-weight: 600; display: flex; align-items: center; gap: var(--sp-2); }
.about-doc-desc { color: var(--text-dim); font-size: var(--f-caption); line-height: 1.4; }
.about-doc-badge {
  font-size: var(--f-caption);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-dim);
  background: var(--surface-2, rgba(127, 127, 127, 0.15));
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px var(--sp-2);
}
.about-para { margin: 0 0 var(--sp-2); line-height: 1.5; }
.about-para:last-child { margin-bottom: 0; }

.about-link { color: var(--accent); text-decoration: none; overflow-wrap: anywhere; }
.about-link:hover { text-decoration: underline; }

.about-links { display: flex; flex-direction: column; gap: var(--sp-3); }
.about-link-row { display: flex; flex-direction: column; gap: 2px; }
.about-link-label {
  font-size: var(--f-caption);
  color: var(--text-dim);
}
.about-version { display: flex; flex-direction: column; align-items: flex-start; gap: var(--sp-1); }
.about-whatsnew {
  display: inline-flex; align-items: center; gap: var(--sp-1);
  min-height: 32px; padding: 0; border: 0; background: none;
  color: var(--accent); font: inherit; font-size: var(--f-caption); cursor: pointer;
}
.about-whatsnew svg { width: 16px; height: 16px; }
.about-whatsnew:hover { text-decoration: underline; }
.about-whatsnew:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }

.about-contributors { list-style: none; margin: 0; padding: 0; }
.about-contributors li { padding: var(--sp-1) 0; }

.about-license .about-copyright {
  color: var(--text-dim);
  font-size: var(--f-caption);
  margin: var(--sp-2) 0 0;
}

.about-dep-group { margin-top: var(--sp-4); }
.about-dep-group:first-child { margin-top: var(--sp-2); }
.about-dep-group-title {
  font-size: var(--f-body);
  font-weight: 600;
  margin: 0 0 2px;
}
.about-dep-note {
  color: var(--text-dim);
  font-size: var(--f-caption);
  margin: 0 0 var(--sp-2);
}
.about-deps { list-style: none; margin: 0; padding: 0; }
.about-dep {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-1) 0;
  border-top: 1px solid var(--border);
}
.about-dep:first-child { border-top: 0; }
.about-dep-name { overflow-wrap: anywhere; }
.about-dep-license {
  flex: 0 0 auto;
  color: var(--text-dim);
  font-size: var(--f-caption);
  white-space: nowrap;
}
`,f=`https://github.com/fughilli/splanc`,p=`https://fug.studio`,m=`© Fughilli Industries, LLC 2026`,h=`docs/index.html`,g=`user-guide/index.html`;function _(t){return e()?c+t:n(t)}var v=[{name:`Kevin Balke`,url:`https://fughil.li`}],y=[{title:`Libraries`,note:`Runtime dependencies bundled into the app.`,deps:[{name:`@bufbuild/protobuf`,license:`Apache-2.0`,url:`https://github.com/bufbuild/protobuf-es`},{name:`esptool-js`,license:`Apache-2.0`,url:`https://github.com/espressif/esptool-js`},{name:`web-serial-polyfill`,license:`Apache-2.0`,url:`https://github.com/google/web-serial-polyfill`}]},{title:`Icons`,note:`Tabler outline SVGs used across the interface.`,deps:[{name:`Tabler Icons 3.55.0`,license:`MIT`,url:n(`licenses/tabler-icons.txt`)}]},{title:`Fonts`,note:`Self-hosted typefaces, latin-subset.`,deps:[{name:`Inter`,license:`SIL OFL 1.1`,url:`https://github.com/rsms/inter`},{name:`Open Sans`,license:`Apache-2.0`,url:`https://github.com/googlefonts/opensans`},{name:`Nunito`,license:`SIL OFL 1.1`,url:`https://github.com/googlefonts/nunito`},{name:`IBM Plex Mono`,license:`SIL OFL 1.1`,url:`https://github.com/IBM/plex`},{name:`Fira Code`,license:`SIL OFL 1.1`,url:`https://github.com/tonsky/FiraCode`},{name:`Courier Prime`,license:`SIL OFL 1.1`,url:`https://github.com/quoteunquoteapps/CourierPrime`}]}];function b(e,t){let n=document.createElement(`a`);return n.className=`about-link`,n.href=t,n.textContent=e,n.target=`_blank`,n.rel=`noopener noreferrer`,n}function x(e,t){if(!e){let e=document.createElement(`span`);return e.className=`about-build-unknown metric`,e.textContent=`unknown`,e}let n=b(r(e,t),a(e));return n.classList.add(`metric`),n.title=e,n}function S(e){let t=document.createElement(`h2`);return t.className=`about-heading`,t.textContent=e,t}function C(e){let t=document.createElement(`p`);return t.className=`about-para`,t.textContent=e,t}function w(e,t=`about`){u();let n=document.createElement(`div`);n.className=`screen screen--about`;let r=document.createElement(`h1`);r.className=`about-wordmark`,r.textContent=`Splanc`;let i=document.createElement(`p`);i.className=`about-tagline`,i.textContent=`Map, control, and animate LED installations.`;let a=t,o=document.createElement(`div`);o.className=`about-body`;let s=document.createElement(`div`);s.className=`about-tabs`;let c=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.className=`about-tab`+(a===e?` on`:``),n.textContent=t,n.setAttribute(`aria-selected`,String(a===e)),n.addEventListener(`click`,()=>{if(a!==e){a=e;for(let e of Array.from(s.children)){let n=e.textContent===t;e.classList.toggle(`on`,n),e.setAttribute(`aria-selected`,String(n))}l()}}),n};s.append(c(`about`,`About`),c(`docs`,`Documentation`));let l=()=>{o.replaceChildren(a===`docs`?T():E())};return n.append(r,i,s,o),l(),{el:n}}function T(){let e=document.createElement(`div`),t=o(O(`Developer documentation`,`Architecture, subsystems, the effects engine, and the design notes (the Sphinx site).`,_(h)),O(`User guide`,`An interactive, step-by-step guide to mapping and lighting a fixture.`,_(g)));return t.classList.add(`about-docs-links`),e.append(C(`Guides and reference published alongside Splanc.`),t),e}function E(){let e=document.createElement(`div`);e.className=`about-overview`;let t=C(`Splanc is a control surface for addressable-LED art. Reconstruct a fixture's real-world layout with your camera, then design, preview, and stream lighting effects to it in real time.`),n=document.createElement(`div`);n.className=`about-links`,n.append(j(`Source code`,b(`github.com/fughilli/splanc`,f)),j(`Studio`,b(`fug.studio`,p)),j(`Version`,A(i.version||`unknown`)),j(`Build`,x(i.gitCommit,i.gitDirty)));let r=document.createElement(`ul`);r.className=`about-contributors`;for(let e of v){let t=document.createElement(`li`);t.append(e.name,` — `,b(M(e.url),e.url)),r.appendChild(t)}let a=document.createElement(`div`);a.className=`about-license`;let s=document.createElement(`p`);s.className=`about-para`,s.append(`Splanc is free and open-source software, released under the `,(()=>{let e=document.createElement(`strong`);return e.textContent=`GNU Affero General Public License v3.0`,e})(),`.`);let c=document.createElement(`p`);c.className=`about-copyright`,c.textContent=m,a.append(s,c);let l=document.createElement(`div`);l.className=`about-disclosures`,l.append(C(`Splanc is built with, and gratefully acknowledges, the following open-source components, each licensed under its own terms:`));for(let e of y){let t=document.createElement(`div`);t.className=`about-dep-group`;let n=document.createElement(`h3`);n.className=`about-dep-group-title`,n.textContent=e.title;let r=document.createElement(`p`);r.className=`about-dep-note`,r.textContent=e.note;let i=document.createElement(`ul`);i.className=`about-deps`;for(let t of e.deps){let e=document.createElement(`li`);e.className=`about-dep`;let n=t.url?b(t.name,t.url):(()=>{let e=document.createElement(`span`);return e.className=`about-dep-name`,e.textContent=t.name,e})(),r=document.createElement(`span`);r.className=`about-dep-license`,r.textContent=t.license,e.append(n,r),i.appendChild(e)}t.append(n,r,i),l.appendChild(t)}return e.append(o(t),D(`Links`,n),D(`Contributors`,r),D(`License`,a),D(`Open-source acknowledgements`,l)),e}function D(e,t){let n=document.createElement(`section`);return n.className=`about-section`,n.append(S(e),o(t)),n}function O(e,t,n,r){let i=document.createElement(n?`a`:`div`);i.className=`about-doc`+(n?``:` is-disabled`);let a=document.createElement(`span`);if(a.className=`about-doc-title`,a.textContent=e,r){let e=document.createElement(`span`);e.className=`about-doc-badge`,e.textContent=r,a.appendChild(e)}let o=document.createElement(`span`);return o.className=`about-doc-desc`,o.textContent=t,i.append(a,o),n&&i instanceof HTMLAnchorElement&&(i.href=n,i.target=`_blank`,i.rel=`noopener noreferrer`),i}function k(e){let t=document.createElement(`span`);return t.className=`about-link-value`,t.textContent=e,t}function A(e){let n=document.createElement(`span`);n.className=`about-version`;let r=document.createElement(`button`);return r.type=`button`,r.className=`about-whatsnew`,r.setAttribute(`aria-haspopup`,`dialog`),r.append(t(`sparkles`),`What's new`),r.addEventListener(`click`,()=>s({kind:`history`},r)),n.append(k(e),r),n}function j(e,t){let n=document.createElement(`div`);n.className=`about-link-row`;let r=document.createElement(`span`);return r.className=`about-link-label`,r.textContent=e,n.append(r,t),n}function M(e){return e.replace(/^https?:\/\//,``).replace(/\/$/,``)}export{w as AboutScreen};