import { defineDiagnostics } from "nostics"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const sourceClientErrorDiagnosticCodes = {
  SOURCE_R0001: {
    ...dynamicError,
    fix: "Check that only the Collection route of `defineCollectionHandler()` answers at `/api/<name>`, with no other route or proxy there, and that the client and the server use the same `@vite-hub/source` version.",
  },
  SOURCE_R0002: {
    ...dynamicError,
    fix: "Check that only the Collection route of `defineCollectionHandler()` answers at `/api/<name>`, with no other route or proxy there, and that the client and the server use the same `@vite-hub/source` version.",
  },
  SOURCE_R0003: {
    ...dynamicError,
    fix: "Make the Collection return a different `nextCursor` on each page, such as a `cursor()` that returns the id of the last item.",
  },
  SOURCE_R0026: {
    ...dynamicError,
    fix: "Sign in before you read this Collection, or change its `authorize` callback so that it allows this user.",
  },
  SOURCE_R0034: {
    why: ({ endpoint, status }: { endpoint: string, status: number }) => `[vitehub] Collection request to ${endpoint} failed with status ${status}.`,
    fix: "Check the Collection route and server logs for this HTTP status, correct the request or server error, then refresh the Collection.",
  },
} as const

export const sourceClientErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/source/diagnostics",
  codes: sourceClientErrorDiagnosticCodes,
})
