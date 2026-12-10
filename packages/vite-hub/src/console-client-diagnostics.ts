import { defineDiagnostics } from "nostics"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const consoleBootErrorDefinitions = {
  VITE_HUB_R0041: {
    ...dynamicError,
    fix: "Look up the error code that the app returned and fix that cause in the app. Without a code, read the app logs for the store call that failed.",
  },
  VITE_HUB_R0045: {
    ...dynamicError,
    fix: "Give the Agent a name of 1 to 512 characters without spaces at the start or the end, in its file or folder name under `server/agents/`.",
  },
} as const

export const consoleBootErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/diagnostics",
  codes: consoleBootErrorDefinitions,
})

export const consoleClientErrorDefinitions = {
  VITE_HUB_CONSOLE_AUTH_PLUGIN_MISSING: {
    why: "This page needs a Better Auth plugin that the app has not enabled.",
    fix: "Open an Auth page that the Console lists, or add the Better Auth plugin of this page to the auth configuration of the app and deploy again.",
  },
  VITE_HUB_CONSOLE_INVOCATION_FILES_LIMIT: {
    why: "Use at most ten images.",
    fix: "Attach at most ten images to one message. Send the other images in a second message.",
  },
  VITE_HUB_CONSOLE_JSON_INVALID: {
    why: ({ subject }: { subject: "The payload" | "This value" }) => `${subject} is not valid JSON.`,
    fix: "Correct the JSON in the editor. Put strings and keys in double quotes, and remove a comma after the last item of an object or array.",
  },
  VITE_HUB_CONSOLE_NUMBER_REQUIRED: {
    why: "Enter a number.",
    fix: "Enter a number in the field before you save it.",
  },
  VITE_HUB_R0042: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0043: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0044: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0095: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0096: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0097: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0098: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0101: {
    ...dynamicError,
    fix: "Check that the app runs and answers on its `/_vitehub/rpc` route, then reload the Console page.",
  },
  VITE_HUB_R0102: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0103: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0104: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0106: {
    ...dynamicError,
    fix: "Check that the app runs and answers on its `/_vitehub/rpc` route, then reload the Console page.",
  },
  VITE_HUB_R0107: {
    ...dynamicError,
    fix: "Reload the Workspace view, so that the Console reads the file at the current revision of the Workspace.",
  },
  VITE_HUB_R0108: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
  VITE_HUB_R0109: {
    ...dynamicError,
    fix: "Update `vite-hub` in the app to the version of the Console and deploy the app again, so its Console route answers in the shape that the Console reads.",
  },
} as const

export const consoleClientErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/diagnostics",
  codes: consoleClientErrorDefinitions,
})
