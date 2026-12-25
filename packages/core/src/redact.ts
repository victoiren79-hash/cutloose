/**
 * Redaction helpers. Captured calls and artifact previews must never store
 * credential-like values or real environment secrets.
 */

const SECRET_PATTERNS: RegExp[] = [
  // Common API key shapes
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{30,})\b/g,
  /\b(xox[bpa]-[A-Za-z0-9-]{10,})\b/g,
  /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
  // Assignments like password=..., token: ...
  /\b((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[:=]\s*["']?)([^\s"'`,;]{4,})/gi,
  // PEM blocks
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export const REDACTED = "[REDACTED]";

export function redactText(input: string, extraSecrets: string[] = []): string {
  let out = input;
  for (const pat of SECRET_PATTERNS) {
    out = out.replace(pat, (...m: unknown[]) => {
      if (m.length >= 3 && typeof m[1] === "string" && /[:=]/.test(m[1])) return `${m[1]}${REDACTED}`;
      return REDACTED;
    });
  }
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 6) out = out.split(secret).join(REDACTED);
  }
  return out;
}

/** Redact every string leaf of a JSON-like value. */
export function redactDeep<T>(value: T, extraSecrets: string[] = []): T {
  if (typeof value === "string") return redactText(value, extraSecrets) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, extraSecrets)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactDeep(v, extraSecrets);
    }
    return out as T;
  }
  return value;
}

/** Find plausible credentials/secrets in text; returns matched snippets. */
export function findSecrets(input: string): string[] {
  const hits: string[] = [];
  for (const pat of SECRET_PATTERNS) {
    const re = new RegExp(pat.source, pat.flags.includes("g") ? pat.flags : pat.flags + "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(input))) {
      hits.push(m[0].slice(0, 160));
      if (hits.length > 20) return hits;
    }
  }
  return hits;
}

/** Basic high-entropy token heuristic (for leak scans). */
export function findHighEntropyTokens(input: string, threshold = 4.5, minLen = 32): string[] {
  const hits: string[] = [];
  const tokens = input.split(/[^A-Za-z0-9+/=_-]+/);
  for (const tok of tokens) {
    if (tok.length < minLen) continue;
    if (!/[A-Za-z]/.test(tok) || !/[0-9]/.test(tok)) continue;
    const counts = new Map<string, number>();
    for (const ch of tok) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    let entropy = 0;
    for (const n of counts.values()) {
      const p = n / tok.length;
      entropy -= p * Math.log2(p);
    }
    if (entropy >= threshold) hits.push(tok.slice(0, 80));
    if (hits.length > 20) break;
  }
  return hits;
}
