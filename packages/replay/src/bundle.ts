import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProofBundle, Trial } from "@cutloose/core";
import type { Store } from "@cutloose/engine";
import type { TrialBundle } from "./types.js";

function parseProof(buf: Buffer | undefined): ProofBundle | null {
  if (!buf) return null;
  try {
    return JSON.parse(buf.toString("utf8")) as ProofBundle;
  } catch {
    return null;
  }
}

/** Load a trial bundle from the local Cutloose store. */
export function loadBundleFromStore(store: Store, trialId: string): TrialBundle {
  const trial = store.getTrial(trialId);
  if (!trial) throw new Error(`Trial ${trialId} not found in store at ${store.root}.`);
  const artifacts: Record<string, Buffer> = {};
  const names = new Set(Object.keys(trial.artifacts));
  names.add("proof.json");
  for (const name of names) {
    const buf = store.readArtifact(trialId, name);
    if (buf) artifacts[name] = buf;
  }
  const evidenceRaw = existsSync(store.evidencePath(trialId)) ? readFileSync(store.evidencePath(trialId), "utf8") : "";
  const eventsRaw = existsSync(store.eventsPath(trialId)) ? readFileSync(store.eventsPath(trialId), "utf8") : "";
  return {
    trial,
    artifacts,
    evidenceRaw,
    eventsRaw,
    proof: parseProof(artifacts["proof.json"]),
    source: { kind: "store", path: store.trialDir(trialId) },
  };
}

/** Load a self-contained trial bundle exported by `writeBundleToDir` / `cutloose export`. */
export function loadBundleFromDir(dir: string): TrialBundle {
  const trialFile = join(dir, "trial.json");
  if (!existsSync(trialFile)) throw new Error(`Not a trial bundle directory (missing trial.json): ${dir}`);
  const trial = JSON.parse(readFileSync(trialFile, "utf8")) as Trial;
  const artifacts: Record<string, Buffer> = {};
  const artDir = join(dir, "artifacts");
  if (existsSync(artDir)) {
    for (const name of readdirSync(artDir).sort()) {
      const full = join(artDir, name);
      try {
        artifacts[name] = readFileSync(full);
      } catch {
        /* skip unreadable */
      }
    }
  }
  const evidenceRaw = existsSync(join(dir, "evidence.jsonl")) ? readFileSync(join(dir, "evidence.jsonl"), "utf8") : "";
  const eventsRaw = existsSync(join(dir, "events.jsonl")) ? readFileSync(join(dir, "events.jsonl"), "utf8") : "";
  // Artifacts on disk are authoritative for content; bind them to the recorded hashes during verification.
  return {
    trial,
    artifacts,
    evidenceRaw,
    eventsRaw,
    proof: parseProof(artifacts["proof.json"]),
    source: { kind: "dir", path: dir },
  };
}

/** Export a store trial into a self-contained bundle directory (committed as an eval fixture / shareable archive). */
export function writeBundleToDir(store: Store, trialId: string, destDir: string): { dir: string; files: string[] } {
  const bundle = loadBundleFromStore(store, trialId);
  const artDir = join(destDir, "artifacts");
  mkdirSync(artDir, { recursive: true });
  writeFileSync(join(destDir, "trial.json"), JSON.stringify(bundle.trial, null, 2) + "\n", "utf8");
  writeFileSync(join(destDir, "evidence.jsonl"), bundle.evidenceRaw, "utf8");
  writeFileSync(join(destDir, "events.jsonl"), bundle.eventsRaw, "utf8");
  const files = ["trial.json", "evidence.jsonl", "events.jsonl"];
  for (const [name, buf] of Object.entries(bundle.artifacts)) {
    const safe = name.replace(/[\\/]/g, "_");
    writeFileSync(join(artDir, safe), buf);
    files.push(`artifacts/${safe}`);
  }
  return { dir: destDir, files };
}
