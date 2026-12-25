import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { renderCanon, type Candidate, type CaseSpec, type ContractSpec, type Outcome } from "@cutloose/core";
import { caseToExpr, compareCaseSets, compileCandidateForOracle, shrinkCase, type OracleModuleRef } from "@cutloose/oracle";
import { applyMutant, generateMutants } from "@cutloose/gate";
import type { PlantedBugResult, TrialBundle } from "./types.js";
import { parseArtifact } from "./verify.js";
import { restoreOriginalPackage, type OriginalPackageArtifact } from "./recompute.js";

export interface PlantedBugOptions {
  workRoot?: string;
  maxAttempts?: number;
  /** Cap on the cases evaluated per planted mutant (default: whole recorded corpus up to 600). */
  maxCorpus?: number;
  keepWorkDir?: boolean;
  onProgress?: (line: string) => void;
}

function describeOutcome(o: Outcome): string {
  if (o.ok) return `returns ${renderCanon(o.value, { maxString: 140 })}`;
  return `throws ${renderCanon(o.error, { maxString: 140 })}`;
}

/**
 * Planted-bug calibration (E2 / judge-check step 4).
 *
 * Applies deterministic mutants of the stored candidate to the stored
 * verification corpus, confirms the verifier detects the first non-equivalent
 * mutant, and shrinks its counterexample.
 */
export async function runPlantedBugCalibration(bundle: TrialBundle, opts: PlantedBugOptions = {}): Promise<PlantedBugResult> {
  const progress = (s: string): void => opts.onProgress?.(s);
  const candidate = parseArtifact<Candidate>(bundle.artifacts, "candidate.json");
  const contract = parseArtifact<ContractSpec>(bundle.artifacts, "contract.json");
  const corpusDoc = parseArtifact<{ cases: { bucket: string; case: CaseSpec }[] }>(bundle.artifacts, "corpus.json");
  const originalPkg = parseArtifact<OriginalPackageArtifact>(bundle.artifacts, "original-package.json");
  const gateInput = parseArtifact<{ policy?: { verification?: { strictErrorMessages?: boolean } } }>(bundle.artifacts, "gate-input.json");

  if (!candidate || !corpusDoc || !originalPkg) {
    return { ok: false, mutant: null, attempted: 0, detected: false, mismatches: 0, matched: 0, message: "bundle lacks candidate.json / corpus.json / original-package.json" };
  }
  void contract;

  const strict = gateInput?.policy?.verification?.strictErrorMessages ?? false;
  const workRoot = opts.workRoot ?? join(process.cwd(), ".cutloose", "tmp", "planted");
  const workDir = join(workRoot, `planted-${bundle.trial.id}-${randomBytes(3).toString("hex")}`);
  mkdirSync(workDir, { recursive: true });
  const maxAttempts = opts.maxAttempts ?? 12;

  try {
    const orig = restoreOriginalPackage(originalPkg, join(workDir, "original-pkg"));
    const originalRef: OracleModuleRef = { modulePath: orig.modulePath, packageRoot: join(workDir, "original-pkg") };
    const allCases = corpusDoc.cases.map((c) => c.case);
    const cap = opts.maxCorpus ?? 600;
    const corpus = allCases.length > cap ? allCases.slice(0, cap) : allCases;
    const mutants = generateMutants(candidate.files, 48);
    if (mutants.length === 0) {
      return { ok: false, mutant: null, attempted: 0, detected: false, mismatches: 0, matched: 0, message: "mutation engine generated no mutants for this candidate" };
    }

    let attempted = 0;
    for (let i = 0; i < mutants.length && attempted < maxAttempts; i++) {
      const mutant = mutants[i];
      const mutated = applyMutant(candidate.files, mutant);
      const comp = compileCandidateForOracle(mutated, candidate.entry, join(workDir, `mutant-${i}`));
      if (comp.syntaxErrors.length > 0) continue;
      attempted += 1;
      const mref: OracleModuleRef = { modulePath: comp.modulePath, packageRoot: comp.packageRoot, guard: true };
      progress(`Planting mutant ${mutant.id} (${mutant.description}) and running ${corpus.length} corpus cases…`);
      const results = await compareCaseSets(originalRef, mref, corpus, {
        strictErrorMessages: strict,
        concurrency: 4,
        batchSize: 100,
        asyncTimeoutMs: 1500,
      });
      const bad = results.filter((r) => r.valid && !r.match);
      if (bad.length === 0) continue;

      const first = bad[0];
      let cexInput = caseToExpr(first.case, "display");
      let cexExpected = first.expected ? describeOutcome(first.expected) : "(unknown)";
      let cexActual = first.actual ? describeOutcome(first.actual) : "(unknown)";
      let cexSummary = first.summary;
      let shrunk: PlantedBugResult["shrunk"];

      if (["value", "error", "error-class", "message-only", "mutation", "async"].includes(first.kind)) {
        try {
          progress("Shrinking the planted counterexample…");
          const sh = await shrinkCase(originalRef, mref, first.case, {
            strictErrorMessages: strict,
            maxEvaluations: 64,
            maxRounds: 5,
            maxVariantsPerRound: 28,
            concurrency: 2,
          });
          const cmp = await compareCaseSets(originalRef, mref, [sh.case], { strictErrorMessages: strict, concurrency: 1 });
          const r = cmp[0];
          if (r && r.valid && !r.match) {
            cexInput = caseToExpr(sh.case, "display");
            if (r.expected) cexExpected = describeOutcome(r.expected);
            if (r.actual) cexActual = describeOutcome(r.actual);
            cexSummary = r.summary;
            if (sh.steps > 0) shrunk = { from: caseToExpr(first.case, "display"), to: cexInput, steps: sh.steps };
          }
        } catch {
          /* shrinking is best-effort here; detection already succeeded */
        }
      }

      return {
        ok: true,
        mutant: { id: mutant.id, file: mutant.file, line: mutant.line, operator: mutant.operator, description: mutant.description, before: mutant.before, after: mutant.after },
        attempted,
        detected: true,
        mismatches: bad.length,
        matched: results.length - bad.length,
        firstCounterexample: { input: cexInput, expected: cexExpected, actual: cexActual, summary: cexSummary },
        ...(shrunk ? { shrunk } : {}),
        message: `Planted mutant ${mutant.id} (${mutant.description}, line ${mutant.line}) caught by ${bad.length}/${results.length} corpus cases${shrunk ? `; counterexample shrunk ${shrunk.from} → ${shrunk.to} in ${shrunk.steps} step(s)` : ""}.`,
      };
    }

    return {
      ok: false,
      mutant: null,
      attempted,
      detected: false,
      mismatches: 0,
      matched: 0,
      message: `No planted mutant among ${attempted} compiled mutants was caught by the recorded corpus — verifier sensitivity is in doubt.`,
    };
  } finally {
    if (!opts.keepWorkDir) {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup errors */
      }
    }
  }
}
