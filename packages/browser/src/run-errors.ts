import { defineErrors } from "@vite-hub/runtime"

import type { ErrorCatalog } from "@vite-hub/runtime"

/** Why Browser is off in this build or on this host, and how to turn it on. */
export type BrowserUnavailableData = {
  fix: string
  host?: string
  reason: string
}

type BrowserRunErrorCodes = {
  BROWSER_CONTENT_FAILED: { fix: string, status: number, why: (data: { action?: string, status?: number }) => string }
  BROWSER_DEFINITION_NOT_FOUND: { fix: string, status: number, why: (data: { name: string }) => string }
  BROWSER_RUN_FAILED: { fix: string, why: (data: { name: string }) => string }
  BROWSER_UNAVAILABLE: { data: (data: BrowserUnavailableData) => BrowserUnavailableData, fix: (data: BrowserUnavailableData) => string, status: number, why: (data: BrowserUnavailableData) => string }
}

export const browserRunErrors: ErrorCatalog<BrowserRunErrorCodes> = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/browser/diagnostics",
  codes: {
    // Runtime errors.
    BROWSER_CONTENT_FAILED: {
      why: ({ action = "content", status }: { action?: string, status?: number }) => status === undefined ? `The Browser ${action} request failed.` : `The Browser ${action} request failed with status ${status}.`,
      fix: "Inspect `error.cause` on the server for provider diagnostics or a binding error, then check the Browser configuration and request input.",
      status: 502,
    },
    BROWSER_DEFINITION_NOT_FOUND: {
      why: ({ name }: { name: string }) => `No Browser Definition is named ${JSON.stringify(name)}.`,
      fix: "Add `server/browsers/<name>.ts` that default-exports `defineBrowser()`, or pass a name that `vitehub inspect definitions --kind browser` lists.",
      status: 404,
    },
    BROWSER_RUN_FAILED: {
      why: ({ name }: { name: string }) => `Browser Definition ${JSON.stringify(name)} failed.`,
      fix: "Read `error.cause` for the handler or Browser Run error. A provider error or page step timeout has the code `BROWSER_PROVIDER_ERROR`. If the browser controller exceeds its attachment deadline, the code is `BROWSER_ATTACH_TIMEOUT`. A missing binding has the code `BROWSER_BINDING_MISSING`.",
    },
    BROWSER_UNAVAILABLE: {
      why: ({ host, reason }: BrowserUnavailableData) => `Browser is not available${host ? ` on the ${host} host` : ""}. ${reason}`,
      fix: ({ fix }: BrowserUnavailableData) => fix || "Turn on Browser for this build and give the host a Browser driver. See https://vitehub.dev/docs/browser/hosts#builds-without-browser.",
      data: ({ fix, host, reason }: BrowserUnavailableData) => ({ fix, ...(host ? { host } : {}), reason }),
      status: 503,
    },
  },
})

/** Why `runBrowser()` returned an error. */
export type BrowserRunErrorCode = "BROWSER_DEFINITION_NOT_FOUND" | "BROWSER_RUN_FAILED" | "BROWSER_UNAVAILABLE"
