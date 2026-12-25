export interface FileFingerprintLite {
  path: string;
  sha256: string;
}

export interface AllowedChange {
  path: string;
  kind: "shim" | "rewritten" | "manifest" | "lockfile" | "test" | "proof";
  /** When set, the resulting file must have exactly this content hash. */
  sha256?: string;
}

export interface WhitelistArgs {
  baselineFiles: FileFingerprintLite[];
  currentFiles: FileFingerprintLite[];
  allowed: AllowedChange[];
  target: string;
  targetInManifest: boolean;
  targetImportsRemaining: number;
}

export interface WhitelistResult {
  ok: boolean;
  violations: string[];
  unexpected: string[];
  changed: { path: string; change: "added" | "modified" | "deleted" }[];
}

function isExistingTest(path: string): boolean {
  return /(^|\/)(__tests__|tests?|spec)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

/**
 * Gate G5: only whitelisted paths may differ from the baseline snapshot, and
 * pre-existing test files must be byte-identical.
 */
export function verifyWhitelist(args: WhitelistArgs): WhitelistResult {
  const violations: string[] = [];
  const unexpected: string[] = [];
  const base = new Map(args.baselineFiles.map((f) => [f.path, f.sha256]));
  const cur = new Map(args.currentFiles.map((f) => [f.path, f.sha256]));
  const allowed = new Map(args.allowed.map((a) => [a.path, a]));

  const changed: WhitelistResult["changed"] = [];
  for (const [path, sha] of cur) {
    const prev = base.get(path);
    if (prev === undefined) changed.push({ path, change: "added" });
    else if (prev !== sha) changed.push({ path, change: "modified" });
  }
  for (const path of base.keys()) {
    if (!cur.has(path)) changed.push({ path, change: "deleted" });
  }

  for (const c of changed) {
    const allow = allowed.get(c.path);
    if (!allow) {
      unexpected.push(c.path);
      violations.push(`unexpected ${c.change} file outside the whitelist: ${c.path}`);
      continue;
    }
    if (isExistingTest(c.path) && base.has(c.path)) {
      violations.push(`pre-existing test file was modified or deleted: ${c.path}`);
    }
    if (allow.sha256 && c.change !== "deleted") {
      const actual = cur.get(c.path);
      if (actual !== allow.sha256) violations.push(`file content does not match the deterministic edit plan: ${c.path}`);
    }
    if (c.change === "deleted") violations.push(`file was deleted (not allowed): ${c.path}`);
  }

  if (args.targetInManifest) violations.push(`target ${args.target} is still present in package.json`);
  if (args.targetImportsRemaining > 0) violations.push(`${args.targetImportsRemaining} import reference(s) to ${args.target} remain in the source tree`);

  return { ok: violations.length === 0, violations, unexpected, changed };
}
