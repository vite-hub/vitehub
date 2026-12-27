/**
 * The server runtime of Flags. The generated Nitro plugin calls `installFlags()` once with the Definition of
 * `server/flags.ts`, the Database, and the Auth user reader. `useFlags()` reads the rules and the user's choices in one
 * query per request and never fails a request: when the Database does not answer, each flag has its default and one
 * error is logged. The install lives in a process slot, because Nuxt dev loads this package two times.
 */
import { registerViteHubUserData } from "@vite-hub/internal/runtime/user-data"

import { createDrizzleFlagsStore, flagsTableNames } from "./database.ts"
import { isFlagsDefinition } from "./define.ts"
import { flagsErrors } from "./errors.ts"
import { evaluateFlag, evaluateFlagValue, isFlagValue, parseCachedFlagRuleJson, parseFlagRule, readUserRoles } from "./evaluate.ts"

import type { Result } from "@vite-hub/runtime"
import type { FlagsDatabase, FlagsSnapshot, FlagsStore } from "./database.ts"
import type { AnyFlag, ChoiceFlagName, FlagExplanation, FlagRule, FlagUser, FlagValue, FlagValues, RegisteredFlags } from "./types.ts"

export type FlagsRequest = Request | { readonly req: Request }

/** What `useFlags()` reads: a Nitro or H3 event or a `Request` with a ViteHub Auth session, or a user for jobs and scripts. */
export type FlagsInput = FlagsRequest | { user: FlagUser | null }

export interface InstallFlagsOptions {
  definition: unknown
  store?: FlagsStore
  useDatabase?: () => FlagsDatabase
  /** The signed-in user of a request. Without it, a request reads the flags of an anonymous visitor. */
  readUser?: (request: FlagsRequest) => Promise<FlagUser | null>
  log?: (message: string, error: unknown) => void
}

interface InstalledFlags {
  flags: Readonly<Record<string, AnyFlag>>
  store: FlagsStore | undefined
  readUser: ((request: FlagsRequest) => Promise<FlagUser | null>) | undefined
  log: (message: string, error: unknown) => void
}

interface UserRead {
  user: FlagUser | null
  error?: ReturnType<typeof flagsErrors.FLAGS_USER_FAILED>
}

interface RequestState {
  installed: InstalledFlags
  user: FlagUser | null
  snapshot: FlagsSnapshot
  values?: Record<string, boolean | string>
  publicValues?: Record<string, boolean | string>
}

const installedKey = Symbol.for("vitehub.flags.installed")
const requests = new WeakMap<FlagsRequest, Promise<RequestState>>()
const users = new WeakMap<FlagsRequest, Promise<UserRead>>()
const emptySnapshot = (): FlagsSnapshot => ({ rules: new Map(), choices: new Map() })

/** Install the flags of the app. The generated Nitro plugin calls it; a test calls it with a store. */
export function installFlags(options: InstallFlagsOptions): { registerUserData: (app: unknown) => void } {
  if (!isFlagsDefinition(options.definition)) throw flagsErrors.FLAGS_DEFINITION_INVALID({ message: "[vitehub] server/flags.ts must default-export defineFlags({ ... })." })
  const { useDatabase } = options
  const store = options.store ?? (useDatabase ? createDrizzleFlagsStore(useDatabase) : undefined)
  const installed: InstalledFlags = {
    flags: options.definition.flags,
    store,
    readUser: options.readUser,
    log: options.log ?? ((message, error) => console.error(message, error)),
  }
  Reflect.set(globalThis, installedKey, installed)
  return {
    registerUserData(app) {
      if (store) registerViteHubUserData(app, { owner: "flags", tables: Object.values(flagsTableNames), delete: userId => store.deleteUser(userId) })
    },
  }
}

function installedFlags(): InstalledFlags {
  const value: unknown = Reflect.get(globalThis, installedKey)
  if (value === undefined) throw flagsErrors.FLAGS_NOT_INSTALLED()
  // SAFETY: only installFlags() writes this process slot.
  return value as InstalledFlags
}

function isUserInput(input: FlagsInput): input is { user: FlagUser | null } {
  return Object.getPrototypeOf(input) === Object.prototype && Object.hasOwn(input, "user")
}

async function readSnapshot(installed: InstalledFlags, user: FlagUser | null): Promise<FlagsSnapshot> {
  if (!installed.store) return emptySnapshot()
  try {
    return await installed.store.read(user?.id ?? null)
  }
  catch (error) {
    installed.log("[vitehub] Flags could not read the Database, so each flag has its default.", flagsErrors.FLAGS_DATABASE_FAILED({ cause: error }))
    return emptySnapshot()
  }
}

async function readRequestUser(installed: InstalledFlags, request: FlagsRequest): Promise<UserRead> {
  if (!installed.readUser) return { user: null }
  try {
    return { user: await installed.readUser(request) }
  }
  catch (cause) {
    const error = flagsErrors.FLAGS_USER_FAILED({ cause })
    if (cause instanceof Response && cause.status >= 400 && cause.status < 500) {
      Object.defineProperty(error, "status", { value: cause.status })
    }
    else {
      installed.log("[vitehub] Flags could not read the signed-in user, so server rendering uses the flags of a visitor who is not signed in.", error)
    }
    return { user: null, error }
  }
}

function readUser(installed: InstalledFlags, input: FlagsInput): Promise<UserRead> {
  if (isUserInput(input)) return Promise.resolve({ user: input.user })
  let read = users.get(input)
  if (!read) {
    read = readRequestUser(installed, input)
    users.set(input, read)
  }
  return read
}

function requestState(installed: InstalledFlags, input: FlagsInput): Promise<RequestState> {
  if (isUserInput(input)) return readSnapshot(installed, input.user).then(snapshot => ({ installed, user: input.user, snapshot }))
  let state = requests.get(input)
  if (!state) {
    state = readUser(installed, input).then(async ({ user }) => ({ installed, user, snapshot: await readSnapshot(installed, user) }))
    requests.set(input, state)
  }
  return state
}

function evaluateAll(installed: InstalledFlags, state: RequestState, publicOnly = false): Record<string, boolean | string> {
  if (state.installed === installed) {
    if (publicOnly && state.publicValues) return { ...state.publicValues }
    if (!publicOnly && state.values) return { ...state.values }
    if (publicOnly && state.values) {
      const subset: Record<string, boolean | string> = {}
      for (const [name, value] of Object.entries(state.values)) {
        if (knownFlag(installed, name)?.public === true) subset[name] = value
      }
      state.publicValues = subset
      return { ...subset }
    }
  }
  const values: Record<string, boolean | string> = {}
  const roles = readUserRoles(state.user)
  const rawRules = state.snapshot.rawRules
  for (const [name, flag] of Object.entries(installed.flags)) {
    if (publicOnly && flag.public !== true) continue
    const rawRule = rawRules?.get(name)
    values[name] = evaluateFlagValue(
      name,
      flag,
      state.snapshot.rules.get(name),
      state.snapshot.choices.get(name),
      state.user,
      roles,
      rawRule !== undefined ? parseCachedFlagRuleJson(rawRule) : undefined,
    )
  }
  if (state.installed !== installed) {
    state.installed = installed
    state.values = undefined
    state.publicValues = undefined
  }
  if (publicOnly) state.publicValues = values
  else state.values = values
  return { ...values }
}

/** The value of each flag for the user of the request, or for `{ user }`. Reads the Database one time per request. */
export async function useFlags(input: FlagsInput): Promise<FlagValues<RegisteredFlags>> {
  const installed = installedFlags()
  // SAFETY: each value comes from evaluateFlagValue(), which returns a value of its flag.
  return evaluateAll(installed, await requestState(installed, input)) as FlagValues<RegisteredFlags>
}

/** The values of the `public: true` flags, which the browser may read, and whether a user is signed in. */
export async function readPublicFlags(input: FlagsInput): Promise<{ flags: Record<string, boolean | string>, signedIn: boolean }> {
  const installed = installedFlags()
  if (!Object.values(installed.flags).some(flag => flag.public === true)) return { flags: {}, signedIn: (await readUser(installed, input)).user !== null }
  const state = await requestState(installed, input)
  return { flags: evaluateAll(installed, state, true), signedIn: state.user !== null }
}

export async function readBrowserFlags(request: FlagsRequest): Promise<Result<Awaited<ReturnType<typeof readPublicFlags>>>> {
  const { error } = await readUser(installedFlags(), request)
  if (error) return [error, undefined]
  return [undefined, await readPublicFlags(request)]
}

function knownFlag(installed: InstalledFlags, name: string): AnyFlag | undefined {
  return Object.hasOwn(installed.flags, name) ? installed.flags[name] : undefined
}

async function storeChoice(input: FlagsInput, name: string, value: unknown, fromBrowser: boolean): Promise<Result<{ flag: string, value: boolean | string | null }>> {
  const installed = installedFlags()
  const { user, error } = await readUser(installed, input)
  if (error) return [error, undefined]
  if (!user) return [flagsErrors.FLAGS_SIGNED_OUT(), undefined]
  const flag = knownFlag(installed, name)
  if (fromBrowser && !(flag?.public && flag.userChoice)) return [flagsErrors.FLAGS_CHOICE_REFUSED(), undefined]
  if (!flag) return [flagsErrors.FLAGS_UNKNOWN({ flag: name }), undefined]
  if (!flag.userChoice) return [flagsErrors.FLAGS_CHOICE_REFUSED(), undefined]
  const choice = value === null || isFlagValue(flag, value) ? value : undefined
  if (choice === undefined) {
    return [flagsErrors.FLAGS_CHOICE_INVALID({ message: `The flag ${name} takes ${flag.values ? flag.values.join(", ") : "true or false"}, not ${JSON.stringify(value)}.` }), undefined]
  }
  const store = installed.store
  if (!store) return [flagsErrors.FLAGS_DATABASE_FAILED(), undefined]
  try {
    await store.setChoice(name, user.id, choice)
  }
  catch (error) {
    return [flagsErrors.FLAGS_DATABASE_FAILED({ cause: error }), undefined]
  }
  if (!isUserInput(input)) requests.delete(input)
  return [undefined, { flag: name, value: choice }]
}

/**
 * Store the user's own choice for a flag with `userChoice: true`; `null` clears it. Any other flag returns
 * `FLAGS_CHOICE_REFUSED`, so a route that forwards the name cannot turn on an internal flag.
 */
export async function setFlagChoice<N extends ChoiceFlagName>(input: FlagsInput, name: N, value: FlagValue<RegisteredFlags[N]> | null): Promise<Result<{ flag: N, value: FlagValue<RegisteredFlags[N]> | null }>> {
  // SAFETY: storeChoice() stores only a value of the flag `name` and returns that name and value.
  return await storeChoice(input, name, value, false) as Result<{ flag: N, value: FlagValue<RegisteredFlags[N]> | null }>
}

/**
 * The choice of the flags route. Only a flag with `public: true` and `userChoice: true` takes it, and every other
 * name, also of a flag that does not exist, gets the same `FLAGS_CHOICE_REFUSED`, so the browser learns no flag names.
 */
export async function setBrowserFlagChoice(request: FlagsRequest, name: string, value: unknown): Promise<Result<{ flag: string, value: boolean | string | null }>> {
  return await storeChoice(request, name, value, true)
}

/** One flag of the code or of the Database, for `flags.list`. A stale flag is stored but no longer in the code. */
export interface FlagSummary {
  name: string
  description: string | null
  values: readonly (boolean | string)[]
  default: boolean | string | null
  public: boolean
  userChoice: boolean
  rule: unknown
  /** The Database stores a rule for the flag. The Console shows "Clear rule" only on these rows. */
  hasRule: boolean
  updatedAt: number | null
  stale: boolean
}

async function withStore<T>(run: (store: FlagsStore, installed: InstalledFlags) => Promise<T>): Promise<Result<T>> {
  const installed = installedFlags()
  if (!installed.store) return [flagsErrors.FLAGS_DATABASE_FAILED(), undefined]
  try {
    return [undefined, await run(installed.store, installed)]
  }
  catch (error) {
    return [flagsErrors.FLAGS_DATABASE_FAILED({ cause: error }), undefined]
  }
}

/** Every flag of the code with its stored rule, and the stored rules of flags that the code no longer defines. */
export async function listFlags(): Promise<Result<FlagSummary[]>> {
  return await withStore(async (store, installed) => {
    const stored = new Map((await store.listRules()).map(row => [row.name, row]))
    const rows: FlagSummary[] = Object.entries(installed.flags).map(([name, flag]) => ({
      name,
      description: flag.description ?? null,
      values: flag.values ?? [true, false],
      default: typeof flag.default === "function" ? null : flag.default,
      public: flag.public === true,
      userChoice: flag.userChoice === true,
      rule: stored.get(name)?.rule ?? null,
      hasRule: stored.has(name),
      updatedAt: stored.get(name)?.updatedAt ?? null,
      stale: false,
    }))
    for (const row of stored.values()) {
      if (!knownFlag(installed, row.name)) rows.push({ name: row.name, description: null, values: [], default: null, public: false, userChoice: false, rule: row.rule, hasRule: true, updatedAt: row.updatedAt, stale: true })
    }
    return rows
  })
}

/** Store the rule of a flag. The rule is checked against the flag of the code. */
export async function setFlagRule(name: string, rule: unknown): Promise<Result<{ flag: string, rule: FlagRule }>> {
  const flag = knownFlag(installedFlags(), name)
  if (!flag) return [flagsErrors.FLAGS_UNKNOWN({ flag: name }), undefined]
  const parsed = parseFlagRule(flag, rule, { coerceBoolean: true })
  if (!parsed) return [flagsErrors.FLAGS_RULE_INVALID({ message: `The rule ${JSON.stringify(rule)} is not a rule of the flag ${name}, which takes ${flag.values ? flag.values.join(", ") : "true or false"}.` }), undefined]
  return await withStore(async (store) => {
    await store.setRule(name, parsed)
    return { flag: name, rule: parsed }
  })
}

/** Remove the stored rule of a flag, also of a stale flag. */
export async function clearFlagRule(name: string): Promise<Result<{ flag: string, cleared: boolean }>> {
  return await withStore(async store => ({ flag: name, cleared: await store.clearRule(name) }))
}

/** The value of one flag for a user, and where it came from. */
export async function explainFlag(name: string, user: FlagUser | null): Promise<Result<FlagExplanation>> {
  const flag = knownFlag(installedFlags(), name)
  if (!flag) return [flagsErrors.FLAGS_UNKNOWN({ flag: name }), undefined]
  return await withStore(async (store) => {
    const snapshot = await store.read(user?.id ?? null)
    const rawRule = snapshot.rawRules?.get(name)
    return evaluateFlag(name, flag, snapshot.rules.get(name), snapshot.choices.get(name), user, rawRule !== undefined ? { compiled: parseCachedFlagRuleJson(rawRule) } : undefined)
  })
}

export { handleFlagsRequest } from "./handler.ts"
export { flagsRoute } from "./table-names.ts"
