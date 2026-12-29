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

/** Loaded on demand, but stored on the phone ahead of time (offline-effects.json): the
 * effect screens, and what brings a lamp back over a phone hotspot without internet. */
const OFFLINE_SCREENS =
  /[\\/](?:screens[\\/](?:effect(?:Tune|Editor)|flashSheet|recoverLamp|addDevice)|code[\\/]kernel)\.ts$/;

export default defineConfig({
  plugins: [{
    name: "offline-effects",
    apply: "build",
    buildStart() {
      this.emitFile({ type: "chunk", id: "./src/fx/thumbnailWarmupEntry.ts", name: "thumbnailWarmup" });
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (ctx.path !== "/index.html" || !ctx.bundle) return;
        const entry = Object.values(ctx.bundle).find((file) => file.type === "chunk" &&
          file.isEntry && file.name === "thumbnailWarmup");
        if (entry) return [{
          tag: "script",
          attrs: { type: "module", async: true, src: "./" + entry.fileName },
          injectTo: "head-prepend",
        }];
      },
    },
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
        if (entry.type !== "chunk") continue;
        if ((entry.isEntry && (entry.name === "index" || entry.name === "thumbnailWarmup")) ||
          entry.moduleIds.some((id) => OFFLINE_SCREENS.test(id))) {
          include(entry.fileName);
        }
      }
      for (const file of Object.keys(bundle)) {
        if (/^assets\/thumbnailWorker-[\w-]+\.js$/.test(file)) files.add(file);
      }
      this.emitFile({ type: "asset", fileName: "offline-effects.json", source: JSON.stringify([...files]) });
    },
  }, {
    // The stamped build info as a file beside the bundle, so a deploy can check
    // what it is about to serve (splanc.io refuses non-release builds; CI refuses
    // an unstamped 0.0.0-dev). Same object as __BUILD_INFO__ below.
    name: "build-info-file",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "build-info.json", source: JSON.stringify(buildInfo) + "\n" });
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
          groups: [
            { name: "thumbnail-runtime", test: /[\\/]src[\\/]fx[\\/]thumbnailStartup\.ts$/ },
            { name: "app-startup", test: /[\\/]src[\\/]ui[\\/]main\.ts$/ },
          ],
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
