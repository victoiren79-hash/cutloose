import { randomBytes } from "node:crypto";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeTime(ms: number, length: number): string {
  let out = "";
  let t = ms;
  for (let i = length - 1; i >= 0; i--) {
    out = CROCKFORD[t % 32] + out;
    t = Math.floor(t / 32);
  }
  return out;
}

function encodeRandom(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) out += CROCKFORD[bytes[i] % 32];
  return out;
}

/** ULID-like, lexicographically sortable identifier (timestamp + randomness). */
export function ulid(now = Date.now()): string {
  return encodeTime(now, 10) + encodeRandom(16);
}

export function trialId(now = Date.now()): string {
  return `tr_${ulid(now)}`;
}

export function proofId(now = Date.now()): string {
  return `pf_${ulid(now)}`;
}

export function counterexampleId(n: number): string {
  return `CX-${String(n).padStart(3, "0")}`;
}

export function evidenceId(n: number): string {
  return `E-${String(n).padStart(4, "0")}`;
}

/** Deterministic 32-bit seed derived from a string (for reproducible fuzzing). */
export function seedFromString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Small deterministic PRNG (mulberry32); used for seeds/tie-breaking, never for security. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
