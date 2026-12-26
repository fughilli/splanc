import{Hl as e,Is as t,Jt as n,Xl as r,Yl as i,Zl as a,gs as o}from"./app-startup-BREZmVVa.js";import{openWhatsNew as s}from"./whatsNew-CAR4YDox.js";import{t as c}from"./kits-BDBOFilk.js";var l=[{login:`fughilli`,name:`Kevin Balke`,url:`https://fughil.li`,role:`Project lead and maintainer`,areas:[`Hardware test rigs`,`Web app`,`Lamp firmware`,`Documentation`,`Developer tools`,`Mesh and wireless`,`AI agent tools`,`Wire protocol`,`Effects editor`,`Mapping`,`Raspberry Pi player`,`Effects engine`,`Splanc bridge`,`Cloud relay`,`iOS app`,`Shows and MIDI`,`Hardware`,`Branding`,`Smart home`]},{login:`tsurantino`,name:`Arturo`,url:`https://github.com/tsurantino`,areas:[`Web app`,`Developer tools`,`Documentation`,`Effects editor`,`AI agent tools`,`Branding`,`Hardware test rigs`,`Shows and MIDI`]},{login:`ShahriarAhnaf`,name:`Ahnaf Shahriar`,url:`https://github.com/ShahriarAhnaf`,areas:[`Hardware test rigs`]}],u=(e,t,n)=>({name:e,license:t,url:`https://github.com/${n}`}),d=[{title:`App`,note:`Bundled into the web and iOS apps.`,deps:[u(`@bufbuild/protobuf`,`Apache-2.0 AND BSD-3-Clause`,`bufbuild/protobuf-es`),u(`@capacitor/core`,`MIT`,`ionic-team/capacitor`),u(`@capacitor/ios`,`MIT`,`ionic-team/capacitor`),u(`@capacitor/app`,`MIT`,`ionic-team/capacitor-plugins`),u(`@capacitor-community/bluetooth-le`,`MIT`,`capacitor-community/bluetooth-le`),u(`@mlc-ai/web-llm`,`Apache-2.0`,`mlc-ai/web-llm`),u(`@wllama/wllama`,`MIT`,`ngxson/wllama`),u(`esptool-js`,`Apache-2.0`,`espressif/esptool-js`),u(`jsqr`,`Apache-2.0`,`cozmo/jsQR`),{name:`QR Code generator`,license:`MIT`,url:`https://www.nayuki.io/page/qr-code-generator-library`},u(`web-serial-polyfill`,`Apache-2.0`,`google/web-serial-polyfill`)]},{title:`Icons and fonts`,note:`Tabler's outline icons, and typefaces served with the app.`,deps:[{name:`Tabler Icons`,license:`MIT`,url:n(`licenses/tabler-icons.txt`)},{name:`Bangers`,license:`OFL-1.1`,url:n(`fonts/bangers-OFL.txt`)},u(`Courier Prime`,`OFL-1.1`,`quoteunquoteapps/CourierPrime`),u(`Fira Code`,`OFL-1.1`,`tonsky/FiraCode`),u(`IBM Plex Mono`,`OFL-1.1`,`IBM/plex`),u(`Inter`,`OFL-1.1`,`rsms/inter`),u(`Nunito`,`OFL-1.1`,`googlefonts/nunito`),u(`Open Sans`,`OFL-1.1`,`googlefonts/opensans`)]},{title:`Voice`,note:`Downloaded only if you choose the natural voice.`,deps:[u(`Kokoro`,`Apache-2.0`,`hexgrad/kokoro`),u(`Transformers.js`,`Apache-2.0`,`huggingface/transformers.js`)]},{title:`Effects and mapping`,note:`Rust crates in the effect compiler, the effects engine and the mapping solver.`,deps:[u(`base64`,`MIT OR Apache-2.0`,`marshallpierce/rust-base64`),u(`heapless`,`MIT OR Apache-2.0`,`rust-embedded/heapless`),u(`js-sys`,`MIT OR Apache-2.0`,`wasm-bindgen/wasm-bindgen`),u(`micropb`,`MIT OR Apache-2.0`,`YuhanLiin/micropb`),u(`serde`,`MIT OR Apache-2.0`,`serde-rs/serde`),u(`serde_json`,`MIT OR Apache-2.0`,`serde-rs/json`),u(`wasm-bindgen`,`MIT OR Apache-2.0`,`wasm-bindgen/wasm-bindgen`)]},{title:`Lamp firmware`,note:`In the software that runs on your lights, along with the Rust crates above.`,deps:[u(`Arduino core for ESP32`,`LGPL-2.1`,`espressif/arduino-esp32`),u(`ESP-IDF`,`Apache-2.0`,`espressif/esp-idf`),u(`esp_littlefs`,`MIT`,`joltwallet/esp_littlefs`),u(`FreeRTOS`,`MIT`,`FreeRTOS/FreeRTOS-Kernel`),u(`littlefs`,`BSD-3-Clause`,`littlefs-project/littlefs`),u(`lwIP`,`BSD-3-Clause`,`lwip-tcpip/lwip`),u(`Mbed TLS`,`Apache-2.0 OR GPL-2.0-or-later`,`Mbed-TLS/mbedtls`),u(`ptc_touch`,`LGPL-2.1`,`MX682X/ptc_touch`)]},{title:`Raspberry Pi player`,note:`Rust crates in the player for Raspberry Pi.`,deps:[u(`futures-util`,`MIT OR Apache-2.0`,`rust-lang/futures-rs`),u(`libc`,`MIT OR Apache-2.0`,`rust-lang/libc`),u(`p256`,`Apache-2.0 OR MIT`,`RustCrypto/elliptic-curves`),u(`rand_core`,`MIT OR Apache-2.0`,`rust-random/rand`),u(`rustls`,`Apache-2.0 OR ISC OR MIT`,`rustls/rustls`),u(`rustls-rustcrypto`,`MIT OR Apache-2.0`,`RustCrypto/rustls-rustcrypto`),u(`spidev`,`MIT OR Apache-2.0`,`rust-embedded/rust-spidev`),u(`time`,`MIT OR Apache-2.0`,`time-rs/time`),u(`tokio`,`MIT`,`tokio-rs/tokio`),u(`tokio-rustls`,`MIT OR Apache-2.0`,`rustls/tokio-rustls`),u(`tokio-tungstenite`,`MIT`,`snapview/tokio-tungstenite`),u(`x509-cert`,`Apache-2.0 OR MIT`,`RustCrypto/formats`)]},{title:`Bridge and AI agent tools`,note:`In the Splanc bridge, its small display, and the hub that connects AI agents.`,deps:[u(`@anthropic-ai/sdk`,`Apache-2.0`,`anthropics/anthropic-sdk-typescript`),u(`@matter/main`,`Apache-2.0`,`matter-js/matter.js`),u(`@modelcontextprotocol/sdk`,`MIT`,`modelcontextprotocol/typescript-sdk`),u(`multicast-dns`,`MIT`,`mafintosh/multicast-dns`),u(`ws`,`MIT`,`websockets/ws`),u(`zod`,`MIT`,`colinhacks/zod`),u(`NixOS packages`,`MIT`,`NixOS/nixpkgs`),u(`nixos-raspberrypi`,`MIT`,`nvmd/nixos-raspberrypi`),u(`bless`,`MIT`,`kevincar/bless`),u(`cbor2`,`MIT`,`agronholm/cbor2`),u(`gpiozero`,`BSD-3-Clause`,`gpiozero/gpiozero`),u(`lgpio`,`Unlicense`,`joan2937/lg`),u(`luma.core`,`MIT`,`rm-hull/luma.core`),u(`luma.oled`,`MIT`,`rm-hull/luma.oled`),u(`Pillow`,`MIT-CMU`,`python-pillow/Pillow`),u(`py-spidev`,`MIT`,`doceme/py-spidev`),u(`segno`,`BSD-3-Clause`,`heuer/segno`),u(`smbus2`,`MIT`,`kplindegaard/smbus2`),u(`Cozette`,`MIT`,`the-moonwitch/Cozette`),{name:`DejaVu Fonts`,license:`Bitstream Vera`,url:`https://dejavu-fonts.github.io/License.html`},u(`Spleen`,`BSD-2-Clause`,`fcambus/spleen`),{name:`Terminus Font`,license:`OFL-1.1`,url:`https://terminus-font.sourceforge.net/`}]}],f=!1;function p(){if(f||typeof document>`u`)return;f=!0;let e=document.createElement(`style`);e.textContent=m,document.head.appendChild(e)}var m=`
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
.about-contributors li {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--sp-2);
  padding: var(--sp-3) 0; border-top: 1px solid var(--border);
}
.about-contributors li:first-child { border-top: 0; padding-top: 0; }
.about-contributors li:last-child { padding-bottom: 0; }
.about-contributors .about-link { font-weight: 600; }
.about-contributor-role { font-size: var(--f-caption); }
.about-contributor-areas { flex-basis: 100%; color: var(--text-dim); font-size: var(--f-caption); line-height: 1.5; }

.about-license .about-copyright {
  color: var(--text-dim);
  font-size: var(--f-caption);
  margin: var(--sp-2) 0 0;
}

.about-dep-group { border-top: 1px solid var(--border); }
.about-dep-group-title {
  padding: var(--sp-3) 0;
  font-size: var(--f-body);
  font-weight: 600;
  cursor: pointer;
}
.about-dep-group-title:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
.about-dep-count { margin-inline-start: var(--sp-2); color: var(--text-dim); font-weight: 400; }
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
.about-dep-license {
  max-width: 55%;
  color: var(--text-dim);
  font-size: var(--f-caption);
  text-align: end;
}
`,h=`https://github.com/fughilli/splanc`,g=`https://fug.studio`,_=`© Fughilli Industries, LLC 2026`,v=`docs/index.html`,y=`user-guide/index.html`;function b(t){return e()?c+t:n(t)}function x(e,t){let n=document.createElement(`a`);return n.className=`about-link`,n.href=t,n.textContent=e,n.target=`_blank`,n.rel=`noopener noreferrer`,n}function S(e,t){if(!e){let e=document.createElement(`span`);return e.className=`about-build-unknown metric`,e.textContent=`unknown`,e}let n=x(r(e,t),a(e));return n.classList.add(`metric`),n.title=e,n}function C(e){let t=document.createElement(`h2`);return t.className=`about-heading`,t.textContent=e,t}function w(e){let t=document.createElement(`p`);return t.className=`about-para`,t.textContent=e,t}function T(e,t=`about`){p();let n=document.createElement(`div`);n.className=`screen screen--about`;let r=document.createElement(`h1`);r.className=`about-wordmark`,r.textContent=`Splanc`;let i=document.createElement(`p`);i.className=`about-tagline`,i.textContent=`Map, control, and animate LED installations.`;let a=t,o=document.createElement(`div`);o.className=`about-body`;let s=document.createElement(`div`);s.className=`about-tabs`;let c=(e,t)=>{let n=document.createElement(`button`);return n.type=`button`,n.className=`about-tab`+(a===e?` on`:``),n.textContent=t,n.setAttribute(`aria-selected`,String(a===e)),n.addEventListener(`click`,()=>{if(a!==e){a=e;for(let e of Array.from(s.children)){let n=e.textContent===t;e.classList.toggle(`on`,n),e.setAttribute(`aria-selected`,String(n))}l()}}),n};s.append(c(`about`,`About`),c(`docs`,`Documentation`));let l=()=>{o.replaceChildren(a===`docs`?E():D())};return n.append(r,i,s,o),l(),{el:n}}function E(){let e=document.createElement(`div`),t=o(k(`Developer documentation`,`Architecture, subsystems, the effects engine, and the design notes (the Sphinx site).`,b(v)),k(`User guide`,`An interactive, step-by-step guide to mapping and lighting a fixture.`,b(y)));return t.classList.add(`about-docs-links`),e.append(w(`Guides and reference published alongside Splanc.`),t),e}function D(){let e=document.createElement(`div`);e.className=`about-overview`;let t=w(`Splanc is a control surface for addressable-LED art. Reconstruct a fixture's real-world layout with your camera, then design, preview, and stream lighting effects to it in real time.`),n=document.createElement(`div`);n.className=`about-links`,n.append(M(`Source code`,x(`github.com/fughilli/splanc`,h)),M(`Studio`,x(`fug.studio`,g)),M(`Version`,j(i.version||`unknown`)),M(`Build`,S(i.gitCommit,i.gitDirty)));let r=document.createElement(`ul`);r.className=`about-contributors`;for(let e of l){let t=document.createElement(`li`);if(t.append(x(e.name,e.url)),e.role){let n=document.createElement(`span`);n.className=`about-contributor-role`,n.textContent=e.role,t.append(n)}let n=document.createElement(`span`);n.className=`about-contributor-areas`,n.textContent=e.areas.join(` · `),t.append(n),r.appendChild(t)}let a=document.createElement(`div`);a.className=`about-license`;let s=document.createElement(`p`);s.className=`about-para`,s.append(`Splanc is free and open-source software, released under the `,(()=>{let e=document.createElement(`strong`);return e.textContent=`GNU Affero General Public License v3.0`,e})(),`.`);let c=document.createElement(`p`);c.className=`about-copyright`,c.textContent=_,a.append(s,c);let u=document.createElement(`div`);u.className=`about-disclosures`,u.append(w(`Splanc is built with, and gratefully acknowledges, the following open-source components, each licensed under its own terms:`));for(let e of d){let t=document.createElement(`details`);t.className=`about-dep-group`;let n=document.createElement(`summary`);n.className=`about-dep-group-title`;let r=document.createElement(`span`);r.className=`about-dep-count metric`,r.textContent=String(e.deps.length),n.append(e.title,r);let i=document.createElement(`p`);i.className=`about-dep-note`,i.textContent=e.note;let a=document.createElement(`ul`);a.className=`about-deps`;for(let t of e.deps){let e=document.createElement(`li`);e.className=`about-dep`;let n=x(t.name,t.url),r=document.createElement(`span`);r.className=`about-dep-license`,r.textContent=t.license,e.append(n,r),a.appendChild(e)}t.append(n,i,a),u.appendChild(t)}return e.append(o(t),O(`Links`,n),O(`Contributors`,r),O(`License`,a),O(`Open-source acknowledgements`,u)),e}function O(e,t){let n=document.createElement(`section`);return n.className=`about-section`,n.append(C(e),o(t)),n}function k(e,t,n,r){let i=document.createElement(n?`a`:`div`);i.className=`about-doc`+(n?``:` is-disabled`);let a=document.createElement(`span`);if(a.className=`about-doc-title`,a.textContent=e,r){let e=document.createElement(`span`);e.className=`about-doc-badge`,e.textContent=r,a.appendChild(e)}let o=document.createElement(`span`);return o.className=`about-doc-desc`,o.textContent=t,i.append(a,o),n&&i instanceof HTMLAnchorElement&&(i.href=n,i.target=`_blank`,i.rel=`noopener noreferrer`),i}function A(e){let t=document.createElement(`span`);return t.className=`about-link-value`,t.textContent=e,t}function j(e){let n=document.createElement(`span`);n.className=`about-version`;let r=document.createElement(`button`);return r.type=`button`,r.className=`about-whatsnew`,r.setAttribute(`aria-haspopup`,`dialog`),r.append(t(`sparkles`),`What's new`),r.addEventListener(`click`,()=>s({kind:`history`},r)),n.append(A(e),r),n}function M(e,t){let n=document.createElement(`div`);n.className=`about-link-row`;let r=document.createElement(`span`);return r.className=`about-link-label`,r.textContent=e,n.append(r,t),n}export{T as AboutScreen};