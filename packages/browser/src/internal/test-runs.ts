import type { ViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

/** One `useBrowser(name).run()` call that the app made while test mode was on. */
export interface BrowserTestRun {
  browser: string
  input: unknown
}

/**
 * The Browser backend of the current test: the runs, and the stand-in `run` functions that `hub.setBrowser()` set.
 * `vite-hub/test` creates the same shape under the same key.
 */
export interface BrowserTestBackend {
  runs: BrowserTestRun[]
  scripts: Map<string, (input: unknown) => unknown>
}

export function browserTestBackend(test: ViteHubTestMode): BrowserTestBackend {
  return test.backend("browser", (): BrowserTestBackend => ({ runs: [], scripts: new Map() }))
}
