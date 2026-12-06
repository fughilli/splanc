/**
 * Vite config — two entry pages:
 *   /            the phone capture app (M5–M8)
 *   /wall.html   the virtual LED wall (laptop test fixture)
 *
 * Dev mode (`pnpm --dir web dev`) proxies the control plane + map routes to a
 * locally running M2 server so the whole flow works against `vite dev`:
 *     bazelisk run //pi/server:serve -- --port 8080 ...
 * Production serving is the M2 server with --web-root pointed at dist/
 * (`bazelisk run //web:serve`).
 */

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { build, defineConfig } from "vite";
import {
  COLD_THUMBNAIL_ID, COLD_THUMBNAIL_KEY, STARTER_ANIMATION_SUFFIX, STARTER_PATHS,
} from "./src/ui/screens/starterThumbnails";

const backend = process.env["LEDMAPPER_BACKEND"] ?? "http://localhost:8080";

// TLS for `ibazel run //web:dev` (see dev.sh): when the launcher hands us a
// cert/key pair, terminate HTTPS here so the dev server is a secure context
// (WebXR/getUserMedia/DeviceMotion need one) and WSS works end-to-end. Absent
// the env (plain `pnpm --dir web dev`), we stay on http:5173 as before. The
// cert is the SAME self-signed pair `//web:serve` uses (.ledmapper/ssl), so a
// browser trust exception taken through one dev path is honored by the other.
const tlsCert = process.env["LEDMAPPER_TLS_CERT"];
const tlsKey = process.env["LEDMAPPER_TLS_KEY"];
const https =
  tlsCert && tlsKey
    ? { cert: readFileSync(tlsCert), key: readFileSync(tlsKey) }
    : undefined;
const devPort = process.env["LEDMAPPER_DEV_PORT"]
  ? Number(process.env["LEDMAPPER_DEV_PORT"])
  : undefined;

interface BuildInfo {
  gitCommit: string;
  gitCommitShort: string;
  gitDirty: boolean;
}

/**
 * Git build info baked into the bundle (FUG-126), surfaced on the About page.
 * In a Bazel build, //web:build_info_json stamps it from the workspace status
 * (`--stamp` / //tools/build_info) and is present as build_info.json in the
 * action's cwd. Outside Bazel (`pnpm --dir web dev`) that file is absent, so we
 * fall back to a direct git query, then to an "unknown" dev placeholder.
 */
function resolveBuildInfo(): BuildInfo {
  try {
    return JSON.parse(readFileSync("build_info.json", "utf8")) as BuildInfo;
  } catch {
    // no stamped file — dev server.
  }
  try {
    const commit = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
    const short = execSync("git rev-parse --short=8 HEAD", { encoding: "utf8" }).trim();
    // --untracked-files=no: only tracked-source edits count as dirty, so a
    // build that drops artifacts in the tree doesn't read as dirty (matches
    // tools/build_info/status.sh).
    const dirty =
      execSync("git status --porcelain --untracked-files=no", { encoding: "utf8" }).trim().length >
      0;
    return { gitCommit: commit, gitCommitShort: short, gitDirty: dirty };
  } catch {
    return { gitCommit: "", gitCommitShort: "", gitDirty: false };
  }
}

const buildInfo = resolveBuildInfo();

export default defineConfig({
  plugins: [{
    name: "effects-startup-thumbnail",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (ctx.path !== "/index.html") return;
        const opening = readFileSync(`public/${STARTER_PATHS["builtin-rainbow-sweep"]}-opening.gif`).toString("base64");
        const posters = Object.fromEntries(Object.entries(STARTER_PATHS).map(([id, path]) => [
          id, `data:image/png;base64,${readFileSync(`public/${path}.png`).toString("base64")}`,
        ]));
        const bootstrap = `(() => {
            const show = () => {
              const route = location.hash.split("?")[0];
              if ((route && route !== "#/effects") || innerWidth >= 750) return;
              const paths = ${JSON.stringify(STARTER_PATHS)};
              const posters = ${JSON.stringify(posters)};
              const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
              let appearance, preview;
              try {
                if (!route && localStorage.getItem("ledmapper.onboardingCompleted") !== "1" &&
                    !JSON.parse(localStorage.getItem("ledmapper.devices") || "[]").length) return;
                appearance = JSON.parse(localStorage.getItem("ledmapper.appearance") || "{}");
                preview = JSON.parse(localStorage.getItem("${COLD_THUMBNAIL_KEY}") || "null");
                if (!preview && !localStorage.getItem("ledmapper.seededEffects.v6")) {
                  preview = { id: "builtin-rainbow-sweep", name: "Rainbow sweep", blurb: "Drifting rainbow",
                    left: 16, top: 286, width: innerWidth - 32, height: 88, viewport: innerWidth };
                }
              } catch { return; }
              if (preview && preview.viewport !== innerWidth) {
                preview = { ...preview, left: 16, top: 286, width: innerWidth - 32, height: 88 };
              }
              if (!preview || !paths[preview.id] ||
                  ![preview.left, preview.top, preview.width, preview.height].every(Number.isFinite)) return;
              const suffix = !reduced && appearance.animateEffectThumbnails !== false ? "${STARTER_ANIMATION_SUFFIX}" : ".png";
              const image = document.createElement("img");
              image.className = "fx-thumb-video";
              image.alt = "";
              image.fetchPriority = "high";
              image.src = preview.id === "builtin-rainbow-sweep" && suffix !== ".png"
                ? "data:image/gif;base64,${opening}"
                : "./" + paths[preview.id] + suffix;
              if ((appearance.splash !== false && !reduced) || appearance.mode === "light") return;

              // Until the shell mounts, show the real first preview at the position
              // recorded by the library. This transient row has no interactive controls.
              const card = document.createElement("div");
              card.id = "${COLD_THUMBNAIL_ID}";
              card.className = "map-row library-card";
              card.dataset.libraryKey = preview.id;
              card.setAttribute("aria-hidden", "true");
              Object.assign(card.style, {
                position: "fixed", zIndex: "2", pointerEvents: "none", boxSizing: "border-box",
                display: "flex", alignItems: "center", gap: "12px", padding: "12px",
                color: "var(--text, #e9e9ee)", background: "var(--surface, #18181e)",
                border: "1px solid var(--border, #2d2d38)", borderRadius: "16px",
                font: "16px system-ui",
                left: preview.left + "px", top: preview.top + "px",
                width: preview.width + "px", height: preview.height + "px",
              });
              const thumb = document.createElement("span");
              thumb.className = "map-thumb fxhome-thumb-media";
              Object.assign(thumb.style, {
                position: "relative", display: "block", overflow: "hidden",
                borderRadius: "8px", flexShrink: "0", width: "64px", height: "64px",
              });
              Object.assign(image.style, {
                display: "block", width: "100%", height: "100%", imageRendering: "pixelated",
              });
              const poster = document.createElement("img");
              poster.alt = "";
              poster.className = "fx-thumb-video";
              poster.setAttribute("elementtiming", "startup-effect-thumbnail");
              poster.src = posters[preview.id];
              poster.style.cssText = image.style.cssText;
              thumb.append(poster);
              const info = document.createElement("span");
              info.className = "map-info";
              const name = document.createElement("span");
              name.className = "map-name";
              name.style.display = "block";
              name.style.fontWeight = "600";
              name.textContent = preview.name;
              info.append(name);
              if (preview.blurb) {
                const blurb = document.createElement("span");
                blurb.className = "map-meta";
                blurb.style.display = "block";
                blurb.style.color = "var(--text-dim, #a1a1ab)";
                blurb.textContent = preview.blurb;
                info.append(blurb);
              }
              card.append(thumb, info);
              document.documentElement.dataset.effectsOpening = "";
              document.body.append(card);
              const remove = () => {
                card.remove();
                delete document.documentElement.dataset.effectsOpening;
              };
              const handoff = new MutationObserver(() => {
                if (!card.isConnected) {
                  handoff.disconnect();
                  delete document.documentElement.dataset.effectsOpening;
                }
              });
              handoff.observe(document.body, { childList: true });
              if (suffix !== ".png") {
                image.setAttribute("elementtiming", "startup-effect-animation");
                const animate = () => requestAnimationFrame(() => requestAnimationFrame(() => {
                  if (poster.isConnected) poster.replaceWith(image);
                }));
                if (image.complete && image.naturalWidth) animate();
                else image.addEventListener("load", animate, { once: true });
              }
              addEventListener("hashchange", remove, { once: true });
              setTimeout(remove, 1500);
            };
            if (document.body) show();
            else {
              const body = new MutationObserver(() => {
                if (!document.body) return;
                body.disconnect();
                show();
              });
              body.observe(document.documentElement, { childList: true });
            }
          })();`;
        // The starter can paint with its own styles while the full shell CSS
        // downloads. The app waits for that sheet before mounting screens.
        const critical = '<style>[data-effects-opening] body{background:var(--bg,#101014)}</style>';
        return html
          .replace(/<meta name="viewport"[^>]*>/, (viewport) => `${viewport}
  ${critical}<script>${bootstrap}</script>`)
          .replace(/<link rel="stylesheet"([^>]*)>/g,
            '<link rel="stylesheet"$1 media="print" fetchpriority="high" data-app-style onload="this.media=\'all\'" onerror="this.media=\'all\'">');
      },
    },
  }, {
    name: "offline-effects",
    generateBundle(_options, bundle) {
      const files = new Set<string>();
      const include = (file: string) => {
        if (files.has(file)) return;
        files.add(file);
        const chunk = bundle[file];
        if (chunk?.type !== "chunk") return;
        for (const dependency of chunk.imports) include(dependency);
        for (const stylesheet of chunk.viteMetadata?.importedCss ?? []) files.add(stylesheet);
      };
      for (const entry of Object.values(bundle)) {
        if (entry.type === "chunk" && entry.moduleIds.some((id) =>
          /[\\/](?:screens[\\/]effect(?:Tune|Editor)|code[\\/]kernel)\.ts$/.test(id))) {
          include(entry.fileName);
        }
      }
      for (const path of Object.values(STARTER_PATHS)) {
        files.add(`${path}${STARTER_ANIMATION_SUFFIX}`);
        files.add(`${path}.png`);
      }
      this.emitFile({ type: "asset", fileName: "offline-effects.json", source: JSON.stringify([...files]) });
    },
  }, {
    // esptool-js >= 0.7 loads its flasher stubs with
    // `import("./targets/stub_flasher/<chip>.json", { with: { type: "json" } })`.
    // The build leaves an import that carries an attribute unbundled, so the
    // page asked for assets/targets/stub_flasher/*.json, which isn't there
    // ("Failed to fetch dynamically imported module" after the chip was
    // detected). Without the attribute, Vite's JSON plugin bundles each stub as
    // its own lazily loaded chunk.
    name: "esptool-js-stub-json",
    enforce: "pre",
    transform(code, id) {
      if (!/esptool-js[\\/]lib[\\/]stubFlasher\.js$/.test(id)) return null;
      return code.replace(/,\s*\{\s*with:\s*\{\s*type:\s*"json"\s*\}\s*\}/g, "");
    },
  }, {
    name: "standalone-scene",
    apply: "build",
    async closeBundle() {
      // A separate graph keeps Rollup's shared helpers from pulling the main
      // app bootstrap into the decorative hero. Append just this entry's assets.
      await build({
        configFile: false,
        // The app build already copied public assets; Bazel makes them read-only.
        publicDir: false,
        base: "./",
        build: {
          outDir: "dist", emptyOutDir: false,
          rollupOptions: { input: { scene: "scene.html" } },
        },
      });
    },
  }],
  // Compile-time git build info, read by src/buildInfo.ts (About page + device
  // card commit links). Replaced literally in the bundle by esbuild/rolldown.
  define: {
    __BUILD_INFO__: JSON.stringify(buildInfo),
  },
  // Relative base so ONE built bundle works whether it's served from an origin
  // root (the Pi M2 server, Cloudflare ledmapper.pages.dev) OR from a subpath
  // (GitHub Pages project site https://fughilli.github.io/splanc/ and its
  // per-PR previews under /pr-preview/pr-N/). Vite rewrites its own injected
  // entry/asset URLs relative to each HTML file; the hand-written public-asset
  // and wasm-bundle references are resolved against the document at runtime
  // (see index.html, src/assetBase.ts, public/sw.js, public/manifest.webmanifest).
  base: "./",
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Deliver the shared startup graph in one response. Screen imports
          // stay lazy, while cold phone loads avoid dozens of small requests.
          groups: [{ name: "app-startup", test: /[\\/]src[\\/]ui[\\/]main\.ts$/ }],
        },
      },
    },
    rollupOptions: {
      // Relative to the vite root (this directory). MUST stay relative:
      // absolute paths get realpath'd through the Bazel sandbox symlinks and
      // break the emitted-asset naming (paths escaping the root).
      input: {
        index: "index.html",
        wall: "wall.html",
        effects: "effects.html",
      },
    },
  },
  server: {
    host: true,
    ...(https ? { https } : {}),
    ...(devPort ? { port: devPort, strictPort: true } : {}),
    proxy: {
      "/ws": { target: backend.replace(/^http/, "ws"), ws: true },
      "/maps": backend,
      "/healthz": backend,
      "/solver": backend, // wasm solver bundle (served from server runfiles)
      "/pulse": backend, // wasm effects Sim (effects.html workspace)
      "/fx-compiler": backend, // wasm effects compiler (in-shell effect editor)
      "/fx-vm": backend, // wasm effects preview VM (in-shell effect editor)
    },
  },
});
