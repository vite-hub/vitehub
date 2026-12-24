/**
 * Flags in Vue. `useFlags()` returns a reactive record of the `public: true` flags; other flags never reach the browser.
 * In Nuxt, the ViteHub plugin provides one state per request: it reads the flags of the visitor during server
 * rendering, or of an anonymous visitor on a route that a cache can share, and the browser then reads them again after
 * hydration, after sign-in and sign-out, and after `setFlagChoice()`. Without a provided state, the browser reads the
 * flags route on first use, and server rendering gets an empty record, so no user's values leak into shared HTML.
 */
import { toResultError } from "@vite-hub/runtime"
import { Diagnostic } from "nostics"
import { getCurrentInstance, inject, reactive, readonly } from "vue"

import { flagsErrors } from "./errors.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { InjectionKey } from "vue"
import type { FlagValue, PublicChoiceFlagName, RegisteredFlags } from "./types.ts"

/** The `public: true` flags of `server/flags.ts`. A value is `undefined` until the browser reads it. */
export type PublicFlagValues = string extends keyof RegisteredFlags
  ? Readonly<Record<string, boolean | string | undefined>>
  : { readonly [K in keyof RegisteredFlags as RegisteredFlags[K] extends { public: true } ? K : never]?: FlagValue<RegisteredFlags[K]> }

/** What the flags route answers. */
export interface FlagsPayload {
  flags: Record<string, boolean | string>
  signedIn: boolean
}

/** The flags of one app instance. */
export interface FlagsState {
  readonly values: Record<string, boolean | string>
  /** The values belong to the visitor. `false` after server rendering of a route that a cache can share. */
  personal: boolean
  refresh: () => Promise<void>
  /** The signed-in user changed: drop the values of the previous user, ignore its pending requests, and read again. */
  switchUser: () => Promise<void>
  choose: <V extends boolean | string | null>(name: string, value: V) => Promise<Result<{ flag: string, value: V }>>
}

export interface CreateFlagsStateOptions {
  /** The flags route, such as `/_vitehub/flags`. */
  url: string
  initial?: { values: Record<string, boolean | string>, personal: boolean }
  fetch?: (input: string, init?: RequestInit) => Promise<Response>
}

/** The key of the provided state. The ViteHub Nuxt plugin provides it. */
export const flagsStateKey: InjectionKey<FlagsState> = Symbol.for("vitehub.flags.state")

function routeError(status: number, body: unknown): ResultError | undefined {
  const field = (key: string) => {
    const value: unknown = typeof body === "object" && body !== null ? Reflect.get(body, key) : undefined
    return typeof value === "string" ? value : undefined
  }
  const code = field("code")
  const why = field("why")
  if (!code?.startsWith("FLAGS_") || why === undefined) return undefined
  const error = toResultError(new Diagnostic({ code, why, fix: field("fix"), docs: field("docs") }))
  Object.defineProperty(error, "status", { configurable: true, enumerable: false, value: status })
  return error
}

async function readPayload(response: Response): Promise<FlagsPayload | ResultError> {
  const body: unknown = await response.json()
  if (response.ok) {
    // SAFETY: the flags route answers this shape for a 2xx status.
    return body as FlagsPayload
  }
  return routeError(response.status, body) ?? flagsErrors.FLAGS_REQUEST_FAILED({ cause: new Error(`[vitehub] The flags route answered ${response.status}: ${JSON.stringify(body)}`) })
}

/** A reactive flags state that reads `url`. */
export function createFlagsState(options: CreateFlagsStateOptions): FlagsState {
  const request = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const values = reactive<Record<string, boolean | string>>({ ...options.initial?.values })
  let started = 0
  let applied = 0
  let previousUserThrough = 0
  let completedChoices = 0
  const latest = async (send: () => Promise<Response>, kind: "choice" | "refresh" | "read"): Promise<ResultError | boolean> => {
    const ticket = ++started
    const choicesAtStart = completedChoices
    let payload: FlagsPayload | ResultError
    try {
      payload = await readPayload(await send())
    }
    catch (cause) {
      payload = flagsErrors.FLAGS_REQUEST_FAILED({ cause })
    }
    if (payload instanceof Error) {
      if (kind === "refresh") reset(ticket)
      return payload
    }
    if (ticket <= previousUserThrough) return true
    const overlapsCompletedChoice = completedChoices !== choicesAtStart
    if (kind === "choice") completedChoices++
    if (ticket <= applied) return kind !== "choice"
    if (overlapsCompletedChoice) return false
    applied = ticket
    apply(payload)
    return true
  }
  const apply = (payload: FlagsPayload) => {
    for (const key of Object.keys(values)) if (!Object.hasOwn(payload.flags, key)) Reflect.deleteProperty(values, key)
    Object.assign(values, payload.flags)
    state.personal = true
  }
  const reset = (ticket = started) => {
    if (ticket < applied) return
    applied = ticket
    for (const key of Object.keys(values)) Reflect.deleteProperty(values, key)
    state.personal = false
  }
  const read = async (kind: "read" | "refresh" = "read") => {
    let result: ResultError | boolean
    do {
      result = await latest(() => request(options.url, { credentials: "same-origin", headers: { accept: "application/json" } }), kind)
    } while (result === false)
    return result
  }
  const refresh = async (kind: "read" | "refresh") => {
    const result = await read(kind)
    if (result instanceof Error) throw result
  }
  const state: FlagsState = reactive({
    values,
    personal: options.initial?.personal ?? false,
    refresh: () => refresh("read"),
    async switchUser() {
      previousUserThrough = started
      reset()
      await state.refresh()
    },
    async choose(name, value) {
      const result = await latest(() => request(`${options.url}/${encodeURIComponent(name)}`, {
        body: JSON.stringify({ value }),
        credentials: "same-origin",
        headers: { "accept": "application/json", "content-type": "application/json" },
        method: "PUT",
      }), "choice")
      if (result === false) {
        const error = await read()
        if (error instanceof Error) console.error(error)
      }
      return result instanceof Error ? [result, undefined] : [undefined, { flag: name, value }]
    },
  })
  explicitRefreshes.set(state, () => refresh("refresh"))
  if ("window" in globalThis) browserState = state
  return state
}

declare const __VITEHUB_APP_BASE_URL__: string | undefined

let browserState: FlagsState | undefined
const explicitRefreshes = new WeakMap<FlagsState, () => Promise<void>>()

function currentState(): FlagsState | undefined {
  const provided = getCurrentInstance() ? inject(flagsStateKey, undefined) : undefined
  if (provided) return provided
  if (!("window" in globalThis)) return undefined
  if (!browserState) {
    const base = typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? "/" : __VITEHUB_APP_BASE_URL__
    browserState = createFlagsState({ url: `${base.replace(/\/+$/, "")}/_vitehub/flags` })
    void browserState.refresh().catch((error: unknown) => console.error(error))
  }
  return browserState
}

const empty = readonly(reactive({}))

/** The `public: true` flags of the visitor, as a reactive record. */
export function useFlags(): PublicFlagValues {
  const state = currentState()
  // SAFETY: the flags route sends only `public: true` flags, each with a value of its flag.
  return (state ? readonly(state.values) : empty) as PublicFlagValues
}

/**
 * Read the flags again, such as after sign-out or after the app's own route called `setFlagChoice()` on the server.
 * When the read fails, the record is empty until a later read, so the values of a previous user do not stay.
 */
export async function refreshFlags(): Promise<void> {
  const state = currentState()
  if (state) await (explicitRefreshes.get(state)?.() ?? state.refresh())
}

/**
 * Store the visitor's own choice for a flag with `public: true` and `userChoice: true`, then read the flags again.
 * `null` clears it. It returns `[error, data]` with the codes of the server's `setFlagChoice()`.
 */
export async function setFlagChoice<N extends PublicChoiceFlagName>(name: N, value: FlagValue<RegisteredFlags[N]> | null): Promise<Result<{ flag: N, value: FlagValue<RegisteredFlags[N]> | null }>> {
  const state = currentState()
  if (!state) return [flagsErrors.FLAGS_NOT_INSTALLED(), undefined]
  const [error] = await state.choose(name, value)
  return error ? [error, undefined] : [undefined, { flag: name, value }]
}
