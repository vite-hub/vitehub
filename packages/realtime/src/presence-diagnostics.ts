import { defineErrors } from "@vite-hub/runtime"

export const realtimeInvalidUserCode = {
  REALTIME_INVALID_USER: {
    why: "The realtime identity needs a user `id` that is a non-empty string of at most 256 characters.",
    fix: "Return a user with an `id` from the Auth session or from `authorize()`.",
  },
} as const

export const realtimePresenceDiagnostics = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/realtime/diagnostics",
  codes: realtimeInvalidUserCode,
})
