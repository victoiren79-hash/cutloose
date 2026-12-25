import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CutlooseError, type PolicyConfig, type TestRunnerKind } from "@cutloose/core";
import { readManifest } from "@cutloose/analyzer";
import { tokenizeCommand } from "@cutloose/sandbox";

const NODE_TEST_REPORTER = fileURLToPath(new URL("../runtime/node-test-reporter.mjs", import.meta.url));

export interface RunnerInfo {
  runner: TestRunnerKind;
  /** Effective test command (policy override or package.json script). */
  testCommand?: string;
  typecheckCommand?: string;
  buildCommand?: string;
  source: "policy" | "package.json" | "none";
}

const VITEST_CONFIGS = ["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs", "vite.config.ts", "vite.config.js", "vite.config.mjs"];
const JEST_CONFIGS = ["jest.config.js", "jest.config.cjs", "jest.config.mjs", "jest.config.ts", "jest.config.json"];

export function findVitestConfig(workspaceDir: string): string | null {
  for (const f of VITEST_CONFIGS) {
    const p = join(workspaceDir, f);
    if (existsSync(p)) return p;
  }
  return null;
}

export function findJestConfig(workspaceDir: string): string | null {
  for (const f of JEST_CONFIGS) {
    const p = join(workspaceDir, f);
    if (existsSync(p)) return p;
  }
  return null;
}

export function detectRunner(workspaceDir: string, config: PolicyConfig): RunnerInfo {
  const manifest = readManifest(workspaceDir) ?? {};
  const scripts = manifest.scripts ?? {};
  const deps = { ...(manifest.dependencies ?? {}), ...(manifest.devDependencies ?? {}) };
  const policyTest = config.commands.test;
  const scriptTest = scripts.test && !/no test specified/i.test(scripts.test) ? scripts.test : undefined;
  const testCommand = policyTest ?? scriptTest;
  const source: RunnerInfo["source"] = policyTest ? "policy" : scriptTest ? "package.json" : "none";

  const tc = testCommand?.toLowerCase() ?? "";
  let runner: TestRunnerKind = "unknown";
  if (tc.includes("vitest")) runner = "vitest";
  else if (tc.includes("jest")) runner = "jest";
  else if (/(^|\s)(--test|--test-)|node\s+.*--test|tsx\s+.*--test|node:test/.test(tc)) runner = "node-test";
  else if (tc.length === 0 || source === "none") {
    if (deps.vitest || findVitestConfig(workspaceDir)) runner = "vitest";
    else if (deps.jest || findJestConfig(workspaceDir)) runner = "jest";
    else if (existsSync(join(workspaceDir, "test")) || existsSync(join(workspaceDir, "tests"))) runner = "node-test";
  }

  const typecheckCommand =
    config.commands.typecheck ??
    (scripts.typecheck ? String(scripts.typecheck) : deps.typescript && existsSync(join(workspaceDir, "tsconfig.json")) ? "tsc --noEmit" : undefined);
  const buildCommand = config.commands.build ?? (scripts.build ? String(scripts.build) : undefined);

  return { runner, testCommand, typecheckCommand, buildCommand, source };
}

export function findVitestBin(workspaceDir: string): string | null {
  const p = join(workspaceDir, "node_modules", "vitest", "vitest.mjs");
  return existsSync(p) ? p : null;
}

export function findJestBin(workspaceDir: string): string | null {
  const p = join(workspaceDir, "node_modules", "jest", "bin", "jest.js");
  return existsSync(p) ? p : null;
}

export interface BuildInvocationOptions {
  /** JSON report output path for structured per-test results (vitest/jest). */
  reportFile?: string;
  /** Generated Vitest/Jest config path for Watch. */
  watchConfigPath?: string;
  /** Generated Node loader hook registration file for Watch. */
  nodeHookPath?: string;
}

export interface TestInvocation {
  runner: TestRunnerKind;
  argv: string[];
  env: Record<string, string>;
  displayCommand: string;
}

/** Build the exact argv used to run tests (no shell involved). */
export function buildTestInvocation(workspaceDir: string, config: PolicyConfig, opts: BuildInvocationOptions = {}): TestInvocation {
  const info = detectRunner(workspaceDir, config);

  if (info.runner === "vitest") {
    const bin = findVitestBin(workspaceDir);
    if (!bin) throw new CutlooseError("REPO_INVALID", "Vitest is configured but node_modules/vitest/vitest.mjs was not found. Install dependencies first.");
    const argv = [bin, "run"];
    if (opts.watchConfigPath) argv.push("--config", opts.watchConfigPath);
    if (opts.reportFile) argv.push("--reporter=json", `--outputFile=${opts.reportFile}`);
    // The generated watch config lives in a subdirectory; pin the root to the workspace.
    if (opts.watchConfigPath) argv.push("--root", workspaceDir);
    return { runner: "vitest", argv, env: {}, displayCommand: `vitest run${opts.watchConfigPath ? " (cutloose watch config)" : ""}` };
  }

  if (info.runner === "jest") {
    const bin = findJestBin(workspaceDir);
    if (!bin) throw new CutlooseError("REPO_INVALID", "Jest is configured but node_modules/jest/bin/jest.js was not found. Install dependencies first.");
    const argv = [bin, "--ci", "--colors=false"];
    if (opts.watchConfigPath) argv.push("--config", opts.watchConfigPath);
    if (opts.reportFile) argv.push("--json", `--outputFile=${opts.reportFile}`);
    return { runner: "jest", argv, env: {}, displayCommand: `jest${opts.watchConfigPath ? " (cutloose watch config)" : ""}` };
  }

  if (info.runner === "node-test") {
    const tokens = info.testCommand ? tokenizeCommand(info.testCommand) : ["node", "--test"];
    const extra: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t === "--import" || t === "-r" || t === "--require" || t === "--loader" || t === "--experimental-loader") {
        if (tokens[i + 1]) {
          extra.push(t, tokens[i + 1]);
          i++;
        }
      } else if (t.startsWith("--import=") || t.startsWith("--loader=")) {
        extra.push(t);
      } else if (t.startsWith("-") && t !== "--test" && t !== "--test-only" && t !== "--watch" && t !== "--experimental-test-coverage") {
        // Preserve benign node flags like --experimental-strip-types.
        if (t.startsWith("--experimental") || t.startsWith("--no-") || t === "--enable-source-maps") extra.push(t);
      }
    }
    if (tokens[0] === "tsx") extra.push("--import", "tsx");
    const argv: string[] = [];
    if (opts.nodeHookPath) argv.push("--import", opts.nodeHookPath);
    argv.push(...extra, "--test", `--test-reporter=${NODE_TEST_REPORTER}`);
    return { runner: "node-test", argv, env: {}, displayCommand: `node --test${opts.nodeHookPath ? " (cutloose loader hook)" : ""}` };
  }

  throw new CutlooseError(
    "REPO_INVALID",
    "No supported test runner was detected (expected vitest, jest or node:test). Configure commands.test in .cutloose.yml.",
  );
}
