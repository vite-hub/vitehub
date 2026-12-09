import type { RenameRow } from "./types.ts"

export const rateLimitRenames: readonly RenameRow[] = [
  { kind: "removed-export", module: "rate-limit", name: "CheckRateLimitErrorCode", fix: "Use `RateLimitErrorCode`: `RATE_LIMIT_LIMITED` or `RATE_LIMIT_UNAVAILABLE`." },
  { kind: "removed-export", module: "rate-limit", name: "RateLimitPeekResult", fix: "`limiter.peek()` returns `[error, counter]`. Use `RateLimitCounter` for the counter." },
  { kind: "removed-export", module: "rate-limit", name: "RateLimitResetResult", fix: "`limiter.reset()` returns `[error, undefined]`. `error.code` is `RATE_LIMIT_OPERATION_UNSUPPORTED` or `RATE_LIMIT_UNAVAILABLE`." },
  { kind: "removed-export", module: "rate-limit", name: "RateLimitRefundResult", fix: "`decision.refund()` returns `[error, undefined]`. `error.code` is `RATE_LIMIT_OPERATION_UNSUPPORTED` or `RATE_LIMIT_UNAVAILABLE`." },
  { kind: "renamed-error-code", module: "rate-limit", from: "RATE_LIMIT_R0009", to: ["RATE_LIMIT_UNAVAILABLE"] },
  { kind: "renamed-error-code", module: "rate-limit", from: "RATE_LIMIT_R0013", to: ["RATE_LIMIT_UNAVAILABLE"] },
  { kind: "tuple-result", module: "rate-limit", use: "checkRateLimit" },
  { kind: "tuple-result", module: "rate-limit", use: "useRateLimit", receiver: "", methods: ["check", "peek", "reset"] },
]
