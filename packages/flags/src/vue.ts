/**
 * Flags in Vue. `useFlags()` returns a reactive record of the `public: true` flags; other flags never reach the browser.
 * In Nuxt, the ViteHub plugin provides one state per request: it reads the flags of the visitor during server
 * rendering, or of an anonymous visitor on a route that a cache can share, and the browser then reads them again after
 * hydration, after sign-in and sign-out, and after `setFlagChoice()`. Without a provided state, the browser reads the
 * flags route on first use, and server rendering gets an empty record, so no user's values leak into shared HTML.
 */
import { getCurrentInstance, inject, reactive, readonly } from "vue"

import type { InjectionKey } from "vue"
import type { FlagName, FlagValue, RegisteredFlags } from "./types.ts"

/** The `public: true` flags of `server/flags.ts`. A value is `undefined` until the browser reads it. */
export type PublicFlagValues = { readonly [K in keyof RegisteredFlags as RegisteredFlags[K] extends { public: true } ? K : never]?: FlagValue<RegisteredFlags[K]> }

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
  choose: (name: string, value: boolean | string | null) => Promise<void>
}

export interface CreateFlagsStateOptions {
  /** The flags route, such as `/_vitehub/flags`. */
  url: string
  initial?: { values: Record<string, boolean | string>, personal: boolean }
  fetch?: (input: string, init?: RequestInit) => Promise<Response>
}

/** The key of the provided state. The ViteHub Nuxt plugin provides it. */
export const flagsStateKey: InjectionKey<FlagsState> = Symbol.for("vitehub.flags.state")

async function readPayload(response: Response): Promise<FlagsPayload> {
  const body: unknown = await response.json()
  if (!response.ok) throw new Error(`[vitehub] The flags route answered ${response.status}: ${JSON.stringify(body)}`)
  // SAFETY: the flags route answers this shape for a 2xx status.
  return body as FlagsPayload
}

/** A reactive flags state that reads `url`. */
export function createFlagsState(options: CreateFlagsStateOptions): FlagsState {
  const request = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const values = reactive<Record<string, boolean | string>>({ ...options.initial?.values })
  let started = 0
  const latest = async (send: () => Promise<Response>) => {
    const ticket = ++started
    const payload = await readPayload(await send())
    if (ticket === started) apply(payload)
  }
  const apply = (payload: FlagsPayload) => {
    for (const key of Object.keys(values)) if (!Object.hasOwn(payload.flags, key)) Reflect.deleteProperty(values, key)
    Object.assign(values, payload.flags)
    state.personal = true
  }
  const state: FlagsState = reactive({
    values,
    personal: options.initial?.personal ?? false,
    refresh: () => latest(() => request(options.url, { credentials: "same-origin", headers: { accept: "application/json" } })),
    choose: (name, value) => latest(() => request(`${options.url}/${encodeURIComponent(name)}`, {
      body: JSON.stringify({ value }),
      credentials: "same-origin",
      headers: { "accept": "application/json", "content-type": "application/json" },
      method: "PUT",
    })),
  })
  if ("window" in globalThis) browserState = state
  return state
}

let browserState: FlagsState | undefined

function currentState(): FlagsState | undefined {
  const provided = getCurrentInstance() ? inject(flagsStateKey, undefined) : undefined
  if (provided) return provided
  if (!("window" in globalThis)) return undefined
  if (!browserState) {
    browserState = createFlagsState({ url: "/_vitehub/flags" })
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

/** Read the flags again, such as after the app's own route called `setFlagChoice()` on the server. */
export async function refreshFlags(): Promise<void> {
  await currentState()?.refresh()
}

/** Store the visitor's own choice for a flag with `userChoice: true`, then read the flags again. `null` clears it. */
export async function setFlagChoice<N extends FlagName>(name: N, value: FlagValue<RegisteredFlags[N]> | null): Promise<void> {
  await currentState()?.choose(name, value)
}
