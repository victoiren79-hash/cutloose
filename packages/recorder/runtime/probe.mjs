/**
 * Package export probe. Runs in a disposable child process and prints one
 * @@PROBE@@ line describing the shape of a package's exports.
 * Usage: node probe.mjs <absolute module main file>
 */
import { pathToFileURL } from "node:url";

const mainFile = process.argv[2];
const out = { hasDefault: false, callable: false, named: [], defaultType: "undefined", error: undefined };

try {
  const ns = await import(pathToFileURL(mainFile).href);
  out.hasDefault = Object.prototype.hasOwnProperty.call(ns, "default");
  const def = ns.default;
  out.defaultType = def === null ? "null" : typeof def;
  out.callable = typeof def === "function";
  const names = new Set();
  for (const key of Object.keys(ns)) {
    if (key === "default") continue;
    if (typeof ns[key] === "function") names.add(key);
  }
  if (typeof def === "function") {
    for (const key of Object.keys(def)) {
      if (key !== "name" && key !== "length" && key !== "prototype" && key !== "arguments" && key !== "caller" && typeof def[key] === "function") {
        names.add(key);
      }
    }
  }
  out.named = [...names].sort();
} catch (e) {
  out.error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

process.stdout.write("@@PROBE@@" + JSON.stringify(out) + "\n");
process.exit(0);
