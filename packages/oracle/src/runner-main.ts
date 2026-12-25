/**
 * Oracle child-process runner.
 *
 * Reads a JSON config from stdin, loads one module (original package or compiled
 * candidate), executes every case in a fresh module instance and streams NDJSON
 * results prefixed with "@@CL@@" on stdout. Never writes to disk.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { invokeCase } from "./valuespec.js";
import type { CaseSpec } from "@cutloose/core";

interface RunnerConfig {
  modulePath: string;
  packageRoot?: string;
  cases: CaseSpec[];
  guard?: boolean;
  asyncTimeoutMs?: number;
}

const MARKER = "@@CL@@";

function write(obj: unknown): void {
  process.stdout.write(MARKER + JSON.stringify(obj) + "\n");
}

class GuardError extends Error {
  constructor(what: string) {
    super(`CUTLOOSE_GUARD: prohibited operation "${what}"`);
    this.name = "GuardError";
  }
}

async function main(): Promise<void> {
  const raw = readFileSync(0, "utf8");
  const config = JSON.parse(raw) as RunnerConfig;
  const require = createRequire(import.meta.url);
  const violations: string[] = [];

  if (config.guard) {
    const g = globalThis as Record<string, unknown>;
    const deny = (name: string) => {
      return (..._args: unknown[]) => {
        violations.push(name);
        throw new GuardError(name);
      };
    };
    g.fetch = deny("fetch");
    g.setTimeout = deny("setTimeout");
    g.setInterval = deny("setInterval");
    g.setImmediate = deny("setImmediate");
    g.WebSocket = class BlockedWebSocket {
      constructor() {
        violations.push("WebSocket");
        throw new GuardError("WebSocket");
      }
    };
    g.XMLHttpRequest = class BlockedXHR {
      constructor() {
        violations.push("XMLHttpRequest");
        throw new GuardError("XMLHttpRequest");
      }
    };
  }

  // process.env is guarded only around user-code invocation: Node's own ESM
  // loader reads process.env during import(), which would be a false positive.
  const origEnvDescriptor = Object.getOwnPropertyDescriptor(process, "env");
  const armEnvGuard = (): void => {
    if (!config.guard || !origEnvDescriptor) return;
    try {
      Object.defineProperty(process, "env", {
        configurable: true,
        get() {
          violations.push("process.env");
          return {};
        },
      });
    } catch {
      /* ignore */
    }
  };
  const disarmEnvGuard = (): void => {
    if (!config.guard || !origEnvDescriptor) return;
    try {
      Object.defineProperty(process, "env", origEnvDescriptor);
    } catch {
      /* ignore */
    }
  };

  async function loadFresh(version: number): Promise<unknown> {
    if (config.packageRoot) {
      for (const key of Object.keys(require.cache)) {
        if (key.startsWith(config.packageRoot)) delete require.cache[key];
      }
    }
    const base = pathToFileURL(config.modulePath).href;
    const url = `${base}${base.includes("?") ? "&" : "?"}cutloose_v=${version}`;
    return await import(url);
  }

  for (let i = 0; i < config.cases.length; i++) {
    const c = config.cases[i];
    violations.length = 0;
    let mod: unknown;
    try {
      mod = await loadFresh(i);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (violations.length) {
        const line = { i, violation: violations.join(",") };
        if (i === 0) {
          write({ fatal: `prohibited operation during module load: ${violations.join(",")}` });
          return;
        }
        write(line);
        continue;
      }
      if (i === 0) {
        write({ fatal: `module load failed: ${msg.slice(0, 800)}` });
        return;
      }
      write({ i, loadError: msg.slice(0, 400) });
      continue;
    }
    try {
      armEnvGuard();
      const res = await invokeCase(mod, c, { asyncTimeoutMs: config.asyncTimeoutMs });
      disarmEnvGuard();
      if (violations.length) {
        write({ i, violation: violations.join(",") });
      } else if (res.missingExport) {
        write({ i, missingExport: true });
      } else if (res.timedOut) {
        write({ i, timedOut: true });
      } else if (res.materializeError) {
        write({ i, materializeError: res.materializeError });
      } else {
        write({ i, outcome: res.outcome });
      }
    } catch (e) {
      disarmEnvGuard();
      if (violations.length) write({ i, violation: violations.join(",") });
      else write({ i, runnerError: e instanceof Error ? e.message.slice(0, 400) : String(e).slice(0, 400) });
    }
  }
}

main().catch((e) => {
  write({ fatal: `runner crashed: ${e instanceof Error ? e.message : String(e)}` });
  process.exitCode = 1;
});
