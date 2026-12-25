import { z } from "zod";
import { validateCases } from "@cutloose/oracle";
import type { BreakerBatchOutput, BuilderOutput, CaseSpec, ShimFile } from "@cutloose/core";

const FileSchema = z
  .object({
    path: z.string().min(1),
    content: z.string().min(1),
  })
  .strict();

const BuilderSchema = z
  .object({
    shim: z
      .object({
        entry: z.string().min(1),
        files: z.array(FileSchema).min(1).max(20),
      })
      .strict(),
    edits: z.array(z.unknown()).optional(),
    rationale: z.string().optional(),
    knownGaps: z.array(z.string()).optional(),
  })
  .strict();

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const ALLOWED_EXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|json)$/i;

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function validateShimPath(p: string): string | null {
  const norm = normalizePath(p);
  if (!norm) return "empty path";
  if (norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return `path must be relative: ${p}`;
  if (norm.split("/").includes("..")) return `path must not contain "..": ${p}`;
  if (!ALLOWED_EXT.test(norm)) return `unsupported shim file extension: ${p}`;
  if (/(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig.*|.*\.test\..*|.*\.spec\..*)$/i.test(norm)) {
    return `path conflicts with a protected file: ${p}`;
  }
  return null;
}

/** Parse and validate a Builder response (untrusted model output). */
export function parseBuilderOutput(raw: string): ParseResult<BuilderOutput> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = BuilderSchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
    };
  }
  const files: ShimFile[] = [];
  const seen = new Set<string>();
  for (const f of parsed.data.shim.files) {
    const pathError = validateShimPath(f.path);
    if (pathError) return { ok: false, error: pathError };
    const norm = normalizePath(f.path);
    if (seen.has(norm)) return { ok: false, error: `duplicate shim file path: ${norm}` };
    seen.add(norm);
    if (f.content.length > 80_000) return { ok: false, error: `shim file too large: ${norm}` };
    files.push({ path: norm, content: f.content });
  }
  const entry = normalizePath(parsed.data.shim.entry);
  if (!seen.has(entry)) {
    return { ok: false, error: `shim.entry "${entry}" must be one of shim.files paths (${[...seen].join(", ")})` };
  }
  return {
    ok: true,
    value: {
      shim: { entry, files },
      edits: [],
      rationale: parsed.data.rationale ?? "",
      knownGaps: parsed.data.knownGaps ?? [],
    },
  };
}

const BreakerEnvelopeSchema = z
  .object({
    hypothesis: z.string().optional(),
    cases: z.array(z.unknown()),
    done: z.boolean().optional(),
  })
  .strict();

/** Parse and validate a Breaker response (untrusted model output). */
export function parseBreakerOutput(raw: string, allowedSymbols: Set<string>): ParseResult<BreakerBatchOutput> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: `invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  const env = BreakerEnvelopeSchema.safeParse(json);
  if (!env.success) {
    return {
      ok: false,
      error: env.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
    };
  }
  if (env.data.cases.length > 80) {
    return { ok: false, error: `too many cases in one batch (${env.data.cases.length}; max 80)` };
  }
  const validated = validateCases(env.data.cases);
  if (!validated.ok) {
    return { ok: false, error: validated.errors.join("; ") };
  }
  const cases: CaseSpec[] = [];
  const errors: string[] = [];
  validated.cases.forEach((c, i) => {
    if (!allowedSymbols.has(c.symbol)) {
      errors.push(`case[${i}]: unknown symbol "${c.symbol}" (allowed: ${[...allowedSymbols].join(", ")})`);
      return;
    }
    cases.push(c);
  });
  if (errors.length) return { ok: false, error: errors.slice(0, 10).join("; ") };
  return {
    ok: true,
    value: { hypothesis: env.data.hypothesis ?? "", cases, done: env.data.done ?? false },
  };
}
