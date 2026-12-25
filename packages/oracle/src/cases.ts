import { z } from "zod";
import {
  canonicalJson,
  serializeValue,
  sha256Ref,
  type Canon,
  type CaseSpec,
  type Outcome,
  type ValueSpec,
} from "@cutloose/core";

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export const GetterSpecSchema = z.object({
  key: z.string(),
  throwMessage: z.string().optional(),
  value: z.lazy(() => ValueSpecSchema).optional(),
});

export const ValueSpecSchema: z.ZodType<ValueSpec> = z.lazy(() =>
  z.discriminatedUnion("k", [
    z.object({ k: z.literal("undefined") }),
    z.object({ k: z.literal("null") }),
    z.object({ k: z.literal("boolean"), v: z.boolean() }),
    z.object({ k: z.literal("number"), v: z.string() }),
    z.object({ k: z.literal("string"), v: z.string() }),
    z.object({ k: z.literal("bigint"), v: z.string().regex(/^-?\d+$/) }),
    z.object({
      k: z.literal("array"),
      items: z.array(z.union([z.lazy(() => ValueSpecSchema), z.object({ k: z.literal("hole") })])),
    }),
    z.object({
      k: z.literal("object"),
      entries: z.array(z.tuple([z.string(), z.lazy(() => ValueSpecSchema)])),
      proto: z.enum(["plain", "null"]).optional(),
      coerceValueOf: z.lazy(() => ValueSpecSchema).optional(),
      coerceToString: z.lazy(() => ValueSpecSchema).optional(),
      getters: z.array(GetterSpecSchema).optional(),
      frozen: z.boolean().optional(),
    }),
    z.object({ k: z.literal("date"), v: z.string() }),
    z.object({ k: z.literal("regexp"), source: z.string(), flags: z.string() }),
    z.object({
      k: z.literal("map"),
      entries: z.array(z.tuple([z.lazy(() => ValueSpecSchema), z.lazy(() => ValueSpecSchema)])),
    }),
    z.object({ k: z.literal("set"), values: z.array(z.lazy(() => ValueSpecSchema)) }),
    z.object({ k: z.literal("typedarray"), kind: z.string(), values: z.array(z.number()) }),
    z.object({ k: z.literal("buffer"), base64: z.string() }),
    z.object({ k: z.literal("symbol"), description: z.string().optional() }),
    z.object({
      k: z.literal("function"),
      name: z.string().optional(),
      returns: z.lazy(() => ValueSpecSchema).optional(),
      throws: z.boolean().optional(),
    }),
    z.object({ k: z.literal("error"), name: z.string(), message: z.string() }),
  ]),
) as z.ZodType<ValueSpec>;

export const CaseSpecSchema: z.ZodType<CaseSpec> = z.object({
  symbol: z.string().min(1),
  args: z.array(ValueSpecSchema),
  note: z.string().optional(),
});

const CaseSpecStrictSchema = z
  .object({
    symbol: z.string().min(1),
    args: z.array(z.unknown()),
    note: z.string().optional(),
  })
  .strict();

/** Validate an untrusted (agent-generated) case batch. Returns errors without throwing. */
export function validateCases(raw: unknown): { ok: true; cases: CaseSpec[] } | { ok: false; errors: string[] } {
  if (!Array.isArray(raw)) return { ok: false, errors: ["cases must be an array"] };
  const cases: CaseSpec[] = [];
  const errors: string[] = [];
  raw.forEach((item, i) => {
    const shape = CaseSpecStrictSchema.safeParse(item);
    if (!shape.success) {
      errors.push(`case[${i}]: ${shape.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`);
      return;
    }
    const parsed = CaseSpecSchema.safeParse(item);
    if (!parsed.success) {
      errors.push(`case[${i}]: ${parsed.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ")}`);
      return;
    }
    cases.push(parsed.data);
  });
  return errors.length ? { ok: false, errors: errors.slice(0, 20) } : { ok: true, cases };
}

export * from "./valuespec.js";
