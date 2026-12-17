// Scripted compiler replies for the two existing layout-guard diagnostic examples.
function installEditorDiagnostics({ warning }) {
  const failure = { line: 5, col: 25, msg: "unknown identifier 'bogus'" };
  const lint = { line: 4, col: 31, msg: "warning: changing a rate multiplied by time may cause a jump" };
  globalThis.Worker = new Proxy(globalThis.Worker, {
    construct(target, args) {
      if (!String(args[0]).includes("compile-worker")) return Reflect.construct(target, args);
      return {
        postMessage({ id, kind, src = "" }) {
          if (kind === "warm") return;
          const changed = src.includes(warning ? "time * speed" : "bogus");
          const result = {
            ok: !changed || warning,
            bytecode: new Uint8Array(),
            uniforms: [],
            diagnostics: changed && !warning ? [failure] : [],
            warnings: changed && warning ? [lint] : [],
          };
          queueMicrotask(() => this.onmessage?.({ data: { id, kind: "compile", result } }));
        },
        terminate() {},
        addEventListener() {},
        removeEventListener() {},
      };
    },
  });
}
