import { scanRepo } from "@cutloose/analyzer";
import { loadPolicy } from "@cutloose/policy";
import type { RepoScan } from "@cutloose/core";
import type { RepoEntry, Store } from "./store.js";

export * from "./store.js";
export * from "./ledger.js";
export * from "./proof.js";
export * from "./ship.js";
export * from "./files.js";
export * from "./trial.js";

/** Register (or refresh) a repository in the store and run a static candidate scan. */
export function connectAndScan(store: Store, repoPath: string): { repo: RepoEntry; scan: RepoScan } {
  const repo = store.addRepo(repoPath);
  const { config } = loadPolicy(repoPath);
  const scan = scanRepo(repoPath, config);
  store.saveScan(repo.id, scan);
  return { repo, scan };
}

/** Re-run the static scan for a registered repo (scan only; trials re-verify everything). */
export function rescanRepo(store: Store, repoId: string): RepoScan {
  const repo = store.getRepo(repoId);
  if (!repo) throw new Error(`unknown repo ${repoId}`);
  const { config } = loadPolicy(repo.path);
  const scan = scanRepo(repo.path, config);
  store.saveScan(repoId, scan);
  return scan;
}
