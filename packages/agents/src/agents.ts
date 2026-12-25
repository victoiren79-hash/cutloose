import {
  canonicalJson,
  sha256Ref,
  type AgentCallRecord,
  type BreakerBatchOutput,
  type BuilderOutput,
} from "@cutloose/core";
import { completeStructured, estimateCost, type ModelProvider, type ResolvedProviderConfig } from "./provider.js";
import {
  PROMPT_VERSIONS,
  buildBreakerMessages,
  buildBuilderMessages,
  type BreakerPromptInput,
  type BuilderPromptInput,
} from "./prompts.js";
import { parseBreakerOutput, parseBuilderOutput } from "./schemas.js";

export interface BuilderAgentResult {
  ok: boolean;
  output?: BuilderOutput;
  error?: string;
  raw?: string;
  call: AgentCallRecord;
}

export interface BreakerAgentResult {
  ok: boolean;
  output?: BreakerBatchOutput;
  error?: string;
  raw?: string;
  call: AgentCallRecord;
}

export interface AgentCallArgs<P> {
  provider: ModelProvider;
  resolved: ResolvedProviderConfig;
  input: P;
  attempt: number;
  maxTokens?: number;
}

/** Run the Builder agent: prompt -> structured JSON -> validated BuilderOutput. */
export async function runBuilderAgent(args: AgentCallArgs<BuilderPromptInput>): Promise<BuilderAgentResult> {
  const { provider, resolved, input } = args;
  const messages = buildBuilderMessages(input);
  const promptHash = sha256Ref(canonicalJson(messages));
  const structured = await completeStructured(
    provider,
    { system: messages.system, user: messages.user, maxTokens: args.maxTokens ?? 8000, temperature: 0.1 },
    parseBuilderOutput,
  );
  const costUsd = estimateCost(resolved, structured.tokensIn, structured.tokensOut);
  const call: AgentCallRecord = {
    agent: "builder",
    model: provider.model,
    promptHash,
    schemaVersion: PROMPT_VERSIONS.schema,
    tokensIn: structured.tokensIn,
    tokensOut: structured.tokensOut,
    ...(costUsd !== undefined ? { costUsd } : {}),
    durationMs: structured.durationMs,
    attempt: args.attempt,
    ok: structured.ok,
    ...(structured.ok ? {} : { error: structured.error }),
  };
  return structured.ok
    ? { ok: true, output: structured.value, raw: structured.raw, call }
    : { ok: false, error: structured.error, raw: structured.raw, call };
}

/** Run the Breaker agent: prompt -> structured JSON -> validated adversarial case batch. */
export async function runBreakerAgent(args: AgentCallArgs<BreakerPromptInput> & { allowedSymbols: Set<string> }): Promise<BreakerAgentResult> {
  const { provider, resolved, input, allowedSymbols } = args;
  const messages = buildBreakerMessages(input);
  const promptHash = sha256Ref(canonicalJson(messages));
  const structured = await completeStructured(
    provider,
    { system: messages.system, user: messages.user, maxTokens: args.maxTokens ?? 6000, temperature: 0.4 },
    (raw) => parseBreakerOutput(raw, allowedSymbols),
  );
  const costUsd = estimateCost(resolved, structured.tokensIn, structured.tokensOut);
  const call: AgentCallRecord = {
    agent: "breaker",
    model: provider.model,
    promptHash,
    schemaVersion: PROMPT_VERSIONS.schema,
    tokensIn: structured.tokensIn,
    tokensOut: structured.tokensOut,
    ...(costUsd !== undefined ? { costUsd } : {}),
    durationMs: structured.durationMs,
    attempt: args.attempt,
    ok: structured.ok,
    ...(structured.ok ? {} : { error: structured.error }),
  };
  return structured.ok
    ? { ok: true, output: structured.value, raw: structured.raw, call }
    : { ok: false, error: structured.error, raw: structured.raw, call };
}
