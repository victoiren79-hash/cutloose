#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const entry = resolve(here, "../src/main.ts");
const result = spawnSync(process.execPath, [resolve(here, "../../../node_modules/tsx/dist/cli.mjs"), entry, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(result.status ?? 1);
