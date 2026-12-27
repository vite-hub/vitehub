import { createRecord, editRecord, rejectRecord, verifyRecord } from "@diglot/core"
import { serialiseRecord } from "@diglot/store/runtime"
import { setupI18n } from "@lingui/core"
import { compileMessage } from "@lingui/message-utils/compileMessage"
import { generateMessageId } from "@lingui/message-utils/generateMessageId"

import { i18nErrorDiagnostics } from "./errors.ts"
import { findPreviousTranslations } from "./lineage.ts"
import { translationProblem } from "./placeholders.ts"
import { createLiveTranslations, draftRef, publishedRef, readRevisionRecord, readRevisionRecords, recordChanges, workspaceData } from "./live.ts"
import { diglotSegment, isVisible, messageSegment, recordPath } from "./record-format.ts"
import { localeHeader } from "./locales.ts"
import { configureI18n, resolveRequestLocale, setI18nScope } from "./runtime.ts"

import type { ReviewTransition } from "@diglot/core"
import type { I18n, Messages } from "@lingui/core"
import type { Result, ResultError } from "@vite-hub/runtime"
import type { PreviousTranslation } from "./lineage.ts"
import type { LiveCatalogStatus, LiveTranslations, TranslationsWorkspace, WritableTranslationsWorkspace } from "./live.ts"
import type { SourceMessages } from "./manifest.ts"
import type { TranslationRecord, TranslationRecords } from "./record-format.ts"
import type { I18nRuntimeConfig } from "./runtime.ts"

export type { TranslationRecord, TranslationRecords } from "./record-format.ts"
export type { LiveCatalogStatus, TranslationsWorkspace, WritableTranslationsWorkspace } from "./live.ts"
export type { SourceMessage, SourceMessages } from "./manifest.ts"

type HeaderBag = { get(name: string): string | null }

interface RequestEvent {
  context?: Record<string, unknown>
  req?: { headers?: HeaderBag } | unknown
}

interface NitroAppLike {
  fetch?: (request: Request) => Response | Promise<Response>
  hooks: {
    hook(name: "request", callback: (event: RequestEvent) => unknown): unknown
  }
}

export interface I18nServerWorkspaceOptions {
  /** Name of the Workspace, for errors. */
  name: string
  /** Opens the Workspace. `useWorkspace(name, { mode })` from `vite-hub/workspace`. */
  open: (mode: "read" | "write") => TranslationsWorkspace | WritableTranslationsWorkspace
  /** IDs of the messages in browser code, or `null` when the build did not collect them, as in development. */
  clientIds: readonly string[] | null
  /** Milliseconds between two reads of the `published` head. Defaults to 5000. */
  interval?: number
  /** Every message in the code, so `useTranslations()` can list what is missing. */
  sources?: SourceMessages
}

export interface I18nServerOptions {
  config: I18nRuntimeConfig
  /** Compiled translations of every locale from the build. The server loads them all, so a request never waits. */
  messages: Readonly<Record<string, Messages>>
  /** Returns the event or request of the current request from Nitro's async context. */
  current: () => unknown
  /** Read translations from a Workspace, so a published translation is live without a deploy. */
  workspace?: I18nServerWorkspaceOptions
}

interface Catalog {
  body: string
  etag: string
}

interface CachedCatalog {
  revision: string
  value: Catalog | Promise<Catalog>
}

interface CachedMissing {
  missingIds: string[]
  previous: Map<string, PreviousTranslation>
}

interface ServerState {
  options: I18nServerOptions
  live?: LiveTranslations
  catalogs: Map<string, CachedCatalog>
  missingCache: Map<string, CachedMissing>
}

const MAX_MISSING_CACHE_ENTRIES = 64

interface RequestI18nState {
  context?: Record<string, unknown>
  create: (locale: string) => I18n
  instance?: I18n
  locale: string
  used: boolean
}

const eventKey = "vitehubI18n"
const stateKey = Symbol.for("vite-hub.i18n.server")
const runtimeStateKey = Symbol.for("vite-hub.i18n.state")
const requestStates = new WeakMap<object, RequestI18nState>()

interface RuntimePoolHost {
  shared?: WeakMap<I18n, () => I18n>
  forkShared?: (target: I18n) => I18n | undefined
}

function runtimePoolHost(): RuntimePoolHost {
  // SAFETY: globalThis holds the process-wide i18n runtime state object under Symbol.for("vite-hub.i18n.state").
  const scope = globalThis as typeof globalThis & { [runtimeStateKey]?: RuntimePoolHost }
  return scope[runtimeStateKey] ??= {}
}

function isSharedServerI18n(instance: I18n): boolean {
  return runtimePoolHost().shared?.has(instance) === true
}

function markSharedServerI18n(instance: I18n, factory: () => I18n): void {
  const host = runtimePoolHost()
  host.shared ??= new WeakMap()
  host.shared.set(instance, factory)
}

function isI18nInstance(value: unknown): value is I18n {
  return typeof value === "object"
    && value !== null
    && typeof Reflect.get(value, "_") === "function"
    && typeof Reflect.get(value, "locale") === "string"
}

function readContextI18n(target: object): I18n | undefined {
  const context: unknown = Reflect.get(target, "context")
  if (typeof context !== "object" || context === null) return undefined
  const value: unknown = Reflect.get(context, eventKey)
  return isI18nInstance(value) ? value : undefined
}

function resolveRequestI18n(state: RequestI18nState): I18n {
  if (!state.instance) {
    state.instance = state.create(state.locale)
    if (state.context) state.context[eventKey] = state.instance
  }
  return state.instance
}

function lookupRequestI18n(target: unknown, markUsed = false): I18n | undefined {
  if (!target || typeof target !== "object") return undefined
  const state = requestStates.get(target)
  if (!state) return readContextI18n(target)
  if (markUsed) state.used = true
  return resolveRequestI18n(state)
}

function serverState(): ServerState | undefined {
  return (globalThis as typeof globalThis & { [stateKey]?: ServerState })[stateKey]
}

const noHeaders: HeaderBag = { get: () => null }

function requestHeaders(event: RequestEvent): HeaderBag {
  const headers = (event.req as { headers?: unknown } | undefined)?.headers
  return headers && typeof (headers as HeaderBag).get === "function" ? headers as HeaderBag : noHeaders
}

function setLocaleHeader(event: RequestEvent, locale: string): void {
  const request = event.req
  if (!(request instanceof Request)) return
  try {
    request.headers.set(localeHeader, locale)
    if (request.headers.get(localeHeader) === locale) return
  }
  catch {
    // Immutable request headers fall through to the cloned request path below.
  }
  if (request.method !== "GET" && request.method !== "HEAD") return
  const headers = new Headers(request.headers)
  headers.set(localeHeader, locale)
  const copy = new Request(request, { headers })
  for (const key of ["context", "ip", "runtime", "waitUntil"]) {
    const value: unknown = Reflect.get(request, key)
    if (value !== undefined) Reflect.set(copy, key, typeof value === "function" ? value.bind(request) : value)
  }
  event.req = copy
}

const localeVary = ["cookie", "accept-language"]

function varyOnLocale(response: Response, usedLocale: boolean): Response {
  const names = (response.headers.get("vary") ?? "").split(",").map(name => name.trim()).filter(Boolean)
  const kept = names.filter(name => name.toLowerCase() !== localeHeader)
  if ((!usedLocale && kept.length === names.length) || names.includes("*")) return response
  for (const name of localeVary) if (!kept.some(entry => entry.toLowerCase() === name)) kept.push(name)
  const vary = kept.join(", ")
  try {
    response.headers.set("vary", vary)
    return response
  }
  catch {
    const headers = new Headers(response.headers)
    headers.set("vary", vary)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }
}

/**
 * Give each request its own i18n instance. Nitro's async context finds the request that runs a message, so
 * server code calls `t` without passing the event.
 */
export function installI18nServer(nitroApp: NitroAppLike, options: I18nServerOptions): void {
  const workspace = options.workspace
  const live = workspace
    ? createLiveTranslations({
        workspace: () => workspace.open("read"),
        locales: options.config.locales,
        sourceLocale: options.config.sourceLocale,
        snapshot: options.messages,
        clientIds: workspace.clientIds,
        ...(workspace.interval === undefined ? {} : { interval: workspace.interval }),
        onError: error => console.error(`[vitehub] i18n could not read the Workspace ${JSON.stringify(workspace.name)}. The server keeps its translations.`, error),
      })
    : undefined
  Reflect.set(globalThis, stateKey, { options, live, catalogs: new Map(), missingCache: new Map() } satisfies ServerState)
  const messagesOf = (locale: string): Messages => live ? live.messages(locale) : options.messages[locale] ?? {}

  const catalogs = Object.fromEntries(options.config.locales.map(locale => [locale, async () => ({ messages: messagesOf(locale) })]))
  configureI18n({ ...options.config, catalogs })
  const compiled = new Map<string, ReturnType<typeof compileMessage>>()
  const compile = (message: string) => {
    let result = compiled.get(message)
    if (!result) compiled.set(message, result = compileMessage(message))
    return result
  }
  const create = (locale: string): I18n => {
    const instance = setupI18n({ locale, messages: { [locale]: messagesOf(locale) } })
    instance.setMessagesCompiler(compile)
    return instance
  }
  const noopUnsubscribe = () => {}
  const noopOn = () => noopUnsubscribe
  const noopRemoveListener = () => {}
  let poolRevision = live ? live.revision : "build"
  const sharedInstances = new Map<string, I18n>()
  const getShared = (locale: string): I18n => {
    const rev = live ? live.revision : "build"
    if (rev !== poolRevision) {
      sharedInstances.clear()
      poolRevision = rev
    }
    let instance = sharedInstances.get(locale)
    if (!instance) {
      instance = create(locale)
      instance.on = noopOn
      instance.removeListener = noopRemoveListener
      markSharedServerI18n(instance, () => create(locale))
      sharedInstances.set(locale, instance)
    }
    return instance
  }

  runtimePoolHost().forkShared = (target) => {
    const current = options.current()
    const reqState = current && typeof current === "object" ? requestStates.get(current) : undefined
    const forked = create(reqState?.locale ?? target.locale)
    if (reqState && reqState.instance === target) {
      reqState.instance = forked
      if (reqState.context) reqState.context[eventKey] = forked
    }
    return forked
  }

  nitroApp.hooks.hook("request", (event) => {
    const locale = resolveRequestLocale(requestHeaders(event), options.config)
    const state: RequestI18nState = { context: event.context, create: getShared, locale, used: false }
    const originalReq = event.req
    setLocaleHeader(event, locale)
    if (originalReq && typeof originalReq === "object") requestStates.set(originalReq, state)
    if (event.req && typeof event.req === "object" && event.req !== originalReq) requestStates.set(event.req, state)
    requestStates.set(event, state)
    if (!live) return
    const revision = live.revision
    return live.refresh().then(() => {
      if (live.revision !== revision && state.instance) {
        if (isSharedServerI18n(state.instance)) {
          state.instance = getShared(state.instance.locale)
          if (state.context) state.context[eventKey] = state.instance
        }
        else {
          state.instance.loadAndActivate({ locale: state.instance.locale, messages: messagesOf(state.instance.locale) })
        }
      }
    })
  })

  const fetch = nitroApp.fetch?.bind(nitroApp)
  if (fetch) {
    nitroApp.fetch = async (request) => {
      const response = await fetch(request)
      const state = requestStates.get(request)
      return varyOnLocale(response, state?.used === true)
    }
  }

  setI18nScope(() => lookupRequestI18n(options.current(), true))
}

/** The i18n instance that the server created for a request event. */
export function getRequestI18n(event: unknown): I18n | undefined {
  return lookupRequestI18n(event)
}

/**
 * Read-only runtime status of the server's active translation catalog. Reports the build snapshot when no Workspace
 * is configured or before any published Workspace revision has loaded.
 */
export function getCatalogStatus(): LiveCatalogStatus {
  const live = serverState()?.live
  return live ? live.status() : { source: "build", revision: "build", lastCheckedAt: null, lastErrorCode: null }
}

const catalogHeaders = { "cache-control": "no-cache", "content-type": "application/json; charset=utf-8" }
const utf8Encoder = new TextEncoder()

function clientIdsKey(clientIds: readonly string[] | null | undefined): string {
  return clientIds == null ? "all" : JSON.stringify([...new Set(clientIds)].sort())
}

function canonicalMessages(messages: Messages): Messages {
  return Object.fromEntries(Object.entries(messages).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
}

async function catalogEntry(state: ServerState, live: LiveTranslations, locale: string): Promise<Catalog> {
  const revision = live.revision
  const cached = state.catalogs.get(locale)
  if (cached?.revision === revision) return cached.value
  const entry: CachedCatalog = { revision, value: buildCatalog(state, live, locale, revision) }
  state.catalogs.set(locale, entry)
  try {
    entry.value = await entry.value
    return entry.value
  }
  catch (error) {
    if (state.catalogs.get(locale) === entry) state.catalogs.delete(locale)
    throw error
  }
}

async function buildCatalog(state: ServerState, live: LiveTranslations, locale: string, revision: string): Promise<Catalog> {
  const messages = canonicalMessages(live.clientMessages(locale))
  const body = JSON.stringify({ revision, messages })
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    utf8Encoder.encode(`${clientIdsKey(state.options.workspace?.clientIds)}\n${body}`),
  )
  const hash = Array.from(new Uint8Array(digest).subarray(0, 16), byte => byte.toString(16).padStart(2, "0")).join("")
  return { body, etag: `"${revision}-${hash}"` }
}

function ifNoneMatchNames(header: string | null, etag: string): boolean {
  if (!header) return false
  if (header.trim() === "*") return true
  return header.match(/(?:W\/)?"[^"]*"/g)?.some(tag => tag.replace(/^W\//, "") === etag) ?? false
}

/**
 * Response of `GET /_vitehub/i18n/<locale>.json`: the published translations of the browser messages. The ETag combines
 * the Workspace revision with a fingerprint of the filtered browser catalog and `clientIds`, so a browser downloads a
 * catalog again after a publish or a deploy that changes which messages ship to the browser.
 */
export async function i18nCatalogResponse(request: Request): Promise<Response> {
  const state = serverState()
  const file = new URL(request.url).pathname.split("/").pop() ?? ""
  const locale = state?.options.config.locales.find(entry => `${entry}.json` === file)
  if (!state?.live || !locale) return new Response("Not found", { status: 404 })
  await state.live.refresh()
  const { body, etag } = await catalogEntry(state, state.live, locale)
  if (ifNoneMatchNames(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers: { ...catalogHeaders, etag } })
  return new Response(body, { headers: { ...catalogHeaders, etag } })
}

/** The review state accepted by `save()`. Machine translations use Diglot's `mt` origin and `none` review. */
export type TranslationReview = "machine" | "edited" | "verified"

export interface SaveTranslationInput {
  locale: string
  /** The source text, as the code writes it. */
  source: string
  context?: string
  translation: string
  /** Defaults to `edited`. */
  review?: TranslationReview
  /** Who made the change, such as a user name or an Agent. */
  by?: string
}

export interface TranslationLocaleStatus {
  locale: string
  /** Messages in the code. */
  messages: number
  /** Messages with a published translation. */
  published: number
  /** Messages with a saved translation that is not published yet. */
  drafted: number
  /** Messages with no translation, published or drafted. */
  missing: number
}

export interface MissingTranslation {
  id: string
  source: string
  context?: string
  /** `file:line` places in the code. */
  origins: string[]
  /** The translation of an older version of this message, as a starting point. */
  previous?: { source: string, translation: string }
}

export interface Translations {
  /** The published revision that the server uses, or `build` for the build snapshot. */
  revision(): Promise<string>
  /** Coverage of each translated locale, with drafts. */
  status(): Promise<TranslationLocaleStatus[]>
  /** Messages that a locale does not translate yet, published or drafted, in pages of `limit` (default 50). */
  missing(locale: string, options?: { limit?: number, cursor?: string }): Promise<Result<{ items: MissingTranslation[], total: number, cursor: string | null }, "I18N_UNKNOWN_LOCALE">>
  /** The records of one locale. `draft` shows the published records with the saved changes on top. */
  list(locale: string, options?: { ref?: "draft" | "published" }): Promise<Result<TranslationRecords, "I18N_UNKNOWN_LOCALE">>
  /** Save one translation to the `draft` ref. Readers see it after `publish()`. */
  save(input: SaveTranslationInput): Promise<Result<{ id: string, revision: string }, "I18N_INVALID_TRANSLATION" | "I18N_SAVE_CONFLICT" | "I18N_UNKNOWN_LOCALE">>
  /** Copy the changed draft records to the `published` ref in one revision. The server uses them on the next request. */
  publish(options?: { message?: string }): Promise<{ revision: string | null, published: number }>
}

function writable(state: ServerState): WritableTranslationsWorkspace {
  const workspace = state.options.workspace
  if (!workspace) throw i18nErrorDiagnostics.I18N_NO_WORKSPACE()
  // SAFETY: `open("write")` returns the writable handle of `useWorkspace()`, which has `history.commit()`.
  return workspace.open("write") as WritableTranslationsWorkspace
}

async function recordsAtHead(workspace: TranslationsWorkspace, head: { id: string } | null, locales: readonly string[]): Promise<Record<string, TranslationRecords>> {
  return head ? await readRevisionRecords(workspaceData(await workspace.history.open(head.id)), locales) : {}
}

async function recordsAt(workspace: TranslationsWorkspace, ref: string, locales: readonly string[]): Promise<Record<string, TranslationRecords>> {
  return recordsAtHead(workspace, workspaceData(await workspace.history.head({ ref })), locales)
}

function applyReview(current: TranslationRecord | undefined, transition: ReviewTransition): TranslationRecord | ResultError<"I18N_INVALID_TRANSLATION"> {
  if (transition.ok) return { ...transition.record, by: transition.record.by || undefined }
  if (transition.code === "unchanged" && current) return current
  return i18nErrorDiagnostics.I18N_INVALID_TRANSLATION({ problem: transition.message })
}

function nextRecord(
  current: TranslationRecord | undefined,
  input: SaveTranslationInput,
  { segment, by, at }: { segment: ReturnType<typeof diglotSegment>, by: string, at: string },
): TranslationRecord | ResultError<"I18N_INVALID_TRANSLATION"> {
  if (input.translation === "") {
    const record = current ?? createRecord({ segment, text: input.source, origin: "human", by: by || undefined, updatedAt: at })
    return applyReview(record, rejectRecord(record, { by, at }))
  }
  if (input.review === "machine") {
    if (current?.text === input.translation) return current
    return createRecord({ ...current, segment, text: input.translation, origin: "mt", review: "none", by: by || undefined, updatedAt: at, verifiedBy: undefined, rejectedBy: undefined })
  }
  const edit = () => applyReview(current, editRecord(current, { segment, text: input.translation, by, at, maxLength: false }))
  if (input.review !== "verified") return edit()
  const record = current?.text === input.translation ? current : edit()
  if (record instanceof Error) return record
  return applyReview(record, verifyRecord(record, { segment, by, at }))
}

/**
 * Read, save, and publish translations in the Workspace of `i18n.workspace`. Saves go to the `draft` ref, so people
 * and Agents can prepare translations without changing the site.
 */
export function useTranslations(): Translations {
  const state = serverState()
  if (!state?.options.workspace) throw i18nErrorDiagnostics.I18N_NO_WORKSPACE()
  const { config } = state.options
  const translated = config.locales.filter(locale => locale !== config.sourceLocale)
  async function withLocale<TResult>(
    locale: string,
    run: (entry: string) => Promise<TResult>,
  ): Promise<TResult | [ResultError<"I18N_UNKNOWN_LOCALE">, undefined]> {
    const entry = translated.find(candidate => candidate.toLowerCase() === locale.toLowerCase())
    return entry ? run(entry) : [i18nErrorDiagnostics.I18N_UNKNOWN_LOCALE({ locale, locales: translated }), undefined]
  }

  const sources = state.options.workspace.sources ?? {}
  const drafts = async (locales: readonly string[]) => {
    const workspace = writable(state)
    const [published, draft] = await Promise.all([recordsAt(workspace, publishedRef, locales), recordsAt(workspace, draftRef, locales)])
    const visible = (records: Record<string, TranslationRecords>) => Object.fromEntries(
      Object.entries(records).map(([locale, messages]) => [locale, Object.fromEntries(Object.entries(messages).filter(([, record]) => isVisible(record)))]),
    )
    return { published: visible(published), draft: visible(draft) }
  }

  return {
    async revision() {
      await state.live?.refresh()
      return state.live?.revision ?? "build"
    },
    async status() {
      const { published, draft } = await drafts(translated)
      const ids = Object.keys(sources)
      return translated.map((locale) => {
        const done = ids.filter(id => published[locale]?.[id])
        const drafted = ids.filter(id => draft[locale]?.[id] && JSON.stringify(draft[locale][id]) !== JSON.stringify(published[locale]?.[id]))
        const covered = new Set([...done, ...ids.filter(id => draft[locale]?.[id])])
        return { locale, messages: ids.length, published: done.length, drafted: drafted.length, missing: ids.length - covered.size }
      })
    },
    missing: (locale, options) => withLocale(locale, async (entry) => {
      const workspace = writable(state)
      const [publishedHead, draftHead] = await Promise.all([
        workspace.history.head({ ref: publishedRef }).then(workspaceData),
        workspace.history.head({ ref: draftRef }).then(workspaceData),
      ])
      const cacheKey = `${publishedHead?.id ?? ""}\0${draftHead?.id ?? ""}\0${entry}`
      let cached = state.missingCache.get(cacheKey)
      if (!cached) {
        const [published, draft] = await Promise.all([
          recordsAtHead(workspace, publishedHead, [entry]),
          recordsAtHead(workspace, draftHead, [entry]),
        ])
        const visible = (records: TranslationRecords | undefined): TranslationRecords => records
          ? Object.fromEntries(Object.entries(records).filter(([, record]) => isVisible(record)))
          : {}
        const records = { ...visible(published[entry]), ...visible(draft[entry]) }
        const previous = findPreviousTranslations(sources, records)
        const missingIds = Object.keys(sources).filter(id => !Object.hasOwn(records, id)).sort()
        cached = { missingIds, previous }
        if (state.missingCache.size >= MAX_MISSING_CACHE_ENTRIES) state.missingCache.clear()
        state.missingCache.set(cacheKey, cached)
      }
      const { missingIds: ids, previous } = cached
      const cursor = options?.cursor
      const after = cursor === undefined ? 0 : ids.findIndex(id => id > cursor)
      const start = after === -1 ? ids.length : after
      const limit = Math.max(1, Math.min(options?.limit ?? 50, 200))
      const page = ids.slice(start, start + limit)
      const items = page.map((id): MissingTranslation => {
        const source = sources[id]!
        const carried = previous.get(id)
        return {
          id,
          source: source.message,
          ...(source.context ? { context: source.context } : {}),
          origins: source.origins,
          ...(carried ? { previous: { source: carried.record.source, translation: carried.record.text } } : {}),
        }
      })
      return [undefined, { items, total: ids.length, cursor: start + limit < ids.length ? page.at(-1)! : null }]
    }),
    list: (locale, options) => withLocale(locale, async (entry) => {
      const workspace = writable(state)
      const published = await recordsAt(workspace, publishedRef, [entry])
      if (options?.ref !== "draft") return [undefined, published[entry] ?? {}]
      const draft = await recordsAt(workspace, draftRef, [entry])
      return [undefined, { ...published[entry], ...draft[entry] }]
    }),
    save: input => withLocale(input.locale, async (entry) => {
      const problem = input.translation === "" ? undefined : translationProblem(input.source, input.translation)
      if (problem) return [i18nErrorDiagnostics.I18N_INVALID_TRANSLATION({ problem }), undefined]
      const workspace = writable(state)
      const id = generateMessageId(input.source, input.context)
      const segment = diglotSegment(messageSegment(input.source, input.context))
      const head = workspaceData(await workspace.history.head({ ref: draftRef }))
      const draft = await readRevisionRecord(workspace, head, entry, segment)
      const current = draft ?? await readRevisionRecord(workspace, workspaceData(await workspace.history.head({ ref: publishedRef })), entry, segment)
      const at = new Date().toISOString()
      const by = input.by ?? current?.by ?? ""
      const record = nextRecord(current, input, { segment, by, at })
      if (record instanceof Error) return [record, undefined]
      let headConflict: unknown
      const [commitError, revision] = await workspace.history.commit({
        ref: draftRef,
        ifHead: head?.id ?? null,
        onHeadConflict: error => { headConflict = error },
        changes: { put: { [recordPath(entry, record.hash)]: serialiseRecord(record) } },
        message: `Translate ${id} to ${entry}`,
      })
      if (commitError) {
        if (headConflict === undefined || (commitError !== headConflict && commitError.cause !== headConflict)) throw commitError
        return [i18nErrorDiagnostics.I18N_SAVE_CONFLICT({ cause: commitError, id, locale: entry }), undefined]
      }
      return [undefined, { id, revision: revision.id }]
    }),
    async publish(options) {
      const workspace = writable(state)
      const [draft, publishedHead] = await Promise.all([
        recordsAt(workspace, draftRef, translated),
        workspace.history.head({ ref: publishedRef }).then(workspaceData),
      ])
      const published = await recordsAtHead(workspace, publishedHead, translated)
      const put = recordChanges(draft, published)
      const count = Object.keys(put).length
      if (!count) return { revision: publishedHead?.id ?? null, published: 0 }
      const revision = workspaceData(await workspace.history.commit({
        ref: publishedRef,
        ifHead: publishedHead?.id ?? null,
        changes: { put },
        message: options?.message ?? `Publish ${count} translations`,
      }))
      await state.live?.refresh({ force: true })
      return { revision: revision.id, published: count }
    },
  }
}

/**
 * The i18n primitive that the `i18n()` Agent Capability receives. Each call opens `useTranslations()`, so it works
 * only in an app with `i18n.workspace`.
 */
export const agentI18n: Pick<Translations, "missing" | "publish" | "revision" | "save" | "status"> = {
  status: () => useTranslations().status(),
  missing: (locale, options) => useTranslations().missing(locale, options),
  save: input => useTranslations().save(input),
  publish: options => useTranslations().publish(options),
  revision: () => useTranslations().revision(),
}
