// Test helper: loads real API route files under plain `node --test`. Adds
// the ".js" the bundler would add, and replaces the modules named in
// `fakes` (path ending → source). Used by lib/valuationBeta.test.js only.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

export function fakeModules(fakes) {
  registerHooks({
    resolve(spec, ctx, next) {
      const hit = Object.keys(fakes).find((k) => spec === k || spec.replace(/\.js$/, "").endsWith(k));
      if (hit) return { url: `fake:${hit}`, shortCircuit: true };
      if (spec === "next/server") return next("next/server.js", ctx);
      if (spec.startsWith(".") && !/\.(m?js|json)$/.test(spec)) {
        const isFile = existsSync(new URL(`${spec}.js`, ctx.parentURL));
        return next(isFile ? `${spec}.js` : `${spec}/index.js`, ctx);
      }
      return next(spec, ctx);
    },
    load(url, ctx, next) {
      if (url.startsWith("fake:")) return { format: "module", source: fakes[url.slice(5)], shortCircuit: true };
      return next(url, ctx);
    },
  });
}
