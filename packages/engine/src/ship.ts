import { execFileSync } from "node:child_process";
import {
  CutlooseError,
  nowIso,
  type Counterexample,
  type GateReport,
  type PrInfo,
  type Trial,
} from "@cutloose/core";
import type { Store } from "./store.js";

export interface ChangeEntry {
  path: string;
  change: "added" | "modified" | "deleted";
  contentBase64?: string;
}

export interface ChangesArtifact {
  baseBranch: string;
  branch: string;
  commitMessage: string;
  title: string;
  changes: ChangeEntry[];
}

// ---------------------------------------------------------------------------
// Unified patch generation
// ---------------------------------------------------------------------------

interface DiffOp {
  type: " " | "-" | "+";
  line: string;
}

function lcsDiff(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  // For very large files fall back to a simple replace-all hunk.
  if (n * m > 4_000_000) {
    return [...a.map((line) => ({ type: " " as const, line })), ...b.map((line) => ({ type: "+" as const, line }))];
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: " ", line: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "-", line: a[i++] });
    } else {
      ops.push({ type: "+", line: b[j++] });
    }
  }
  while (i < n) ops.push({ type: "-", line: a[i++] });
  while (j < m) ops.push({ type: "+", line: b[j++] });
  return ops;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Generate a unified diff for one file change. */
export function makeUnifiedPatch(path: string, oldText: string, newText: string, change: ChangeEntry["change"]): string {
  const a = change === "added" ? [] : splitLines(oldText);
  const b = change === "deleted" ? [] : splitLines(newText);
  const ops = lcsDiff(a, b);
  const context = 3;
  // Group ops into hunks.
  const hunks: Array<{ aStart: number; aLen: number; bStart: number; bLen: number; lines: string[] }> = [];
  let ai = 1;
  let bi = 1;
  let idx = 0;
  while (idx < ops.length) {
    // find next change
    let changeIdx = -1;
    for (let k = idx; k < ops.length; k++) {
      if (ops[k].type !== " ") {
        changeIdx = k;
        break;
      }
    }
    if (changeIdx < 0) break;
    // back up context
    let start = Math.max(idx, changeIdx - context);
    // advance until we have context after last change
    let end = changeIdx;
    let lastChange = changeIdx;
    while (end < ops.length) {
      if (ops[end].type !== " ") lastChange = end;
      if (end - lastChange > context) break;
      end++;
    }
    // Build hunk from start..end (inclusive of lastChange + context)
    const hunkOps = ops.slice(start, Math.min(end, ops.length));
    let aStart = 0;
    let bStart = 0;
    {
      // compute positions at `start`
      let ca = 1;
      let cb = 1;
      for (let k = 0; k < start; k++) {
        if (ops[k].type !== "+") ca++;
        if (ops[k].type !== "-") cb++;
      }
      aStart = ca;
      bStart = cb;
    }
    let aLen = 0;
    let bLen = 0;
    for (const op of hunkOps) {
      if (op.type !== "+") aLen++;
      if (op.type !== "-") bLen++;
    }
    hunks.push({
      aStart: aLen === 0 ? aStart - 1 : aStart,
      aLen,
      bStart: bLen === 0 ? bStart - 1 : bStart,
      bLen,
      lines: hunkOps.map((op) => `${op.type}${op.line}`),
    });
    idx = start + hunkOps.length;
  }
  const header: string[] = [`diff --git a/${path} b/${path}`];
  if (change === "added") header.push("new file mode 100644");
  if (change === "deleted") header.push("deleted file mode 100644");
  if (change !== "added") header.push(`--- a/${path}`);
  if (change !== "deleted") header.push(`+++ b/${path}`);
  const body: string[] = [];
  for (const h of hunks) {
    body.push(`@@ -${h.aStart},${h.aLen} +${h.bStart},${h.bLen} @@`);
    body.push(...h.lines);
  }
  return [...header, ...body].join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// PR body
// ---------------------------------------------------------------------------

export interface PrBodyInput {
  trial: Trial;
  gate: GateReport;
  counterexamples: Counterexample[];
  knownGaps: string[];
  changedFiles: number;
  rewrittenFiles: number;
  rewrittenOccurrences: number;
  testFiles: string[];
  testCount: number;
  /** Repo-relative path of the replacement shim entry. */
  proofEntry: string;
  proofHead?: string;
  dashboardUrl?: string;
}

function checkLine(gate: GateReport, id: string): string {
  const c = gate.checks.find((x) => x.id === id);
  return c ? `${c.status}${c.message ? ` — ${c.message}` : ""}` : "NOT RUN";
}

/** Render the proof-carrying PR body (CUTLOOSE.md §27.3). */
export function renderPrBody(input: PrBodyInput): string {
  const { trial, gate } = input;
  const m = gate.metrics;
  const found = input.counterexamples.length;
  const fixed = input.counterexamples.filter((c) => c.status === "FIXED").length;
  const open = input.counterexamples.filter((c) => c.status === "OPEN").length;
  const lines: string[] = [];
  lines.push(`## Cutloose — verified dependency removal: \`${trial.target.name}@${trial.target.version}\``);
  lines.push("");
  lines.push("**Outcome:** Proof passed · human-approved · awaiting review/merge");
  lines.push("");
  lines.push("### What this PR does");
  lines.push(`- Removes \`${trial.target.name}@${trial.target.version}\` from \`package.json\` and lockfile`);
  lines.push(`- Adds \`${input.proofEntry ?? ""}\` (${m.candidateLoc} LOC, 0 runtime dependencies)`);
  if (input.rewrittenFiles > 0) {
    lines.push(`- Rewrites imports in ${input.rewrittenFiles} file${input.rewrittenFiles === 1 ? "" : "s"} (${input.rewrittenOccurrences} mechanical AST edits only)`);
  }
  const mainTestFile = input.testFiles.find((f) => !f.includes("_cutloose_helpers")) ?? input.testFiles[0] ?? "tests/cutloose";
  lines.push(`- Adds ${input.testCount} permanent behavioral test${input.testCount === 1 ? "" : "s"} in \`${mainTestFile}\``);
  lines.push("");
  lines.push("### Verification summary");
  lines.push("| Check | Result |");
  lines.push("|---|---|");
  lines.push(`| Behavioral corpus (captured + Breaker + regression + held-out + edge) | ${m.differentialCases - m.mismatches} / ${m.differentialCases} matched |`);
  lines.push(`| Baseline tests | ${m.baselineTestsBefore.passed} passed → ${m.baselineTestsAfter.passed} passed, ${m.baselineTestsAfter.failed} failed |`);
  lines.push(`| Breaker counterexamples | ${found} found · ${fixed} fixed · ${open} open |`);
  lines.push(`| Mutation calibration | ${m.mutationScore.toFixed(2)} (threshold ${(gate.mutationReport?.threshold ?? 0.8).toFixed(2)}) |`);
  lines.push(`| Diff whitelist | ${checkLine(gate, "G5")} |`);
  lines.push(`| Clean-room similarity | ${m.similarityScore.toFixed(3)} (threshold 0.20) |`);
  lines.push(`| Purity & constraints | ${checkLine(gate, "G3")} |`);
  lines.push(`| Typecheck & build | ${checkLine(gate, "G6")} |`);
  lines.push(`| Secret / leak scan | ${checkLine(gate, "G11")} |`);
  lines.push("");
  lines.push("### Counterexamples found & fixed");
  if (input.counterexamples.length === 0) {
    lines.push("- None. The Breaker found no behavioral differences within its budget.");
  } else {
    for (const cx of input.counterexamples) {
      lines.push(
        `- **${cx.id}** (\`${cx.origin}\`, round ${cx.round}): \`${cx.inputExpr}\` — ${cx.diffSummary} (${cx.status}${cx.fixedInCandidate ? ` in candidate v${cx.fixedInCandidate}` : ""})`,
      );
    }
  }
  lines.push("");
  lines.push("### Behaviors deliberately left behind");
  if (input.knownGaps.length === 0) lines.push("- None reported.");
  else for (const g of input.knownGaps) lines.push(`- ${g}`);
  lines.push("");
  lines.push("### Value");
  lines.push(
    `- ${m.packagesRemoved} package removed · ${m.transitiveRemoved} transitive package${m.transitiveRemoved === 1 ? "" : "s"} removed · ${m.installScriptsRemoved} install script${m.installScriptsRemoved === 1 ? "" : "s"} removed`,
  );
  lines.push(`- Install size delta: ${m.installBytesDelta} bytes`);
  lines.push("");
  lines.push("### Verify locally");
  lines.push("```bash");
  lines.push(`npx cutloose replay ${trial.id} --offline`);
  lines.push("```");
  lines.push("");
  lines.push("### Evidence");
  lines.push(`- Trial: \`${trial.id}\`${input.dashboardUrl ? ` — ${input.dashboardUrl}` : ""}`);
  lines.push(`- Proof: \`${trial.proofId ?? "(pending)"}\`${input.proofHead ? ` (evidence chain head \`${input.proofHead.slice(0, 23)}…\`)` : ""}`);
  lines.push("- Proof bundle: `.cutloose/proofs/" + trial.id + ".json` (included in this PR)");
  lines.push("");
  lines.push("**No auto-merge.** This PR was opened only after human approval in Cutloose.");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// GitHub REST PR creation
// ---------------------------------------------------------------------------

export function parseGitHubRemote(repoPath: string): { owner: string; repo: string } | null {
  try {
    const url = execFileSync("git", ["-C", repoPath, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
    if (m) return { owner: m[1], repo: m[2] };
  } catch {
    /* no git or no remote */
  }
  return null;
}

export function gitRepoPrefix(repoPath: string): string {
  try {
    const out = execFileSync("git", ["-C", repoPath, "rev-parse", "--show-prefix"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

async function githubApi<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "cutloose",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = (json as { message?: string } | null)?.message ?? text.slice(0, 300);
    throw new CutlooseError("SHIP_FAILED", `GitHub API ${method} ${path} failed (${res.status}): ${msg}`);
  }
  return json as T;
}

export interface GitHubPrArgs {
  token: string;
  owner: string;
  repo: string;
  baseBranch: string;
  branch: string;
  title: string;
  body: string;
  commitMessage: string;
  changes: ChangeEntry[];
  /** Path prefix of the project inside the git repository (e.g. "examples/demo-repo"). */
  pathPrefix?: string;
}

export async function openGitHubPr(args: GitHubPrArgs): Promise<{ url: string; number: number; commitSha: string }> {
  const base = `/repos/${args.owner}/${args.repo}`;
  const prefix = args.pathPrefix ? args.pathPrefix.replace(/\/+$/, "") + "/" : "";

  const ref = await githubApi<{ object: { sha: string } }>(args.token, "GET", `${base}/git/ref/heads/${encodeURIComponent(args.baseBranch)}`);
  const baseSha = ref.object.sha;
  const baseCommit = await githubApi<{ tree: { sha: string } }>(args.token, "GET", `${base}/git/commits/${baseSha}`);
  const baseTree = baseCommit.tree.sha;

  const tree: Array<{ path: string; mode: string; type: string; sha: string | null }> = [];
  for (const c of args.changes) {
    const fullPath = `${prefix}${c.path}`;
    if (c.change === "deleted") {
      tree.push({ path: fullPath, mode: "100644", type: "blob", sha: null });
    } else {
      const blob = await githubApi<{ sha: string }>(args.token, "POST", `${base}/git/blobs`, {
        content: c.contentBase64 ?? "",
        encoding: "base64",
      });
      tree.push({ path: fullPath, mode: "100644", type: "blob", sha: blob.sha });
    }
  }

  const newTree = await githubApi<{ sha: string }>(args.token, "POST", `${base}/git/trees`, { base_tree: baseTree, tree });
  const commit = await githubApi<{ sha: string }>(args.token, "POST", `${base}/git/commits`, {
    message: args.commitMessage,
    tree: newTree.sha,
    parents: [baseSha],
  });
  await githubApi(args.token, "POST", `${base}/git/refs`, { ref: `refs/heads/${args.branch}`, sha: commit.sha });
  const pr = await githubApi<{ html_url: string; number: number }>(args.token, "POST", `${base}/pulls`, {
    title: args.title,
    head: args.branch,
    base: args.baseBranch,
    body: args.body,
  });
  return { url: pr.html_url, number: pr.number, commitSha: commit.sha };
}

export interface ShipContext {
  store: Store;
  trial: Trial;
  title: string;
  body: string;
  changesArtifact: ChangesArtifact;
}

/**
 * Ship a Gate-passed trial. Uses a real GitHub PR when GITHUB_TOKEN/GH_TOKEN and
 * a GitHub origin are available; otherwise prepares a local, reviewable patch
 * (honestly marked provider: "local").
 */
export async function performShip(ctx: ShipContext): Promise<PrInfo> {
  const { store, trial, title, body, changesArtifact } = ctx;
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const remote = parseGitHubRemote(trial.repo.path);
  const now = nowIso();
  const branchPrefix = changesArtifact.branch;

  if (token && remote) {
    const prefix = gitRepoPrefix(trial.repo.path);
    const pr = await openGitHubPr({
      token,
      owner: remote.owner,
      repo: remote.repo,
      baseBranch: changesArtifact.baseBranch,
      branch: branchPrefix,
      title,
      body,
      commitMessage: changesArtifact.commitMessage,
      changes: changesArtifact.changes,
      pathPrefix: prefix,
    });
    const info: PrInfo = {
      provider: "github",
      url: pr.url,
      number: pr.number,
      branch: branchPrefix,
      title,
      body,
      baseBranch: changesArtifact.baseBranch,
      commitSha: pr.commitSha,
      openedAt: now,
      bodyArtifact: "pr-body.md",
      patchArtifact: "changes.patch",
    };
    store.writeArtifactJson(trial, "pr.json", info);
    store.writeArtifact(trial, "pr-body.md", body);
    return info;
  }

  const info: PrInfo = {
    provider: "local",
    branch: branchPrefix,
    title,
    body,
    baseBranch: changesArtifact.baseBranch,
    openedAt: now,
    bodyArtifact: "pr-body.md",
    patchArtifact: "changes.patch",
  };
  store.writeArtifactJson(trial, "pr.json", info);
  store.writeArtifact(trial, "pr-body.md", body);
  return info;
}
