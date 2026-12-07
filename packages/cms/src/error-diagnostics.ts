import { defineDiagnostics } from "nostics"

export const cmsErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/content/diagnostics",
  codes: {
    CONTENT_B0001: {
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
      fix: "In the file that the message names, set `store` to an object literal with options that the message accepts, such as `store: { repo: \"owner/name\" }`.",
    },
    CONTENT_B0002: {
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
      fix: "Set the `vitehub()` setting or the `store` option that the message names, such as `vitehub({ database: true })` or `store: { database: \"default\" }`.",
    },
  },
})
