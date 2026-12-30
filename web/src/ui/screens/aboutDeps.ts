/**
 * The open-source software Splanc ships, as the About page lists it. Checked by
 * //tools/about:deps_test: every direct dependency of the app, the agent hub and the Rust
 * code has to be here, with the license its package declares.
 */

import { assetUrl } from "../../assetBase";

export interface Dependency {
  name: string;
  license: string;
  url: string;
}

export interface DependencyGroup {
  title: string;
  note: string;
  deps: Dependency[];
}

const gh = (name: string, license: string, repo: string): Dependency => ({ name, license, url: `https://github.com/${repo}` });

export const DEP_GROUPS: readonly DependencyGroup[] = [
  {
    title: "App",
    note: "Bundled into the web and iOS apps.",
    deps: [
      gh("@bufbuild/protobuf", "Apache-2.0 AND BSD-3-Clause", "bufbuild/protobuf-es"),
      gh("@capacitor/core", "MIT", "ionic-team/capacitor"),
      gh("@capacitor/ios", "MIT", "ionic-team/capacitor"),
      gh("@capacitor/app", "MIT", "ionic-team/capacitor-plugins"),
      gh("@capacitor-community/bluetooth-le", "MIT", "capacitor-community/bluetooth-le"),
      gh("@mlc-ai/web-llm", "Apache-2.0", "mlc-ai/web-llm"),
      gh("@wllama/wllama", "MIT", "ngxson/wllama"),
      gh("esptool-js", "Apache-2.0", "espressif/esptool-js"),
      gh("jsqr", "Apache-2.0", "cozmo/jsQR"),
      { name: "QR Code generator", license: "MIT", url: "https://www.nayuki.io/page/qr-code-generator-library" },
      gh("web-serial-polyfill", "Apache-2.0", "google/web-serial-polyfill"),
    ],
  },
  {
    title: "Icons and fonts",
    note: "Tabler's outline icons, and typefaces served with the app.",
    deps: [
      { name: "Tabler Icons", license: "MIT", url: assetUrl("licenses/tabler-icons.txt") },
      { name: "Bangers", license: "OFL-1.1", url: assetUrl("fonts/bangers-OFL.txt") },
      gh("Courier Prime", "OFL-1.1", "quoteunquoteapps/CourierPrime"),
      gh("Fira Code", "OFL-1.1", "tonsky/FiraCode"),
      gh("IBM Plex Mono", "OFL-1.1", "IBM/plex"),
      gh("Inter", "OFL-1.1", "rsms/inter"),
      gh("Nunito", "OFL-1.1", "googlefonts/nunito"),
      gh("Open Sans", "OFL-1.1", "googlefonts/opensans"),
    ],
  },
  {
    title: "Voice",
    note: "Downloaded only if you choose the natural voice.",
    deps: [
      gh("Kokoro", "Apache-2.0", "hexgrad/kokoro"),
      gh("Transformers.js", "Apache-2.0", "huggingface/transformers.js"),
    ],
  },
  {
    title: "Effects and mapping",
    note: "Rust crates in the effect compiler, the effects engine and the mapping solver.",
    deps: [
      gh("base64", "MIT OR Apache-2.0", "marshallpierce/rust-base64"),
      gh("heapless", "MIT OR Apache-2.0", "rust-embedded/heapless"),
      gh("js-sys", "MIT OR Apache-2.0", "wasm-bindgen/wasm-bindgen"),
      gh("micropb", "MIT OR Apache-2.0", "YuhanLiin/micropb"),
      gh("serde", "MIT OR Apache-2.0", "serde-rs/serde"),
      gh("serde_json", "MIT OR Apache-2.0", "serde-rs/json"),
      gh("wasm-bindgen", "MIT OR Apache-2.0", "wasm-bindgen/wasm-bindgen"),
    ],
  },
  {
    title: "Lamp firmware",
    note: "In the software that runs on your lights, along with the Rust crates above.",
    deps: [
      gh("Arduino core for ESP32", "LGPL-2.1", "espressif/arduino-esp32"),
      gh("ESP-IDF", "Apache-2.0", "espressif/esp-idf"),
      gh("esp_littlefs", "MIT", "joltwallet/esp_littlefs"),
      gh("FreeRTOS", "MIT", "FreeRTOS/FreeRTOS-Kernel"),
      gh("littlefs", "BSD-3-Clause", "littlefs-project/littlefs"),
      gh("lwIP", "BSD-3-Clause", "lwip-tcpip/lwip"),
      gh("Mbed TLS", "Apache-2.0 OR GPL-2.0-or-later", "Mbed-TLS/mbedtls"),
      gh("ptc_touch", "LGPL-2.1", "MX682X/ptc_touch"),
    ],
  },
  {
    title: "Raspberry Pi player",
    note: "Rust crates in the player for Raspberry Pi.",
    deps: [
      gh("futures-util", "MIT OR Apache-2.0", "rust-lang/futures-rs"),
      gh("libc", "MIT OR Apache-2.0", "rust-lang/libc"),
      gh("p256", "Apache-2.0 OR MIT", "RustCrypto/elliptic-curves"),
      gh("rand_core", "MIT OR Apache-2.0", "rust-random/rand"),
      gh("rustls", "Apache-2.0 OR ISC OR MIT", "rustls/rustls"),
      gh("rustls-rustcrypto", "MIT OR Apache-2.0", "RustCrypto/rustls-rustcrypto"),
      gh("spidev", "MIT OR Apache-2.0", "rust-embedded/rust-spidev"),
      gh("time", "MIT OR Apache-2.0", "time-rs/time"),
      gh("tokio", "MIT", "tokio-rs/tokio"),
      gh("tokio-rustls", "MIT OR Apache-2.0", "rustls/tokio-rustls"),
      gh("tokio-tungstenite", "MIT", "snapview/tokio-tungstenite"),
      gh("x509-cert", "Apache-2.0 OR MIT", "RustCrypto/formats"),
    ],
  },
  {
    title: "Bridge and AI agent tools",
    note: "In the Splanc bridge, its small display, and the hub that connects AI agents.",
    deps: [
      gh("@anthropic-ai/sdk", "Apache-2.0", "anthropics/anthropic-sdk-typescript"),
      gh("@matter/main", "Apache-2.0", "matter-js/matter.js"),
      gh("@modelcontextprotocol/sdk", "MIT", "modelcontextprotocol/typescript-sdk"),
      gh("multicast-dns", "MIT", "mafintosh/multicast-dns"),
      gh("ws", "MIT", "websockets/ws"),
      gh("zod", "MIT", "colinhacks/zod"),
      gh("NixOS packages", "MIT", "NixOS/nixpkgs"),
      gh("nixos-raspberrypi", "MIT", "nvmd/nixos-raspberrypi"),
      gh("bless", "MIT", "kevincar/bless"),
      gh("cbor2", "MIT", "agronholm/cbor2"),
      gh("gpiozero", "BSD-3-Clause", "gpiozero/gpiozero"),
      gh("lgpio", "Unlicense", "joan2937/lg"),
      gh("luma.core", "MIT", "rm-hull/luma.core"),
      gh("luma.oled", "MIT", "rm-hull/luma.oled"),
      gh("Pillow", "MIT-CMU", "python-pillow/Pillow"),
      gh("py-spidev", "MIT", "doceme/py-spidev"),
      gh("segno", "BSD-3-Clause", "heuer/segno"),
      gh("smbus2", "MIT", "kplindegaard/smbus2"),
      gh("Cozette", "MIT", "the-moonwitch/Cozette"),
      { name: "DejaVu Fonts", license: "Bitstream Vera", url: "https://dejavu-fonts.github.io/License.html" },
      gh("Spleen", "BSD-2-Clause", "fcambus/spleen"),
      { name: "Terminus Font", license: "OFL-1.1", url: "https://terminus-font.sourceforge.net/" },
    ],
  },
];
