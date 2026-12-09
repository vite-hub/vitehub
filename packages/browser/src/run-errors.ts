import { defineErrors } from "@vite-hub/runtime"

import type { ErrorCatalog } from "@vite-hub/runtime"

/** Why `claim()` refused a Browser Session ref. */
export type BrowserSessionRefReason = "audience" | "expired" | "unknown"

/** Why Browser is off in this build or on this host, and how to turn it on. */
export type BrowserUnavailableData = {
  fix: string
  host?: string
  reason: string
}

type BrowserDefinitionNotFoundData = {
  emptyTestRegistry?: boolean
  name: string
}

type BrowserRunErrorCodes = {
  BROWSER_CONTENT_FAILED: { fix: string, status: number, why: (data: { action?: string, status?: number }) => string }
  BROWSER_DEFINITION_NOT_FOUND: { fix: (data: BrowserDefinitionNotFoundData) => string, status: number, why: (data: BrowserDefinitionNotFoundData) => string }
  BROWSER_RUN_FAILED: { fix: string, why: (data: { name?: string }) => string }
  BROWSER_SESSION_FAILED: { fix: string, status: number, why: (data: { operation: string }) => string }
  BROWSER_SESSION_REF_INVALID: { data: (data: { reason: BrowserSessionRefReason }) => { reason: BrowserSessionRefReason }, fix: string, status: number, why: (data: { reason: BrowserSessionRefReason }) => string }
  BROWSER_SESSION_STATE: { data: (data: { action: string, state: string }) => { action: string, state: string }, fix: string, status: number, why: (data: { action: string, state: string }) => string }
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
      why: ({ name }: BrowserDefinitionNotFoundData) => `No Browser Definition is named ${JSON.stringify(name)}.`,
      fix: ({ emptyTestRegistry, name }: BrowserDefinitionNotFoundData) => emptyTestRegistry
        ? `The test sees no Browser Definitions, because Node did not load the ViteHub test loader. Start Node with \`node --import vite-hub/test/register --test\`, or set a stand-in with \`hub.setBrowser(${JSON.stringify(name)}, input => result)\` from \`vite-hub/test\`.`
        : "Add `server/browsers/<name>.ts` that default-exports `defineBrowser()`, or pass a name that `vitehub inspect definitions --kind browser` lists.",
      status: 404,
    },
    BROWSER_RUN_FAILED: {
      why: ({ name }: { name?: string }) => name === undefined ? "The Browser Definition failed." : `Browser Definition ${JSON.stringify(name)} failed.`,
      fix: "Read `error.cause` for the handler or Browser Run error. A provider error or page step timeout has the code `BROWSER_PROVIDER_ERROR`. If the browser controller exceeds its attachment deadline, the code is `BROWSER_ATTACH_TIMEOUT`. A missing binding has the code `BROWSER_BINDING_MISSING`.",
    },
    BROWSER_SESSION_FAILED: {
      why: ({ operation }: { operation: string }) => `The Browser could not ${operation}.`,
      fix: "Read `error.cause` on the server for the driver or input error, then check the Browser driver and the options of the call.",
      status: 502,
    },
    BROWSER_SESSION_REF_INVALID: {
      why: ({ reason }: { reason: BrowserSessionRefReason }) => reason === "audience"
        ? "The Browser Session ref has another audience."
        : reason === "expired" ? "The Browser Session ref expired." : "No Browser Session has this ref, or another process claimed it.",
      fix: "Claim the ref once, before `expiresAt`, with the `audience` that `session.handoff()` used.",
      data: ({ reason }: { reason: BrowserSessionRefReason }) => ({ reason }),
      status: 410,
    },
    BROWSER_SESSION_STATE: {
      why: ({ action, state }: { action: string, state: string }) => `Cannot ${action} a Browser Session while it is ${state}.`,
      fix: "Read `session.inspect().state`. Release the controller before `handoff()` or `close()`, and open a new session after `close()`.",
      data: ({ action, state }: { action: string, state: string }) => ({ action, state }),
      status: 409,
    },
    BROWSER_UNAVAILABLE: {
      why: ({ host, reason }: BrowserUnavailableData) => `Browser is not available${host ? ` on the ${host} host` : ""}. ${reason}`,
      fix: ({ fix }: BrowserUnavailableData) => fix || "Turn on Browser for this build and give the host a Browser driver. See https://vitehub.dev/docs/browser/hosts#builds-without-browser.",
      data: ({ fix, host, reason }: BrowserUnavailableData) => ({ fix, ...(host ? { host } : {}), reason }),
      status: 503,
    },
  },
})

/** Why `useBrowser(name).run()` returned an error. */
export type BrowserRunErrorCode = "BROWSER_DEFINITION_NOT_FOUND" | "BROWSER_RUN_FAILED" | "BROWSER_UNAVAILABLE"
