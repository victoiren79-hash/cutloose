import { existsSync, readFileSync } from "node:fs";
import { backoffMs, extractJsonObject } from "@cutloose/core";
import type { PolicyConfig } from "@cutloose/core";

export type ProviderKind = "openai-compatible" | "anthropic" | "ollama" | "none";

export interface ResolvedProviderConfig {
  kind: ProviderKind;
  baseUrl?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  builderModel: string;
  breakerModel: string;
  /** Human-readable explanation of how this provider was chosen. */
  reason: string;
  /** Estimated USD per million tokens, if configured. */
  priceInPerMTok?: number;
  priceOutPerMTok?: number;
}

export interface ModelRequest {
  system: string;
  user: string;
  /** Request JSON output (provider-specific mechanism). */
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface ModelResponse {
  text: string;
  model: string;
  tokensIn?: number;
  tokensOut?: number;
  durationMs: number;
}

export interface ModelProvider {
  id: string;
  kind: ProviderKind;
  model: string;
  complete(req: ModelRequest): Promise<ModelResponse>;
}

/** Minimal .env loader (does not override existing environment variables). */
export function loadDotEnv(file: string): void {
  if (!existsSync(file)) return;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
}

function envInt(name: string, env: NodeJS.ProcessEnv): number | undefined {
  const v = env[name];
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function defaultModelFor(kind: ProviderKind, keyEnv: string | undefined, env: NodeJS.ProcessEnv): string {
  if (kind === "anthropic") return env.CUTLOOSE_BUILDER_MODEL ?? "claude-sonnet-4-5";
  if (kind === "ollama") return env.CUTLOOSE_BUILDER_MODEL ?? "llama3.1";
  switch (keyEnv) {
    case "GROQ_API_KEY":
      return env.CUTLOOSE_BUILDER_MODEL ?? "llama-3.3-70b-versatile";
    case "NEBIUS_API_KEY":
      return env.CUTLOOSE_BUILDER_MODEL ?? env.NEBIUS_MODEL ?? "meta-llama/Llama-3.3-70B-Instruct";
    case "OPENROUTER_API_KEY":
      return env.CUTLOOSE_BUILDER_MODEL ?? "openai/gpt-4o-mini";
    case "DEEPSEEK_API_KEY":
      return env.CUTLOOSE_BUILDER_MODEL ?? "deepseek-chat";
    default:
      return env.CUTLOOSE_BUILDER_MODEL ?? "gpt-4o-mini";
  }
}

/** Resolve provider settings from policy + environment. Never reads keys from config files. */
export function resolveProviderConfig(config: PolicyConfig, env: NodeJS.ProcessEnv = process.env): ResolvedProviderConfig {
  const configured = config.models.provider;
  const baseUrlCfg = config.models.baseUrl;
  const builderCfg = config.models.builder && config.models.builder !== "default" ? config.models.builder : undefined;
  const breakerCfg = config.models.breaker && config.models.breaker !== "default" ? config.models.breaker : undefined;
  const priceInPerMTok = envInt("CUTLOOSE_PRICE_IN_PER_MTOK", env);
  const priceOutPerMTok = envInt("CUTLOOSE_PRICE_OUT_PER_MTOK", env);

  const make = (
    kind: ProviderKind,
    baseUrl: string | undefined,
    apiKey: string | undefined,
    apiKeyEnv: string | undefined,
    reason: string,
  ): ResolvedProviderConfig => {
    const builderModel = builderCfg ?? defaultModelFor(kind, apiKeyEnv, env);
    const breakerModel = breakerCfg ?? env.CUTLOOSE_BREAKER_MODEL ?? builderModel;
    return {
      kind,
      baseUrl,
      apiKey,
      apiKeyEnv,
      builderModel,
      breakerModel,
      reason,
      ...(priceInPerMTok !== undefined ? { priceInPerMTok } : {}),
      ...(priceOutPerMTok !== undefined ? { priceOutPerMTok } : {}),
    };
  };

  // Explicit Ollama
  if (configured === "ollama" || (!configured && env.OLLAMA_BASE_URL && !env.CUTLOOSE_MODEL_API_KEY)) {
    return make("ollama", baseUrlCfg ?? env.CUTLOOSE_MODEL_BASE_URL ?? env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434", undefined, undefined, "ollama configured");
  }

  // Explicit Anthropic
  if (configured === "anthropic" || (!configured && env.ANTHROPIC_API_KEY && !env.CUTLOOSE_MODEL_API_KEY)) {
    const key = env.ANTHROPIC_API_KEY;
    if (key) return make("anthropic", baseUrlCfg ?? env.CUTLOOSE_MODEL_BASE_URL ?? "https://api.anthropic.com", key, "ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY found");
    return make("none", undefined, undefined, undefined, "anthropic selected but ANTHROPIC_API_KEY is not set");
  }

  // OpenAI-compatible family
  const candidates: Array<{ keyEnv: string; baseUrl: string }> = [
    { keyEnv: "CUTLOOSE_MODEL_API_KEY", baseUrl: env.CUTLOOSE_MODEL_BASE_URL ?? baseUrlCfg ?? "https://api.openai.com/v1" },
    { keyEnv: "OPENAI_API_KEY", baseUrl: "https://api.openai.com/v1" },
    { keyEnv: "GROQ_API_KEY", baseUrl: "https://api.groq.com/openai/v1" },
    { keyEnv: "NEBIUS_API_KEY", baseUrl: env.NEBIUS_BASE_URL ?? "https://api.studio.nebius.ai/v1" },
    { keyEnv: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api/v1" },
    { keyEnv: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com/v1" },
  ];
  if (configured === "openai-compatible" || !configured) {
    const customEnv = config.models.apiKeyEnv && env[config.models.apiKeyEnv] ? config.models.apiKeyEnv : undefined;
    if (customEnv) {
      return make("openai-compatible", baseUrlCfg ?? env.CUTLOOSE_MODEL_BASE_URL ?? "https://api.openai.com/v1", env[customEnv], customEnv, `${customEnv} found (policy apiKeyEnv)`);
    }
    for (const c of candidates) {
      const key = env[c.keyEnv];
      if (key) {
        const baseUrl = baseUrlCfg && c.keyEnv === "CUTLOOSE_MODEL_API_KEY" ? baseUrlCfg : c.baseUrl;
        return make("openai-compatible", baseUrl, key, c.keyEnv, `${c.keyEnv} found`);
      }
    }
  }

  return make("none", undefined, undefined, undefined, "no model provider configured (set CUTLOOSE_MODEL_API_KEY / OPENAI_API_KEY / GROQ_API_KEY / ANTHROPIC_API_KEY or configure ollama)");
}

export function estimateCost(cfg: ResolvedProviderConfig, tokensIn?: number, tokensOut?: number): number | undefined {
  if (cfg.priceInPerMTok === undefined && cfg.priceOutPerMTok === undefined) return undefined;
  const inCost = ((tokensIn ?? 0) * (cfg.priceInPerMTok ?? 0)) / 1_000_000;
  const outCost = ((tokensOut ?? 0) * (cfg.priceOutPerMTok ?? 0)) / 1_000_000;
  return Number((inCost + outCost).toFixed(6));
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, outerSignal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  outerSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onAbort);
  }
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: { timeoutMs?: number; maxRetries?: number; signal?: AbortSignal } = {},
): Promise<{ ok: boolean; status: number; json: unknown; text: string }> {
  const maxRetries = opts.maxRetries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchWithTimeout(
        url,
        { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) },
        opts.timeoutMs ?? 120_000,
        opts.signal,
      );
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      if (res.ok) return { ok: true, status: res.status, json, text };
      // Retry only transient statuses.
      if (res.status === 429 || res.status === 408 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, backoffMs(attempt + 1, 600, 6000)));
          continue;
        }
      }
      return { ok: false, status: res.status, json, text };
    } catch (e) {
      lastErr = e;
      if (opsSignalAborted(opts.signal)) throw new Error("model request aborted");
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, backoffMs(attempt + 1, 600, 6000)));
        continue;
      }
      throw e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function opsSignalAborted(signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted);
}

class OpenAICompatibleProvider implements ModelProvider {
  readonly id: string;
  readonly kind: ProviderKind = "openai-compatible";
  constructor(
    private cfg: ResolvedProviderConfig,
    readonly model: string,
  ) {
    this.id = `openai-compatible:${model}`;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    const base = (this.cfg.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    const messages = [
      { role: "system", content: req.system },
      { role: "user", content: req.user },
    ];
    const body: Record<string, unknown> = { model: this.model, messages, temperature: req.temperature ?? 0.2, max_tokens: req.maxTokens ?? 8000 };
    if (req.json) body.response_format = { type: "json_object" };
    let res = await postJson(url, { authorization: `Bearer ${this.cfg.apiKey ?? ""}` }, body, { signal: req.signal });
    // Some compatible servers reject response_format; retry once without it.
    if (!res.ok && req.json && res.status >= 400 && res.status < 500 && /response_format|json_object/i.test(res.text)) {
      const { response_format: _rf, ...rest } = body;
      res = await postJson(url, { authorization: `Bearer ${this.cfg.apiKey ?? ""}` }, rest, { signal: req.signal });
    }
    if (!res.ok) throw new Error(`model request failed (HTTP ${res.status}): ${res.text.slice(0, 500)}`);
    const json = res.json as {
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      model?: string;
    };
    const content = json.choices?.[0]?.message?.content;
    let text = "";
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) text = content.map((c) => c.text ?? "").join("");
    if (!text) throw new Error("model response contained no text");
    return {
      text,
      model: json.model ?? this.model,
      tokensIn: json.usage?.prompt_tokens,
      tokensOut: json.usage?.completion_tokens,
      durationMs: Date.now() - started,
    };
  }
}

class AnthropicProvider implements ModelProvider {
  readonly id: string;
  readonly kind: ProviderKind = "anthropic";
  constructor(
    private cfg: ResolvedProviderConfig,
    readonly model: string,
  ) {
    this.id = `anthropic:${model}`;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    const base = (this.cfg.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
    const url = base.endsWith("/v1/messages") ? base : `${base}/v1/messages`;
    const res = await postJson(
      url,
      { "x-api-key": this.cfg.apiKey ?? "", "anthropic-version": "2023-06-01" },
      {
        model: this.model,
        max_tokens: req.maxTokens ?? 8000,
        temperature: req.temperature ?? 0.2,
        system: req.system,
        messages: [{ role: "user", content: req.user }],
      },
      { signal: req.signal },
    );
    if (!res.ok) throw new Error(`model request failed (HTTP ${res.status}): ${res.text.slice(0, 500)}`);
    const json = res.json as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
      model?: string;
    };
    const text = (json.content ?? []).map((c) => c.text ?? "").join("");
    if (!text) throw new Error("model response contained no text");
    return {
      text,
      model: json.model ?? this.model,
      tokensIn: json.usage?.input_tokens,
      tokensOut: json.usage?.output_tokens,
      durationMs: Date.now() - started,
    };
  }
}

class OllamaProvider implements ModelProvider {
  readonly id: string;
  readonly kind: ProviderKind = "ollama";
  constructor(
    private cfg: ResolvedProviderConfig,
    readonly model: string,
  ) {
    this.id = `ollama:${model}`;
  }

  async complete(req: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    const base = (this.cfg.baseUrl ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
    const url = base.endsWith("/api/chat") ? base : `${base}/api/chat`;
    const res = await postJson(
      url,
      {},
      {
        model: this.model,
        stream: false,
        ...(req.json ? { format: "json" } : {}),
        options: { temperature: req.temperature ?? 0.2, num_ctx: 8192 },
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
      },
      { signal: req.signal },
    );
    if (!res.ok) throw new Error(`model request failed (HTTP ${res.status}): ${res.text.slice(0, 500)}`);
    const json = res.json as {
      message?: { content?: string };
      prompt_eval_count?: number;
      eval_count?: number;
      model?: string;
    };
    const text = json.message?.content ?? "";
    if (!text) throw new Error("model response contained no text");
    return {
      text,
      model: json.model ?? this.model,
      tokensIn: json.prompt_eval_count,
      tokensOut: json.eval_count,
      durationMs: Date.now() - started,
    };
  }
}

export function createProvider(cfg: ResolvedProviderConfig, role: "builder" | "breaker"): ModelProvider | null {
  if (cfg.kind === "none") return null;
  const model = role === "builder" ? cfg.builderModel : cfg.breakerModel;
  if (cfg.kind === "openai-compatible") return new OpenAICompatibleProvider(cfg, model);
  if (cfg.kind === "anthropic") return new AnthropicProvider(cfg, model);
  return new OllamaProvider(cfg, model);
}

export interface StructuredResult<T> {
  ok: boolean;
  value?: T;
  raw: string;
  error?: string;
  attempts: number;
}

/**
 * Call a model and validate its JSON output against a parser. One bounded
 * repair retry is made with the validation error attached.
 */
export async function completeStructured<T>(
  provider: ModelProvider,
  req: ModelRequest,
  parse: (raw: string) => { ok: true; value: T } | { ok: false; error: string },
  opts: { maxRepairRetries?: number } = {},
): Promise<StructuredResult<T> & { tokensIn: number; tokensOut: number; durationMs: number }> {
  const maxRetries = opts.maxRepairRetries ?? 1;
  let tokensIn = 0;
  let tokensOut = 0;
  let durationMs = 0;
  let lastRaw = "";
  let lastError = "";
  let user = req.user;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let res: ModelResponse;
    try {
      res = await provider.complete({ ...req, user, json: req.json ?? true });
    } catch (e) {
      return {
        ok: false,
        raw: lastRaw,
        error: e instanceof Error ? e.message : String(e),
        attempts: attempt + 1,
        tokensIn,
        tokensOut,
        durationMs,
      };
    }
    tokensIn += res.tokensIn ?? 0;
    tokensOut += res.tokensOut ?? 0;
    durationMs += res.durationMs;
    lastRaw = res.text;
    const extracted = extractJsonObject(res.text) ?? res.text;
    const parsed = parse(extracted);
    if (parsed.ok) {
      return { ok: true, value: parsed.value, raw: res.text, attempts: attempt + 1, tokensIn, tokensOut, durationMs };
    }
    lastError = parsed.error;
    user = `${req.user}\n\n---\nYour previous response was rejected by the output validator:\n${parsed.error}\nReturn ONLY a corrected JSON object matching the required schema.`;
  }
  return { ok: false, raw: lastRaw, error: lastError, attempts: maxRetries + 1, tokensIn, tokensOut, durationMs };
}
