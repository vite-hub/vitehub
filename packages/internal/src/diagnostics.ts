/** Callers supply the message at runtime. The catalog keeps the fix so the docs can read it without running the code. */
export function diagnosticMessage({ message }: { message?: unknown }) {
  return message === undefined ? "" : String(message)
}

export function withFix(fix: string) {
  return { why: diagnosticMessage, fix }
}
