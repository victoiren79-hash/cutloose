/**
 * Claims checker — every published number must come from a committed artifact.
 *
 * Usage: npm run claims-check [-- --json]
 *
 * Loads evals/claims.json; each claim names an artifact, a JSON path and the
 * expected value (or bounds). The artifact is re-read and the claim is
 * re-evaluated; optional `docPatterns` must appear verbatim in the shipped
 * documentation. Retired claims must be absent from docs.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ClaimSpec {
  id: string;
  statement: string;
  artifact: string;
  jsonPath: string;
  equals?: unknown;
  min?: number;
  max?: number;
  /** Exact substrings that must appear in the shipped documentation (any listed doc file). */
  docPatterns?: string[];
  /** If true, the statement/patterns must NOT appear in docs (retired claim). */
  retired?: boolean;
  notes?: string;
}

export interface ClaimsManifest {
  version: number;
  docFiles?: string[];
  claims: ClaimSpec[];
}

export interface ClaimResult {
  id: string;
  statement: string;
  ok: boolean;
  actual: unknown;
  expected: string;
  artifact: string;
  jsonPath: string;
  message: string;
}

export interface ClaimsCheckResult {
  ok: boolean;
  checked: number;
  passed: number;
  failed: number;
  results: ClaimResult[];
  docFilesRead: string[];
  failures: string[];
}

/** Evaluate a minimal JSONPath subset: `$.a.b`, `$.a[2].b`, `$['odd-key']`. */
export function evalJsonPath(root: unknown, path: string): { found: boolean; value?: unknown } {
  let p = path.trim();
  if (p === "$") return { found: true, value: root };
  if (!p.startsWith("$")) return { found: false };
  p = p.slice(1);
  let cur: unknown = root;
  const re = /^(?:\.([A-Za-z0-9_$-]+)|\[(\d+)\]|\[['"]([^'"]+)['"]\])/;
  while (p.length > 0) {
    const m = re.exec(p);
    if (!m) return { found: false };
    p = p.slice(m[0].length);
    if (m[2] !== undefined) {
      if (!Array.isArray(cur)) return { found: false };
      const idx = Number(m[2]);
      if (idx < 0 || idx >= cur.length) return { found: false };
      cur = cur[idx];
    } else {
      const key = m[1] ?? m[3];
      if (cur === null || typeof cur !== "object" || !(key in (cur as Record<string, unknown>))) return { found: false };
      cur = (cur as Record<string, unknown>)[key];
    }
  }
  return { found: true, value: cur };
}

function readDocs(root: string, docFiles: string[]): { files: string[]; text: string; perFile: Map<string, string> } {
  const perFile = new Map<string, string>();
  const files: string[] = [];
  const add = (rel: string): void => {
    const full = join(root, rel);
    if (!existsSync(full) || !statSync(full).isFile()) return;
    const text = readFileSync(full, "utf8");
    perFile.set(rel, text);
    files.push(rel);
  };
  for (const f of docFiles) {
    if (f.endsWith("/*") || f.endsWith("/*.md")) {
      const mdOnly = f.endsWith("/*.md");
      const dirRel = mdOnly ? f.slice(0, -5) : f.slice(0, -2);
      const dir = join(root, dirRel);
      if (existsSync(dir) && statSync(dir).isDirectory()) {
        for (const name of readdirSync(dir).sort()) {
          if (mdOnly && !name.endsWith(".md")) continue;
          add(join(dirRel, name).replace(/\\/g, "/"));
        }
      }
    } else add(f);
  }
  return { files, text: files.map((f) => perFile.get(f) ?? "").join("\n\n"), perFile };
}

export function runClaimsCheck(opts: { root?: string; manifestPath?: string; docFiles?: string[]; only?: string[] } = {}): ClaimsCheckResult {
  const root = resolve(opts.root ?? process.cwd());
  const manifestPath = resolve(root, opts.manifestPath ?? "evals/claims.json");
  const results: ClaimResult[] = [];
  const failures: string[] = [];
  if (!existsSync(manifestPath)) {
    return { ok: false, checked: 0, passed: 0, failed: 1, results, docFilesRead: [], failures: [`claims manifest not found: ${manifestPath}`] };
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ClaimsManifest;
  const docFiles = opts.docFiles ?? manifest.docFiles ?? ["README.md", "SUBMISSION.md", "docs/*.md", "evals/README.md"];
  const docs = readDocs(root, docFiles);
  const specById = new Map(manifest.claims.map((c) => [c.id, c]));

  for (const claim of manifest.claims) {
    if (opts.only && !opts.only.includes(claim.id)) continue;
    const artifactFile = resolve(root, claim.artifact);
    let ok = true;
    let actual: unknown = undefined;
    let message = "";
    const expectedParts: string[] = [];
    if (claim.equals !== undefined) expectedParts.push(`= ${JSON.stringify(claim.equals)}`);
    if (claim.min !== undefined) expectedParts.push(`≥ ${claim.min}`);
    if (claim.max !== undefined) expectedParts.push(`≤ ${claim.max}`);
    const expected = expectedParts.join(" ");

    if (!existsSync(artifactFile)) {
      ok = false;
      message = `artifact missing: ${claim.artifact}`;
    } else {
      let doc: unknown;
      try {
        doc = JSON.parse(readFileSync(artifactFile, "utf8"));
      } catch (e) {
        ok = false;
        message = `artifact is not valid JSON: ${e instanceof Error ? e.message : String(e)}`;
      }
      if (ok) {
        const got = evalJsonPath(doc, claim.jsonPath);
        if (!got.found) {
          ok = false;
          message = `jsonPath ${claim.jsonPath} not found in ${claim.artifact}`;
        } else {
          actual = got.value;
          if (claim.equals !== undefined && JSON.stringify(actual) !== JSON.stringify(claim.equals)) {
            ok = false;
            message = `artifact value ${JSON.stringify(actual)} ≠ claimed ${JSON.stringify(claim.equals)}`;
          } else if (claim.min !== undefined && !(typeof actual === "number" && actual >= claim.min)) {
            ok = false;
            message = `artifact value ${JSON.stringify(actual)} < min ${claim.min}`;
          } else if (claim.max !== undefined && !(typeof actual === "number" && actual <= claim.max)) {
            ok = false;
            message = `artifact value ${JSON.stringify(actual)} > max ${claim.max}`;
          }
        }
      }
    }

    // Documentation consistency.
    if (ok && claim.retired) {
      const pattern = claim.docPatterns?.[0] ?? claim.statement;
      if (docs.text.includes(pattern)) {
        ok = false;
        message = `retired claim text is still present in docs: ${JSON.stringify(pattern.slice(0, 60))}`;
      }
    } else if (ok && claim.docPatterns && claim.docPatterns.length > 0) {
      const missing = claim.docPatterns.filter((pat) => !docs.text.includes(pat));
      if (missing.length > 0) {
        ok = false;
        message = `doc text is stale: missing ${missing.map((m) => JSON.stringify(m.slice(0, 50))).join(", ")}`;
      }
    }
    if (ok && !message) message = `artifact value ${JSON.stringify(actual)} matches claim${claim.docPatterns?.length ? "; doc patterns present" : ""}`;
    results.push({ id: claim.id, statement: claim.statement, ok, actual, expected, artifact: claim.artifact, jsonPath: claim.jsonPath, message });
    if (!ok) failures.push(`${claim.id}: ${message}`);
  }

  // Detect claims referenced in docs via `[claim:<id>]` that are not in the manifest.
  for (const m of docs.text.matchAll(/\[claim:([A-Za-z0-9._-]+)\]/g)) {
    if (!specById.has(m[1])) failures.push(`doc references unknown claim id: ${m[1]}`);
  }

  const passed = results.filter((r) => r.ok).length;
  return {
    ok: failures.length === 0,
    checked: results.length,
    passed,
    failed: results.length - passed,
    results,
    docFilesRead: docs.files,
    failures,
  };
}

function printResult(res: ClaimsCheckResult, json: boolean): void {
  if (json) {
    process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    return;
  }
  for (const r of res.results) {
    process.stdout.write(`[${r.ok ? " OK " : "FAIL"}] ${r.id} — ${r.message}\n`);
    process.stdout.write(`       “${r.statement}”  (${r.artifact} ${r.jsonPath})\n`);
  }
  process.stdout.write(`\nclaims: ${res.passed}/${res.checked} verified across ${res.docFilesRead.length} doc file(s)\n`);
  if (res.failures.length) {
    process.stdout.write(`\nFAILED:\n${res.failures.map((f) => `  - ${f}`).join("\n")}\n`);
  } else {
    process.stdout.write("CLAIMS CHECK PASSED — every published number is backed by a committed artifact.\n");
  }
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
  const rootIdx = args.indexOf("--root");
  const root = rootIdx >= 0 ? args[rootIdx + 1] : process.cwd();
  const onlyIdx = args.indexOf("--only");
  const only = onlyIdx >= 0 ? args[onlyIdx + 1].split(",") : undefined;
  const res = runClaimsCheck({ root, ...(only ? { only } : {}) });
  printResult(res, json);
  process.exit(res.ok ? 0 : 1);
}
