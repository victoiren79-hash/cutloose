/** Stable, typed error codes used across Cutloose. Never catch silently. */
export type CutlooseErrorCode =
  | "USAGE"
  | "CONFIG_INVALID"
  | "REPO_INVALID"
  | "REPO_NOT_GIT"
  | "UNSUPPORTED_PACKAGE_MANAGER"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_ELIGIBLE"
  | "BASELINE_FAILED"
  | "BASELINE_UNSTABLE"
  | "SANDBOX_FAILED"
  | "SANDBOX_TIMEOUT"
  | "WATCH_FAILED"
  | "WATCH_NO_USAGE"
  | "CONTRACT_INVALID"
  | "ORACLE_FAILED"
  | "AGENT_FAILED"
  | "AGENT_INVALID_OUTPUT"
  | "AGENT_BUDGET_EXCEEDED"
  | "BUDGET_EXHAUSTED"
  | "GATE_FAILED"
  | "SHIP_FAILED"
  | "SHIP_NOT_CONFIGURED"
  | "APPROVAL_REQUIRED"
  | "TRIAL_NOT_FOUND"
  | "TRIAL_NOT_APPROVABLE"
  | "TRIAL_ALREADY_RUNNING"
  | "CANCELLED"
  | "REPLAY_FAILED"
  | "PROOF_INVALID"
  | "INTERNAL";

export class CutlooseError extends Error {
  readonly code: CutlooseErrorCode;
  readonly phase?: string;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(
    code: CutlooseErrorCode,
    message: string,
    opts: { phase?: string; retryable?: boolean; details?: unknown; cause?: unknown } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "CutlooseError";
    this.code = code;
    this.phase = opts.phase;
    this.retryable = opts.retryable ?? false;
    this.details = opts.details;
  }
}

export function isCutlooseError(e: unknown): e is CutlooseError {
  return e instanceof CutlooseError;
}

/** Simple exponential backoff with jitter for transient infrastructure errors. */
export function backoffMs(attempt: number, base = 250, cap = 4000): number {
  const exp = Math.min(cap, base * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(Math.random() * 0.3 * exp);
  return exp + jitter;
}
