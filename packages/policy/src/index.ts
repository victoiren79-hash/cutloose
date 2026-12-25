import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { parse as yamlParse, stringify as toYaml } from "yaml";
import {
  canonicalJson,
  CutlooseError,
  sha256Ref,
  type Budgets,
  type PolicyConfig,
  type PolicySnapshot,
  type Reason,
} from "@cutloose/core";

const PositiveInt = z.number().int().positive();
const NonNegative = z.number().nonnegative();

/** YAML schema for `.cutloose.yml` (mirrors CUTLOOSE.md §11.18). */
export const RawPolicySchema = z
  .object({
    version: z.literal(1).default(1),
    scope: z
      .object({
        ecosystems: z.array(z.string()).default(["npm"]),
        languages: z.array(z.string()).default(["javascript", "typescript"]),
        maxUsedExports: PositiveInt.default(5),
        requireBaselineTests: z.boolean().default(true),
        allowImpurePackages: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    eligibility: z
      .object({
        allow: z.array(z.string()).default([]),
        deny: z.array(z.string()).default([]),
        minBaselineTests: NonNegative.default(1),
      })
      .strict()
      .prefault({}),
    budgets: z
      .object({
        wallClockSeconds: PositiveInt.max(7200).default(1200),
        maxRepairRounds: PositiveInt.max(10).default(3),
        maxBreakerInputsPerRound: PositiveInt.max(5000).default(300),
        maxBreakerInputsTotal: PositiveInt.max(20000).default(1000),
        maxCostUsd: NonNegative.max(100).default(5),
        maxCandidateFiles: PositiveInt.max(20).default(4),
        maxCandidateLoc: PositiveInt.max(2000).default(400),
        maxBreakerRounds: PositiveInt.max(10).default(3),
      })
      .strict()
      .prefault({}),
    verification: z
      .object({
        mutationScoreThreshold: z.number().min(0).max(1).default(0.8),
        similarityThreshold: z.number().min(0).max(1).default(0.2),
        strictErrorMessages: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    approval: z
      .object({
        requireHuman: z.literal(true).default(true),
        autoMerge: z.literal(false).default(false),
      })
      .strict()
      .prefault({}),
    shipping: z
      .object({
        branchPrefix: z.string().default("cutloose/"),
        includeProofInRepo: z.boolean().default(true),
        addPermanentTests: z.boolean().default(true),
      })
      .strict()
      .prefault({}),
    commands: z
      .object({
        test: z.string().optional(),
        typecheck: z.string().optional(),
        build: z.string().optional(),
      })
      .strict()
      .prefault({}),
    models: z
      .object({
        provider: z.enum(["auto", "openai-compatible", "anthropic", "ollama"]).optional(),
        builder: z.string().optional(),
        breaker: z.string().optional(),
        baseUrl: z.string().optional(),
        apiKeyEnv: z.string().optional(),
      })
      .strict()
      .prefault({}),
  })
  .strict();

export type RawPolicy = z.infer<typeof RawPolicySchema>;

function toBudgets(raw: RawPolicy["budgets"]): Budgets {
  return {
    wallClockSec: raw.wallClockSeconds,
    maxRepairRounds: raw.maxRepairRounds,
    maxBreakerInputsPerRound: raw.maxBreakerInputsPerRound,
    maxBreakerInputsTotal: raw.maxBreakerInputsTotal,
    maxCostUsd: raw.maxCostUsd,
    maxCandidateFiles: raw.maxCandidateFiles,
    maxCandidateLoc: raw.maxCandidateLoc,
    maxBreakerRounds: raw.maxBreakerRounds,
  };
}

function toPolicyConfig(raw: RawPolicy): PolicyConfig {
  return {
    version: 1,
    scope: raw.scope,
    eligibility: raw.eligibility,
    budgets: toBudgets(raw.budgets),
    verification: raw.verification,
    approval: { requireHuman: true, autoMerge: false },
    shipping: raw.shipping,
    commands: raw.commands,
    models: raw.models,
  };
}

export function defaultPolicy(): PolicyConfig {
  return toPolicyConfig(RawPolicySchema.parse({}));
}

export interface PolicyParseResult {
  ok: boolean;
  config: PolicyConfig;
  errors: string[];
}

/** Parse a raw YAML/JSON object into a validated policy config with defaults applied. */
export function parsePolicyObject(raw: unknown): PolicyParseResult {
  const parsed = RawPolicySchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      config: defaultPolicy(),
      errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    };
  }
  return { ok: true, config: toPolicyConfig(parsed.data), errors: [] };
}

export function parsePolicyYaml(text: string): PolicyParseResult {
  let raw: unknown;
  try {
    raw = yamlParse(text);
  } catch (e) {
    return { ok: false, config: defaultPolicy(), errors: [`YAML parse error: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (raw === null || raw === undefined) raw = {};
  return parsePolicyObject(raw);
}

/** Serialize a PolicyConfig back to `.cutloose.yml` text (used by `cutloose init`). */
export function policyToYaml(config: PolicyConfig): string {
  const raw: RawPolicy = {
    version: 1,
    scope: config.scope,
    eligibility: config.eligibility,
    budgets: {
      wallClockSeconds: config.budgets.wallClockSec,
      maxRepairRounds: config.budgets.maxRepairRounds,
      maxBreakerInputsPerRound: config.budgets.maxBreakerInputsPerRound,
      maxBreakerInputsTotal: config.budgets.maxBreakerInputsTotal,
      maxCostUsd: config.budgets.maxCostUsd,
      maxCandidateFiles: config.budgets.maxCandidateFiles,
      maxCandidateLoc: config.budgets.maxCandidateLoc,
      maxBreakerRounds: config.budgets.maxBreakerRounds,
    },
    verification: config.verification,
    approval: { requireHuman: true, autoMerge: false },
    shipping: config.shipping,
    commands: Object.fromEntries(Object.entries(config.commands).filter(([, v]) => v !== undefined)) as PolicyConfig["commands"],
    models: Object.fromEntries(Object.entries(config.models).filter(([, v]) => v !== undefined)) as RawPolicy["models"],
  };
  const header = [
    "# Cutloose policy — validated against CUTLOOSE.md §11.18",
    "# Human approval is always required and auto-merge is always off.",
    "",
  ].join("\n");
  return header + toYaml(raw);
}

export function policySnapshot(config: PolicyConfig, loadedFrom?: string): PolicySnapshot {
  // Strip undefined fields so hashes are stable across parse/serialize round-trips.
  const clean = JSON.parse(JSON.stringify(config)) as PolicyConfig;
  const snapshot: PolicySnapshot = { config: clean, hash: sha256Ref(canonicalJson(clean)) };
  if (loadedFrom) snapshot.loadedFrom = loadedFrom;
  return snapshot;
}

export interface LoadedPolicy {
  config: PolicyConfig;
  snapshot: PolicySnapshot;
  loadedFrom?: string;
  errors: string[];
}

/** Load policy from `.cutloose.yml` in the repo (or an explicit path), falling back to defaults. */
export function loadPolicy(repoPath: string, explicitPath?: string): LoadedPolicy {
  const candidates = explicitPath
    ? [resolve(explicitPath)]
    : [".cutloose.yml", ".cutloose.yaml", "cutloose.yml"].map((f) => join(resolve(repoPath), f));
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    const config = defaultPolicy();
    return { config, snapshot: policySnapshot(config), errors: [] };
  }
  const text = readFileSync(found, "utf8");
  const parsed = parsePolicyYaml(text);
  if (!parsed.ok) {
    throw new CutlooseError("CONFIG_INVALID", `Invalid policy file ${found}: ${parsed.errors.join("; ")}`);
  }
  return { config: parsed.config, snapshot: policySnapshot(parsed.config, found), loadedFrom: found, errors: [] };
}

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

export interface EligibilityInput {
  packageName: string;
  version: string;
  dependencyType: "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies";
  usedExportCount: number;
  callsites: number;
  dynamicAccessCount: number;
  sideEffectSignals: string[];
  nondeterminismSignals: string[];
  baselineTestCount: number;
  usageCaptured: boolean;
  packageSourceLoc: number;
  hasNativeAddon: boolean;
  deprecated: boolean;
  valuePackagesRemoved: number;
  supportedRuntime: boolean;
  ecosystem: string;
}

export interface EligibilityDecision {
  eligibility: "ELIGIBLE" | "REFUSED";
  blockingReasons: Reason[];
  passReasons: Reason[];
}

/**
 * Deterministic eligibility rules (CUTLOOSE.md §13.3).
 * Refusal is a feature: every refusal carries an explicit, checkable reason code.
 */
export function evaluateEligibility(input: EligibilityInput, config: PolicyConfig): EligibilityDecision {
  const blocking: Reason[] = [];
  const pass: Reason[] = [];
  const { scope, eligibility } = config;

  if (!scope.ecosystems.includes(input.ecosystem)) {
    blocking.push({ code: "R_UNSUPPORTED_ECOSYSTEM", message: `Ecosystem "${input.ecosystem}" is not supported.` });
  } else {
    pass.push({ code: "OK_ECOSYSTEM", message: "npm package in a JavaScript/TypeScript repository." });
  }

  if (input.dependencyType === "peerDependencies") {
    blocking.push({
      code: "R_UNSUPPORTED_PACKAGE",
      message: "Peer dependencies define a contract for consumers and are out of scope.",
    });
  }
  if (input.hasNativeAddon) {
    blocking.push({
      code: "R_UNSUPPORTED_PACKAGE",
      message: "Package ships native addons (binding.gyp / .node binaries); out of scope.",
    });
  }

  if (!input.supportedRuntime) {
    blocking.push({ code: "R_UNSUPPORTED_RUNTIME", message: "Repository runtime or package manager is not supported." });
  }

  if (eligibility.deny.includes(input.packageName)) {
    blocking.push({ code: "R_POLICY_DENIED", message: "Package is on the deny list in .cutloose.yml." });
  }
  if (eligibility.allow.length > 0 && !eligibility.allow.includes(input.packageName)) {
    blocking.push({ code: "R_POLICY_DENIED", message: "Allow list is configured and does not include this package." });
  }

  if (input.usedExportCount === 0 || input.callsites === 0) {
    blocking.push({ code: "R_NOT_USED", message: "No static import or usage of this package was found in repository sources." });
  } else if (input.usedExportCount > scope.maxUsedExports) {
    blocking.push({
      code: "R_SURFACE_TOO_LARGE",
      message: `Uses ${input.usedExportCount} exports; policy allows at most ${scope.maxUsedExports}.`,
    });
  } else {
    pass.push({
      code: "OK_SURFACE",
      message: `${input.usedExportCount} used export${input.usedExportCount === 1 ? "" : "s"} (≤ ${scope.maxUsedExports}) across ${input.callsites} call site${input.callsites === 1 ? "" : "s"}.`,
    });
  }

  if (input.dynamicAccessCount > 0) {
    blocking.push({
      code: "R_DYNAMIC_ACCESS",
      message: `${input.dynamicAccessCount} dynamic/namespace access pattern${input.dynamicAccessCount === 1 ? "" : "s"} prevent a reliable behavioral contract.`,
    });
  } else if (input.callsites > 0) {
    pass.push({ code: "OK_STATIC_ACCESS", message: "All usages are static, analyzable imports." });
  }

  if (input.sideEffectSignals.length > 0 && !scope.allowImpurePackages) {
    blocking.push({
      code: "R_SIDE_EFFECT",
      message: `Package shows side-effect signals: ${input.sideEffectSignals.slice(0, 4).join(", ")}.`,
    });
  } else {
    pass.push({ code: "OK_PURITY", message: "No network, filesystem, environment or timer usage found in package source." });
  }

  if (input.nondeterminismSignals.length > 0) {
    blocking.push({
      code: "R_NONDETERMINISTIC",
      message: `Package depends on ambient time/randomness/locale: ${input.nondeterminismSignals.slice(0, 4).join(", ")}.`,
    });
  }

  if (scope.requireBaselineTests) {
    if (input.baselineTestCount === 0) {
      blocking.push({ code: "R_NO_BASELINE_TESTS", message: "No baseline tests exist; behavior cannot be witnessed from real usage." });
    } else if (!input.usageCaptured) {
      blocking.push({
        code: "R_NO_BASELINE_TESTS",
        message: "Baseline tests exist but the usage recorder did not observe any call to this package.",
      });
    } else {
      pass.push({
        code: "OK_TESTS",
        message: `Usage is witnessed by ${input.baselineTestCount} baseline test${input.baselineTestCount === 1 ? "" : "s"}.`,
      });
    }
  }

  if (input.packageSourceLoc > 1200) {
    blocking.push({
      code: "R_LIKELY_TOO_LARGE",
      message: `Package source is ${input.packageSourceLoc} LOC; replacement likely exceeds the ${config.budgets.maxCandidateLoc} LOC cap.`,
    });
  }

  if (input.valuePackagesRemoved < 1) {
    blocking.push({ code: "R_NO_VALUE", message: "Removing this package yields no measurable reduction in third-party code." });
  } else {
    pass.push({ code: "OK_VALUE", message: "Removal deletes at least one direct third-party package." });
  }

  return {
    eligibility: blocking.length === 0 ? "ELIGIBLE" : "REFUSED",
    blockingReasons: blocking,
    passReasons: pass,
  };
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

export interface RankInput {
  name: string;
  eligible: boolean;
  usedExportCount: number;
  callsites: number;
  transitiveRemoved: number;
  installScriptsRemoved: number;
  packageTreeBytes: number;
  packageSourceLoc: number;
  riskSignals: string[];
  deprecated: boolean;
  hasLicense: boolean;
}

export interface RankResult {
  score: number;
  reasons: string[];
}

/**
 * Deterministic ranking tuple (§13.4): risk, value, verification confidence, effort.
 * Every score is explainable through `reasons`.
 */
export function rankCandidate(input: RankInput): RankResult {
  const reasons: string[] = [];
  let risk = 0;
  if (input.installScriptsRemoved > 0) {
    risk += 3 * input.installScriptsRemoved;
    reasons.push(`install scripts: ${input.installScriptsRemoved}`);
  }
  if (input.transitiveRemoved > 0) {
    risk += Math.min(6, input.transitiveRemoved);
    reasons.push(`transitive deps: ${input.transitiveRemoved}`);
  }
  if (input.deprecated) {
    risk += 2;
    reasons.push("deprecated");
  }
  if (!input.hasLicense) {
    risk += 1;
    reasons.push("no license metadata");
  }
  for (const s of input.riskSignals) {
    if (s === "single-maintainer") risk += 1;
  }

  const value = 1 + input.transitiveRemoved * 2 + input.installScriptsRemoved * 3 + Math.min(5, input.packageTreeBytes / (1024 * 1024));
  if (input.transitiveRemoved > 0) reasons.push(`−${input.transitiveRemoved} transitive packages`);
  if (input.installScriptsRemoved > 0) reasons.push(`−${input.installScriptsRemoved} install script${input.installScriptsRemoved === 1 ? "" : "s"}`);
  if (input.packageTreeBytes > 0) reasons.push(`${Math.max(1, Math.round(input.packageTreeBytes / 1024))} kB removed`);

  const confidence = Math.max(0, 5 - input.usedExportCount) + Math.min(10, input.callsites) * 0.1;
  reasons.push(`${input.usedExportCount} used export${input.usedExportCount === 1 ? "" : "s"} · ${input.callsites} call site${input.callsites === 1 ? "" : "s"}`);

  const effort = Math.min(1000, input.packageSourceLoc) / 100;
  if (input.packageSourceLoc > 0) reasons.push(`~${input.packageSourceLoc} LOC to replace`);

  const score = Math.round((risk * 2 + value * 1.5 + confidence - effort * 0.5) * 100) / 100;
  return { score, reasons };
}

export function sortCandidates<T extends { eligibility: string; score: number; name: string }>(candidates: T[]): T[] {
  return [...candidates].sort((a, b) => {
    const ae = a.eligibility === "ELIGIBLE" ? 1 : 0;
    const be = b.eligibility === "ELIGIBLE" ? 1 : 0;
    if (ae !== be) return be - ae;
    if (a.score !== b.score) return b.score - a.score;
    return a.name.localeCompare(b.name);
  });
}
