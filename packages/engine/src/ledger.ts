import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
  canonicalJson,
  evidenceId,
  nowIso,
  sha256Ref,
  type EvidenceRecord,
  type Trial,
} from "@cutloose/core";
import type { Store } from "./store.js";

export const LEDGER_GENESIS = "genesis";

export interface AppendEvidenceInput {
  type: string;
  phase: string;
  payload: unknown;
  artifactRefs?: string[];
}

function recordHash(record: Omit<EvidenceRecord, "hash">): string {
  return sha256Ref(record.prevHash + canonicalJson(record));
}

/**
 * Append-only, hash-chained evidence ledger.
 * Each record's hash covers the previous hash and the canonical record payload.
 */
export class EvidenceLedger {
  constructor(
    private store: Store,
    private trialId: string,
  ) {}

  readAll(): EvidenceRecord[] {
    const file = this.store.evidencePath(this.trialId);
    if (!existsSync(file)) return [];
    const out: EvidenceRecord[] = [];
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as EvidenceRecord);
      } catch {
        throw new Error(`corrupt evidence ledger line in trial ${this.trialId}`);
      }
    }
    return out;
  }

  append(input: AppendEvidenceInput): EvidenceRecord {
    const existing = this.readAll();
    const prev = existing.length ? existing[existing.length - 1] : null;
    const base: Omit<EvidenceRecord, "hash"> = {
      id: evidenceId(existing.length + 1),
      trialId: this.trialId,
      type: input.type,
      phase: input.phase,
      timestamp: nowIso(),
      payload: input.payload,
      ...(input.artifactRefs && input.artifactRefs.length ? { artifactRefs: input.artifactRefs } : {}),
      prevHash: prev ? prev.hash : LEDGER_GENESIS,
    };
    const record: EvidenceRecord = { ...base, hash: recordHash(base) };
    const file = this.store.evidencePath(this.trialId);
    appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
    return record;
  }

  head(): { hash: string; count: number } {
    const all = this.readAll();
    return { hash: all.length ? all[all.length - 1].hash : LEDGER_GENESIS, count: all.length };
  }

  verify(): { ok: boolean; count: number; headHash: string; error?: string } {
    let records: EvidenceRecord[];
    try {
      records = this.readAll();
    } catch (e) {
      return { ok: false, count: 0, headHash: LEDGER_GENESIS, error: e instanceof Error ? e.message : String(e) };
    }
    let prev = LEDGER_GENESIS;
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (r.id !== evidenceId(i + 1)) return { ok: false, count: records.length, headHash: prev, error: `unexpected id ${r.id} at index ${i}` };
      if (r.prevHash !== prev) return { ok: false, count: records.length, headHash: prev, error: `prevHash mismatch at ${r.id}` };
      const { hash: _h, ...rest } = r;
      const expected = recordHash(rest);
      if (r.hash !== expected) return { ok: false, count: records.length, headHash: prev, error: `hash mismatch at ${r.id}` };
      prev = r.hash;
    }
    return { ok: true, count: records.length, headHash: prev };
  }
}

/** Verify an in-memory list of evidence records (used by replay/verify-proof). */
export function verifyLedgerRecords(records: EvidenceRecord[]): { ok: boolean; error?: string; headHash: string; count: number } {
  let prev = LEDGER_GENESIS;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.id !== evidenceId(i + 1)) return { ok: false, error: `unexpected id ${r.id} at index ${i}`, headHash: prev, count: records.length };
    if (r.prevHash !== prev) return { ok: false, error: `prevHash mismatch at ${r.id}`, headHash: prev, count: records.length };
    const { hash: _h, ...rest } = r;
    if (r.hash !== recordHash(rest)) return { ok: false, error: `hash mismatch at ${r.id}`, headHash: prev, count: records.length };
    prev = r.hash;
  }
  return { ok: true, headHash: prev, count: records.length };
}

export function ledgerFor(store: Store, trial: Trial): EvidenceLedger {
  return new EvidenceLedger(store, trial.id);
}
