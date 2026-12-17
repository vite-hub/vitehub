import { consoleDiagnostic, consoleDiagnosticAction, isConsoleDiagnosticCode, type ConsoleDiagnosticAction, type ConsoleDiagnosticCode } from "../diagnostics"
import { ConsoleRequestError } from "./request"

/** A failure as the Console shows it: what happened, how to repair it, and the next step. */
export interface ConsoleProblem {
  /** The next step. `retry` appears only when a retry can succeed. */
  action: ConsoleDiagnosticAction
  code: string
  docs?: string
  fix?: string
  status?: number
  why: string
}

const configurationCodes = new Set(["CONNECTIONS_AUTH_REQUIRED", "ENV_BRIDGE_UNTRUSTED"])

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined

function fromCode(code: ConsoleDiagnosticCode, message?: string): ConsoleProblem {
  const diagnostic = consoleDiagnostic(code, message)
  return { action: consoleDiagnosticAction(code), code, docs: diagnostic.docs, fix: diagnostic.fix, why: diagnostic.message }
}

function statusAction(status: number, code: string, docs: string | undefined): ConsoleDiagnosticAction {
  if (status === 401) return "sign-in"
  if ((status === 408 || status === 429 || status === 500 || (status >= 502 && status <= 504)) && !configurationCodes.has(code)) return "retry"
  return docs ? "docs" : "reload"
}

function requestProblem(error: ConsoleRequestError): ConsoleProblem {
  if (isConsoleDiagnosticCode(error.code)) {
    const problem = fromCode(error.code, error.message)
    return { ...problem, fix: error.fix ?? problem.fix, status: error.status }
  }
  if (error.code === "WHOCALLS_UNKNOWN_OPERATION") {
    const missing = fromCode("CONSOLE_FEATURE_DISABLED")
    return { action: "docs", code: error.code, docs: error.docs ?? missing.docs, fix: error.fix ?? missing.fix, status: error.status, why: error.message }
  }
  return {
    action: statusAction(error.status, error.code, error.docs),
    code: error.code,
    docs: error.docs,
    fix: error.fix,
    status: error.status,
    why: error.message,
  }
}

/**
 * Turns a thrown value into the problem that a Console state shows. Returns `undefined` for no error.
 * A Console code uses its catalog action. Another code uses its status: `401` asks to sign in, a transient status
 * offers a retry, and other failures link the docs. An operation the app does not serve keeps the app's fix and
 * links the docs of a feature that is off. A server that did not answer while `online` is `false` is `CONSOLE_OFFLINE`.
 */
export function consoleProblem(error: unknown, context: { online?: boolean } = {}): ConsoleProblem | undefined {
  if (error === undefined || error === null || error === false) return undefined
  if (error instanceof ConsoleRequestError) return requestProblem(error)
  if (error instanceof Error && Reflect.get(error, "code") === "CONSOLE_UNAVAILABLE") return fromCode(context.online === false ? "CONSOLE_OFFLINE" : "CONSOLE_UNAVAILABLE")
  if (error instanceof Error) {
    const code = text(Reflect.get(error, "code"))
    if (code && isConsoleDiagnosticCode(code)) return fromCode(code, error.message)
    const docs = text(Reflect.get(error, "docs"))
    const fallback = fromCode("CONSOLE_REQUEST_FAILED")
    return {
      action: "docs",
      code: code ?? fallback.code,
      docs: docs ?? fallback.docs,
      fix: text(Reflect.get(error, "fix")) ?? fallback.fix,
      why: error.message || fallback.why,
    }
  }
  return fromCode("CONSOLE_REQUEST_FAILED")
}
