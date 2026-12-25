/**
 * Offline judge path (CUTLOOSE.md §14.5).
 *
 * Runs with no API keys, no network calls of its own and no hosted service:
 *   1. Unit tests (vitest)
 *   2. Proof bundle verification (signature, ledger chain, hashes, schema)
 *   3. Offline replay of the captured trial (differential + mutation + repo tests + gate recompute)
 *   4. Planted-bug calibration (plant a mutant, confirm detection + shrinking)
 *   5. Tamper & refusal fixture checks (expected outcomes)
 *   6. Claims check (every published number matches a committed artifact)
 *
 * Writes judge-report.json and prints a single pass/fail summary. Skipped checks
 * are reported as SKIPPED and never counted as passed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProofBundle } from "@cutloose/core";
import {
  loadBundleFromDir,
  replayTrialBundle,
  runPlantedBugCalibration,
  verifyBundleIntegrity,
  verifyProofStandalone,
  type ReplayCheck,
  type TrialBundle,
} from "@cutloose/replay";
import { runClaimsCheck } from "./claims-check.js";

type Status = "PASS" | "FAIL" | "SKIP";

export interface JudgeCheckEntry {
  id: string;
  name: string;
  status: Status;
  message: string;
  durationMs: number;
  details?: unknown;
}

export interface JudgeReport {
  schemaVersion: "1.0";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  node: string;
  platform: string;
  checks: JudgeCheckEntry[];
  summary: {
    passed: number;
    failed: number;
    skipped: number;
    verdict: "PASS" | "FAIL";
    note: string;
  };
}

export interface JudgeCheckOptions {
  root?: string;
  allowNoSandbox?: boolean;
  skipTests?: boolean;
  skipMutation?: boolean;
  noInstall?: boolean;
  reportPath?: string;
  onLine?: (line: string) => void;
}

function cloneBundle(b: TrialBundle): TrialBundle {
  const artifacts: Record<string, Buffer> = {};
  for (const [k, v] of Object.entries(b.artifacts)) artifacts[k] = Buffer.from(v);
  return {
    trial: JSON.parse(JSON.stringify(b.trial)),
    artifacts,
    evidenceRaw: b.evidenceRaw,
    eventsRaw: b.eventsRaw,
    proof: b.proof ? (JSON.parse(JSON.stringify(b.proof)) as ProofBundle) : null,
    source: { ...b.source },
  };
}

function failedCheckIds(checks: ReplayCheck[]): string[] {
  return checks.filter((c) => !c.ok && !c.skipped).map((c) => c.id);
}

function tail(s: string, n = 1200): string {
  const t = s.trim();
  return t.length > n ? t.slice(-n) : t;
}

export async function runJudgeCheck(opts: JudgeCheckOptions = {}): Promise<JudgeReport> {
  const root = resolve(opts.root ?? process.cwd());
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  const checks: JudgeCheckEntry[] = [];
  const line = (s: string): void => {
    opts.onLine?.(s);
  };
  const run = async (id: string, name: string, fn: () => Promise<{ status: Status; message: string; details?: unknown }> | { status: Status; message: string; details?: unknown }): Promise<void> => {
    const t = Date.now();
    let res: { status: Status; message: string; details?: unknown };
    try {
      res = await fn();
    } catch (e) {
      res = { status: "FAIL", message: `threw: ${e instanceof Error ? e.message : String(e)}` };
    }
    const entry: JudgeCheckEntry = { id, name, status: res.status, message: res.message, durationMs: Date.now() - t, ...(res.details !== undefined ? { details: res.details } : {}) };
    checks.push(entry);
    const badge = entry.status === "PASS" ? "PASS" : entry.status === "SKIP" ? "SKIP" : "FAIL";
    line(`[${badge}] ${id} ${name} — ${entry.message} (${(entry.durationMs / 1000).toFixed(1)}s)`);
  };

  const fixtureDirs = (): { name: string; dir: string }[] => {
    const base = join(root, "evals", "fixtures");
    if (!existsSync(base)) return [];
    return readdirSync(base)
      .sort()
      .map((name) => ({ name, dir: join(base, name) }))
      .filter((f) => existsSync(join(f.dir, "trial.json")));
  };
  const fixtures = fixtureDirs();
  const msFixture = fixtures.find((f) => f.name.startsWith("trial-ms"));
  const refusalFixture = fixtures.find((f) => f.name.startsWith("refusal"));

  // ---- 1. Unit tests ----------------------------------------------------------------------
  await run("1", "Unit tests (vitest)", () => {
    if (opts.skipTests) return { status: "SKIP", message: "skipped by --skip-tests" };
    const vitest = join(root, "node_modules", "vitest", "vitest.mjs");
    if (!existsSync(vitest)) return { status: "SKIP", message: "vitest is not installed (run npm ci first)" };
    const r = spawnSync(process.execPath, [vitest, "run", "--reporter=dot"], {
      cwd: root,
      encoding: "utf8",
      timeout: 300_000,
      env: { ...process.env, CI: "1", NO_COLOR: "1" },
      windowsHide: true,
    });
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
    const summary = tail(out.split(/\r?\n/).filter((l) => /Test Files|Tests\s+\d/.test(l)).join(" · "), 300);
    return r.status === 0
      ? { status: "PASS", message: `all unit tests passed${summary ? ` (${summary})` : ""}` }
      : { status: "FAIL", message: `vitest exit ${r.status}: ${tail(out, 700)}` };
  });

  // ---- 2. Proof bundle verification ---------------------------------------------------------
  await run("2", "Proof bundle verification (fixtures)", () => {
    if (fixtures.length === 0) return { status: "FAIL", message: "no fixtures found under evals/fixtures" };
    const details: { fixture: string; ok: boolean; checks: number; failed: string[]; proofId?: string; outcome?: string; contentHash?: string }[] = [];
    for (const f of fixtures) {
      const bundle = loadBundleFromDir(f.dir);
      const integrity = verifyBundleIntegrity(bundle);
      const standalone = bundle.proof ? verifyProofStandalone(bundle.proof) : { ok: false, checks: [], contentHash: "" };
      const ok = integrity.ok && standalone.ok;
      details.push({
        fixture: f.name,
        ok,
        checks: integrity.checks.length + standalone.checks.length,
        failed: [...failedCheckIds(integrity.checks), ...failedCheckIds(standalone.checks)],
        proofId: bundle.proof?.proofId,
        outcome: bundle.proof?.outcome,
        contentHash: standalone.contentHash,
      });
    }
    const bad = details.filter((d) => !d.ok);
    return bad.length === 0
      ? { status: "PASS", message: `${details.length}/${details.length} fixtures verified: signatures, ledger chains, artifact/contract/corpus/candidate hashes, gate binding`, details }
      : { status: "FAIL", message: `${bad.length} fixture(s) failed verification: ${bad.map((b) => `${b.fixture} [${b.failed.join(",")}]`).join("; ")}`, details };
  });

  // ---- 3. Offline replay ---------------------------------------------------------------------
  let replayDetails: unknown = undefined;
  await run("3", "Offline replay (differential + mutation + repo tests + gate recompute)", async () => {
    if (!msFixture) return { status: "FAIL", message: "trial-ms fixture not found" };
    const bundle = loadBundleFromDir(msFixture.dir);
    const demoRepo = join(root, "examples", "demo-repo");
    const details: Record<string, unknown> = {};

    // Refusal fixture: hashes-only replay must pass and prove the refusal path.
    if (refusalFixture) {
      const rb = loadBundleFromDir(refusalFixture.dir);
      const rr = await replayTrialBundle(rb, { repoPath: null, runMutation: false });
      details.refusal = { ok: rr.ok, mode: rr.mode, checks: rr.checks.length, outcome: rr.outcome, message: rr.checks.find((c) => c.id === "R0")?.message };
      if (!rr.ok || rr.mode !== "hashes-only") {
        return { status: "FAIL", message: `refusal fixture replay failed: ${rr.checks.filter((c) => !c.ok).map((c) => c.id).join(",")}`, details };
      }
    }

    // Demo repository dependencies (vitest/typescript) are needed to re-run repo tests.
    const demoDeps = existsSync(join(demoRepo, "node_modules", "vitest"));
    if (!demoDeps && !opts.noInstall) {
      line("  … installing demo repository dependencies (npm install --prefix examples/demo-repo)");
      const inst = spawnSync("npm", ["install", "--prefix", demoRepo, "--no-audit", "--no-fund", "--prefer-offline"], {
        cwd: root,
        encoding: "utf8",
        timeout: 300_000,
        shell: process.platform === "win32",
        windowsHide: true,
      });
      details.demoInstall = { exit: inst.status, tail: tail(`${inst.stdout ?? ""}\n${inst.stderr ?? ""}`, 300) };
    }
    const depsReady = existsSync(join(demoRepo, "node_modules", "vitest"));
    if (!depsReady) {
      return {
        status: "SKIP",
        message: "repository-level replay skipped: examples/demo-repo dependencies are not installed (run `npm run prepare:demo`); bundle-level replay still passed",
        details,
      };
    }

    const progress: string[] = [];
    const report = await replayTrialBundle(bundle, {
      repoPath: demoRepo,
      requireFull: true,
      runMutation: !opts.skipMutation,
      workRoot: join(root, ".cutloose", "tmp", "judge-replay"),
      onProgress: (l) => {
        progress.push(l);
        line(`  … ${l}`);
      },
    });
    details.replay = {
      ok: report.ok,
      mode: report.mode,
      durationMs: report.durationMs,
      checks: report.checks.map((c) => ({ id: c.id, ok: c.ok, skipped: Boolean(c.skipped), message: c.message })),
      recomputed: report.recomputed,
    };
    const failed = report.checks.filter((c) => !c.ok && !c.skipped);
    if (!report.ok || report.mode !== "full-replay") {
      return { status: "FAIL", message: `replay failed (${failed.length} check(s)): ${failed.map((c) => `${c.id}: ${c.message}`).slice(0, 4).join(" | ")}`, details };
    }
    const r = report.recomputed;
    return {
      status: "PASS",
      message: `full replay passed in ${(report.durationMs / 1000).toFixed(1)}s: ${r?.totalCases} differential cases re-executed (${r?.mismatches} mismatches), mutation ${r?.mutationKilled}/${r?.mutationTotal}${r?.mutationRecomputed ? " (recomputed)" : " (recorded)"}, tests ${r?.baselineTests?.passed}→${r?.afterTests?.passed}, gate ${r?.gateVerdict} reproduced`,
      details,
    };
  });
  void replayDetails;

  // ---- 4. Planted bug calibration --------------------------------------------------------------
  await run("4", "Planted-bug calibration (mutate candidate → detect → shrink)", async () => {
    if (!msFixture) return { status: "FAIL", message: "trial-ms fixture not found" };
    const bundle = loadBundleFromDir(msFixture.dir);
    const planted = await runPlantedBugCalibration(bundle, { workRoot: join(root, ".cutloose", "tmp", "judge-planted"), onProgress: (l) => line(`  … ${l}`) });
    if (!planted.ok || !planted.detected) return { status: "FAIL", message: planted.message, details: planted };
    return {
      status: "PASS",
      message: planted.message,
      details: { mutant: planted.mutant, attempted: planted.attempted, mismatches: planted.mismatches, matched: planted.matched, firstCounterexample: planted.firstCounterexample, shrunk: planted.shrunk ?? null },
    };
  });

  // ---- 5. Tamper & refusal fixtures -----------------------------------------------------------
  await run("5", "Tamper suite & refusal fixture (expected outcomes)", async () => {
    if (!msFixture) return { status: "FAIL", message: "trial-ms fixture not found" };
    const base = loadBundleFromDir(msFixture.dir);
    const scenarios: { id: string; description: string; ok: boolean; expected: string; observed: string }[] = [];

    // (a) tamper proof metric → signature & proof binding must fail
    {
      const b = cloneBundle(base);
      b.proof!.gate.metrics.mutationScore = 0.99;
      b.artifacts["proof.json"] = Buffer.from(JSON.stringify(b.proof, null, 2) + "\n", "utf8");
      const r = verifyBundleIntegrity(b);
      const failing = failedCheckIds(r.checks);
      const ok = !r.ok && ["P2", "P5", "P8"].every((id) => failing.includes(id));
      scenarios.push({ id: "T1", description: "edit proof metric (mutationScore)", ok, expected: "rejected: P2 signature + P5 artifact hash + P8 gate binding", observed: failing.join(",") || "accepted" });
    }
    // (b) tamper gate-report artifact → artifact hash + proof binding fail
    {
      const b = cloneBundle(base);
      const gate = JSON.parse(b.artifacts["gate-report.json"].toString("utf8"));
      gate.metrics.mutationScore = 0.99;
      b.artifacts["gate-report.json"] = Buffer.from(JSON.stringify(gate, null, 2) + "\n", "utf8");
      const r = verifyBundleIntegrity(b);
      const failing = failedCheckIds(r.checks);
      const ok = !r.ok && ["P5", "P8"].every((id) => failing.includes(id));
      scenarios.push({ id: "T2", description: "edit gate-report.json artifact", ok, expected: "rejected: P5 artifact hash + P8 gate binding", observed: failing.join(",") || "accepted" });
    }
    // (c) tamper evidence payload → chain breaks
    {
      const b = cloneBundle(base);
      const lines = b.evidenceRaw.split("\n").filter(Boolean);
      const rec = JSON.parse(lines[2]);
      rec.payload = { ...rec.payload, tampered: true };
      lines[2] = JSON.stringify(rec);
      b.evidenceRaw = lines.join("\n") + "\n";
      const r = verifyBundleIntegrity(b);
      const failing = failedCheckIds(r.checks);
      const ok = !r.ok && ["P3", "P4"].every((id) => failing.includes(id));
      scenarios.push({ id: "T3", description: "rewrite a ledger record payload", ok, expected: "rejected: P3 hash chain + P4 ledger binding", observed: failing.join(",") || "accepted" });
    }
    // (d) delete a ledger record → chain length/ids break
    {
      const b = cloneBundle(base);
      const lines = b.evidenceRaw.split("\n").filter(Boolean);
      lines.splice(1, 1);
      b.evidenceRaw = lines.join("\n") + "\n";
      const r = verifyBundleIntegrity(b);
      const failing = failedCheckIds(r.checks);
      scenarios.push({ id: "T4", description: "delete a ledger record", ok: !r.ok && failing.includes("P3"), expected: "rejected: P3 hash chain", observed: failing.join(",") || "accepted" });
    }
    // (e) tamper candidate file → artifact hash + proof hash binding fail
    {
      const b = cloneBundle(base);
      const cand = JSON.parse(b.artifacts["candidate.json"].toString("utf8"));
      cand.files[0].content = cand.files[0].content.replace("365.25", "365");
      b.artifacts["candidate.json"] = Buffer.from(JSON.stringify(cand, null, 2) + "\n", "utf8");
      const r = verifyBundleIntegrity(b);
      const failing = failedCheckIds(r.checks);
      const ok = !r.ok && ["P5", "P7"].every((id) => failing.includes(id));
      scenarios.push({ id: "T5", description: "edit candidate source in artifact", ok, expected: "rejected: P5 artifact hash + P7 candidate hash", observed: failing.join(",") || "accepted" });
    }
    // (f) tamper contract → contract hash recomputation fails
    {
      const b = cloneBundle(base);
      const c = JSON.parse(b.artifacts["contract.json"].toString("utf8"));
      c.knownConstraints.push("tampered");
      b.artifacts["contract.json"] = Buffer.from(JSON.stringify(c, null, 2) + "\n", "utf8");
      const r = verifyBundleIntegrity(b);
      const failing = failedCheckIds(r.checks);
      const ok = !r.ok && ["P5", "P6"].every((id) => failing.includes(id));
      scenarios.push({ id: "T6", description: "edit contract.json", ok, expected: "rejected: P6 contract hash lock", observed: failing.join(",") || "accepted" });
    }
    // (g) missing artifact → hash check fails
    {
      const b = cloneBundle(base);
      delete b.artifacts["mutation-report.json"];
      const r = verifyBundleIntegrity(b);
      const failing = failedCheckIds(r.checks);
      scenarios.push({ id: "T7", description: "delete mutation-report.json artifact", ok: !r.ok && failing.includes("P5"), expected: "rejected: P5 missing artifact", observed: failing.join(",") || "accepted" });
    }
    // (h) refusal fixture: passes integrity, REFUSED outcome, no candidate artifacts, hashes-only replay
    {
      if (!refusalFixture) {
        scenarios.push({ id: "T8", description: "refusal fixture", ok: false, expected: "refusal fixture present and verified", observed: "fixture missing" });
      } else {
        const rb = loadBundleFromDir(refusalFixture.dir);
        const integrity = verifyBundleIntegrity(rb);
        const rr = await replayTrialBundle(rb, { repoPath: null, runMutation: false });
        const ok = integrity.ok && rb.trial.state === "REFUSED" && rb.proof?.outcome === "REFUSED" && rb.proof?.gate.verdict === "FAIL" && rb.proof?.gate.failureCode === "R_SIDE_EFFECT" && !rb.artifacts["candidate.json"] && rr.ok && rr.mode === "hashes-only";
        scenarios.push({
          id: "T8",
          description: "refusal fixture (vitest)",
          ok,
          expected: "REFUSED with R_SIDE_EFFECT, no candidate/PR artifacts, integrity OK, hashes-only replay",
          observed: `state=${rb.trial.state} code=${rb.trial.outcomeCode} proof=${rb.proof?.outcome}/${rb.proof?.gate.failureCode} candidateArtifact=${Boolean(rb.artifacts["candidate.json"])} replay=${rr.mode}/${rr.ok}`,
        });
      }
    }
    // (i) refusal evidence has no PR or approval artifacts
    {
      const ok = !existsSync(join(refusalFixture?.dir ?? join(root, "evals", "fixtures", "refusal-vitest"), "artifacts", "pr.json")) && !existsSync(join(refusalFixture?.dir ?? join(root, "evals", "fixtures", "refusal-vitest"), "artifacts", "changes.json"));
      scenarios.push({ id: "T9", description: "refusal fixture cannot ship (no PR/changes artifacts)", ok, expected: "no pr.json / changes.json in refusal bundle", observed: ok ? "absent" : "present" });
    }

    const failed = scenarios.filter((s) => !s.ok);
    return failed.length === 0
      ? { status: "PASS", message: `${scenarios.length}/${scenarios.length} tamper & refusal scenarios behaved as expected (every tamper attempt rejected; refusal cannot ship)`, details: scenarios }
      : { status: "FAIL", message: `${failed.length}/${scenarios.length} scenario(s) failed: ${failed.map((f) => `${f.id} ${f.description} (${f.observed})`).join("; ")}`, details: scenarios };
  });

  // ---- 6. Claims check -------------------------------------------------------------------------
  await run("6", "Claims check (README/Devpost numbers vs committed artifacts)", () => {
    const res = runClaimsCheck({ root });
    if (!res.ok) {
      return { status: "FAIL", message: `${res.failed}/${res.checked} claims failed: ${res.failures.slice(0, 4).join(" | ")}`, details: { failures: res.failures, results: res.results } };
    }
    return { status: "PASS", message: `${res.passed}/${res.checked} claims verified against artifacts and shipped docs (${res.docFilesRead.length} doc file(s))`, details: { docFilesRead: res.docFilesRead, results: res.results.map((r) => ({ id: r.id, ok: r.ok, actual: r.actual, message: r.message })) } };
  });

  const passed = checks.filter((c) => c.status === "PASS").length;
  const failed = checks.filter((c) => c.status === "FAIL").length;
  const skipped = checks.filter((c) => c.status === "SKIP").length;
  const verdict: "PASS" | "FAIL" = failed === 0 ? "PASS" : "FAIL";
  const finishedAt = new Date().toISOString();
  const note =
    failed > 0
      ? `${failed} check(s) failed.`
      : skipped > 0
        ? `All executed checks passed; ${skipped} check(s) were SKIPPED (not counted as passed).`
        : "All judge-path checks passed with no skips.";
  const report: JudgeReport = {
    schemaVersion: "1.0",
    startedAt,
    finishedAt,
    durationMs: Date.now() - t0,
    node: process.version,
    platform: process.platform,
    checks,
    summary: { passed, failed, skipped, verdict, note },
  };
  const outPath = resolve(opts.reportPath ?? join(root, "judge-report.json"));
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  report.summary.note += ` Report: ${outPath}`;
  return report;
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const allowNoSandbox = args.includes("--allow-no-sandbox");
  const skipTests = args.includes("--skip-tests");
  const skipMutation = args.includes("--skip-mutation");
  const noInstall = args.includes("--no-install");
  const reportIdx = args.indexOf("--report");
  const reportPath = reportIdx >= 0 ? args[reportIdx + 1] : undefined;

  const lines: string[] = [];
  runJudgeCheck({
    allowNoSandbox,
    skipTests,
    skipMutation,
    noInstall,
    ...(reportPath ? { reportPath } : {}),
    onLine: (l) => {
      lines.push(l);
      if (json) process.stderr.write(l + "\n");
      else process.stdout.write(l + "\n");
    },
  })
    .then((report) => {
      if (json) {
        process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      } else {
        const s = report.summary;
        process.stdout.write("\n");
        process.stdout.write(`JUDGE CHECK: ${s.verdict} · ${s.passed} passed · ${s.failed} failed · ${s.skipped} skipped · ${(report.durationMs / 1000).toFixed(1)}s\n`);
        process.stdout.write(`${s.note}\n`);
      }
      process.exit(report.summary.failed > 0 ? 1 : 0);
    })
    .catch((e) => {
      process.stderr.write(`judge-check crashed: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
      process.exit(1);
    });
}
