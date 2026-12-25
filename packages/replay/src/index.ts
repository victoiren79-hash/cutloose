import type { Store } from "@cutloose/engine";
import { loadBundleFromDir, loadBundleFromStore } from "./bundle.js";
import { replayTrialBundle, type ReplayOptions } from "./recompute.js";
import type { ReplayReport } from "./types.js";

export * from "./types.js";
export * from "./bundle.js";
export * from "./verify.js";
export * from "./recompute.js";
export * from "./planted.js";

/** Replay a trial that lives in the local store. */
export async function replayFromStore(store: Store, trialId: string, opts: ReplayOptions = {}): Promise<ReplayReport> {
  const bundle = loadBundleFromStore(store, trialId);
  return replayTrialBundle(bundle, opts);
}

/** Replay a self-contained trial bundle directory (no store required). */
export async function replayFromDir(dir: string, opts: ReplayOptions = {}): Promise<ReplayReport> {
  const bundle = loadBundleFromDir(dir);
  return replayTrialBundle(bundle, opts);
}
