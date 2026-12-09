import browserRegistry from "#vitehub/browser/registry"
import availability from "#vitehub/browser/availability"

import { getViteHubErrorShape, isRuntimeDiagnostic } from "@vite-hub/runtime"
import { browserRunErrors } from "./run-errors.ts"
import { browserUnavailableError } from "./availability.ts"
import { missingProvider } from "./internal/host-provider.ts"
import { browserHandle, readBrowserContent } from "./actions.ts"
import { runDefinition } from "./internal/definition-run.ts"
import { resolveConfiguredClient } from "./internal/configured-client.ts"
import { assertBrowserExtensions } from "./internal/extensions.ts"
import { isRecord } from "@vite-hub/internal/object"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { browserTestBackend } from "./internal/test-runs.ts"
import type { BrowserTestBackend } from "./internal/test-runs.ts"

import type {
  BrowserClient,
  BrowserController,
  BrowserDefinition,
  BrowserDefinitionHandle,
  BrowserHandle,
} from "./types.ts"
import type { CDPClient } from "./controllers/cdp.ts"
import type { PlaywrightBrowserConnection } from "./internal/connections.ts"
import type {
  BrowserDefinitionInputArgs,
  BrowserDefinitionName,
  BrowserDefinitionOutput,
  BrowserRegistryDefinition,
} from "./registry-types.ts"
import type { BrowserRunErrorCode } from "./run-errors.ts"
import type { Result, ResultError } from "@vite-hub/runtime"
import type { ViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"

function isBrowserDefinition(value: unknown): value is BrowserDefinition {
  return isRecord(value) && Object.hasOwn(value, "run") && typeof value.run === "function"
}

function readBrowserDefinition(name: string, loaded: unknown): BrowserDefinition {
  const definition = loaded
    && (typeof loaded === "object" || typeof loaded === "function")
    && "default" in loaded
    && loaded.default
    ? loaded.default
    : loaded
  if (!isBrowserDefinition(definition)) {
    throw browserErrorDiagnostics.BROWSER_R0009({ message: `[vitehub:browser] Browser Definition ${JSON.stringify(name)} must default-export defineBrowser().` })
  }
  return definition
}

const browserDefinitionKeys: ReadonlySet<string> = new Set(["extensions", "network", "run", "userAgent", "viewport"])

function invalidDefinition(reason: string) {
  return browserErrorDiagnostics.BROWSER_DEFINITION_INVALID({ reason })
}

function isViewportSize(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 10_000
}

/**
 * Defines a Browser task from one object: `defineBrowser({ run, viewport, userAgent, network, extensions })`. `run`
 * receives `(input, { browser })`. The other options apply to each page that `browser.open()` opens.
 */
export function defineBrowser<TInput = unknown, TResult = unknown>(definition: BrowserDefinition<TInput, TResult>): BrowserDefinition<TInput, TResult> {
  if (!isRecord(definition)) throw invalidDefinition("`defineBrowser()` expects one object with `run`.")
  if (Object.hasOwn(definition, "handler")) throw invalidDefinition("`handler` is now `run`. Rename it.")
  const unknownKey = Object.keys(definition).find(key => !browserDefinitionKeys.has(key))
  if (unknownKey) throw invalidDefinition(`\`defineBrowser()\` does not support the "${unknownKey}" option.`)
  if (!Object.hasOwn(definition, "run") || typeof definition.run !== "function") {
    throw invalidDefinition("`defineBrowser()` needs a `run` function.")
  }
  const { extensions, network, viewport, userAgent } = definition
  if (viewport !== undefined && !(isRecord(viewport) && isViewportSize(viewport.width) && isViewportSize(viewport.height))) {
    throw invalidDefinition("`viewport` must have an integer `width` and `height` from 1 to 10000.")
  }
  if (userAgent !== undefined && (typeof userAgent !== "string" || !userAgent.trim())) {
    throw invalidDefinition("`userAgent` must be a non-empty string.")
  }
  if (network !== undefined && network !== "any" && network !== "public" && !isPublicNetwork(network)) {
    throw invalidDefinition("`network` must be `\"public\"`, `\"any\"`, or `{ access: \"public\", enforce: \"connections\" | \"requests\" }`.")
  }
  if (extensions !== undefined) assertBrowserExtensions(extensions)
  return definition
}

function isPublicNetwork(value: unknown): boolean {
  if (!isRecord(value) || value.access !== "public") return false
  if (Object.keys(value).some(key => key !== "access" && key !== "enforce")) return false
  return value.enforce === undefined || value.enforce === "connections" || value.enforce === "requests"
}

interface BrowserDefinitionRuntimeOptions {
  client?: BrowserClient<PlaywrightBrowserConnection>
  controller?: BrowserController<CDPClient, PlaywrightBrowserConnection>
}

export async function executeBrowserDefinition<TInput, TResult>(
  definition: BrowserDefinition<TInput, TResult>,
  input: TInput,
  { client, controller }: BrowserDefinitionRuntimeOptions = {},
): Promise<TResult> {
  return await runDefinition(definition, input, {
    get capabilities() { return browserHandle.capabilities },
    client: client ? async () => client : resolveConfiguredClient,
    content: readBrowserContent,
    ...(controller ? { controller } : {}),
  })
}

function snapshotTestInput(input: unknown): unknown {
  try {
    return structuredClone(input)
  }
  catch {
    return input
  }
}

async function runTestBrowserDefinition(test: ViteHubTestMode, name: string, input: unknown): Promise<Result<unknown, BrowserRunErrorCode>> {
  const { runs, scripts } = browserTestBackend(test)
  runs.push({ browser: name, input: snapshotTestInput(input) })
  const run = scripts.get(name)
  if (!run) {
    return [browserRunErrors.BROWSER_UNAVAILABLE({
      reason: "Tests start no Chromium.",
      fix: `Set the result of this Definition in the test with \`hub.setBrowser(${JSON.stringify(name)}, input => result)\` from \`vite-hub/test\`.`,
    }), undefined]
  }
  try {
    return [undefined, await run(input)]
  }
  catch (cause) {
    return [browserRunErrors.BROWSER_RUN_FAILED({ name, cause }), undefined]
  }
}

async function runBrowserDefinition(name: string, input?: unknown): Promise<Result<unknown, BrowserRunErrorCode>> {
  const test = getViteHubTestMode()
  if (!test && !availability.available) return unavailableResult(browserUnavailableError())
  const entry = Object.hasOwn(browserRegistry, name) ? browserRegistry[name] : undefined
  if (test && (entry || test.peek<BrowserTestBackend>("browser")?.scripts.has(name))) return await runTestBrowserDefinition(test, name, input)
  if (!entry) return [browserRunErrors.BROWSER_DEFINITION_NOT_FOUND({ name, emptyTestRegistry: Boolean(test) && Object.keys(browserRegistry).length === 0 }), undefined]

  let loaded: unknown
  try {
    loaded = typeof entry === "function" ? await entry() : entry
  }
  catch (cause) {
    return [browserRunErrors.BROWSER_RUN_FAILED({ name, cause }), undefined]
  }

  try {
    return [undefined, await executeBrowserDefinition(readBrowserDefinition(name, loaded), input)]
  }
  catch (error) {
    const setup = browserRunErrors.BROWSER_SESSION_FAILED.is(error) ? error.cause : error
    if (getViteHubErrorShape(setup)?.code === "BROWSER_UNAVAILABLE") return unavailableResult(setup)
    if (isRuntimeDiagnostic(setup) && setup.code === "BROWSER_CDP_URL_REQUIRED") {
      const { host, reason, fix } = missingProvider()
      return [browserRunErrors.BROWSER_UNAVAILABLE({ ...(host ? { host } : {}), reason, fix, cause: setup }), undefined]
    }
    return [browserRunErrors.BROWSER_RUN_FAILED({ name, cause: error }), undefined]
  }
}

/**
 * The Browser of this build. Each action loads one page and returns `[error, data]`: bytes for `screenshot` and `pdf`,
 * text for `content` and `markdown`, and JSON data for the others. An action that `capabilities.actions` lacks, such as
 * `json` off Cloudflare, returns `BROWSER_OPERATION_UNSUPPORTED`. A failure returns `BROWSER_CONTENT_FAILED` with the
 * driver error in `error.cause`.
 *
 * With a name, the handle also runs the Browser Definition in `server/browsers/<name>.ts`:
 *
 * ```ts
 * const [error, html] = await useBrowser("render-page").run({ url })
 * const [shotError, png] = await useBrowser().screenshot("https://example.com")
 * ```
 */
export function useBrowser(): BrowserHandle
export function useBrowser<const TName extends BrowserDefinitionName>(name: TName): BrowserDefinitionHandle<
  BrowserDefinitionInputArgs<BrowserRegistryDefinition<TName>>,
  BrowserDefinitionOutput<BrowserRegistryDefinition<TName>>
>
export function useBrowser<TName extends string>(name: string extends TName ? TName : never): BrowserDefinitionHandle
export function useBrowser(name?: string): BrowserHandle | BrowserDefinitionHandle {
  if (name === undefined) return browserHandle
  return Object.freeze({
    ...actionsOf(browserHandle),
    get capabilities() {
      return browserHandle.capabilities
    },
    name,
    run: (input?: unknown) => runBrowserDefinition(name, input),
  })
}

function actionsOf(handle: BrowserHandle): Omit<BrowserHandle, "capabilities"> {
  return {
    accessibilityTree: input => handle.accessibilityTree(input),
    content: input => handle.content(input),
    json: input => handle.json(input),
    links: input => handle.links(input),
    markdown: input => handle.markdown(input),
    pdf: input => handle.pdf(input),
    scrape: input => handle.scrape(input),
    screenshot: input => handle.screenshot(input),
    snapshot: input => handle.snapshot(input),
  }
}

function unavailableResult(error: unknown): [ResultError<"BROWSER_UNAVAILABLE">, undefined] {
  const details = getViteHubErrorShape(error)?.details
  const read = (key: string) => isRecord(details) && typeof details[key] === "string" ? details[key] : undefined
  const host = read("host")
  return [browserRunErrors.BROWSER_UNAVAILABLE({ ...(host ? { host } : {}), reason: read("reason") ?? "", fix: read("fix") ?? "", cause: error }), undefined]
}
