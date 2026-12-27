import { setupI18n } from "@lingui/core"
import { isRecord } from "@vite-hub/internal/object"

import { i18nErrorDiagnostics } from "./errors.ts"
import { matchLocale, parseAcceptLanguage, readCookie } from "./locales.ts"

import type { I18n, MessageDescriptor, Messages } from "@lingui/core"
import type { Result } from "@vite-hub/runtime"
import type { I18nLocaleConfig } from "./locales.ts"

export type { I18n, Messages } from "@lingui/core"
export type { I18nLocaleConfig } from "./locales.ts"

/** Loads the compiled messages of one locale. The build generates one loader for each locale. */
export type I18nCatalogLoader = () => Promise<{ messages: Messages }>

export interface I18nRuntimeConfig extends I18nLocaleConfig {
  catalogs: Readonly<Record<string, I18nCatalogLoader>>
  /** Path of the live catalog route, such as `/_vitehub/i18n`, when a Workspace stores the translations. */
  live?: string
}

interface I18nState {
  config?: I18nRuntimeConfig
  app?: I18n
  scope?: () => I18n | undefined
  appScope?: () => I18n | undefined
  selections?: WeakMap<I18n, symbol>
  shared?: WeakMap<I18n, () => I18n>
  forkShared?: (target: I18n) => I18n | undefined
  track?: () => void
}

const stateKey = Symbol.for("vite-hub.i18n.state")

function state(): I18nState {
  const scope = globalThis as typeof globalThis & { [stateKey]?: I18nState }
  return scope[stateKey] ||= {}
}

/** Called by the generated client and server entries with the locales and catalogs of the app. */
export function configureI18n(config: I18nRuntimeConfig): void {
  state().config = config
}

export function getI18nConfig(): I18nRuntimeConfig | undefined {
  return state().config
}

/** The Vue plugin sets a tracker, so reactive code that translates a message depends on the locale. */
export function setI18nTracker(track: (() => void) | undefined): void {
  state().track = track
}

/** The server sets a scope so that each request reads its own locale. */
export function setI18nScope(scope: (() => I18n | undefined) | undefined): void {
  state().scope = scope
}

/** The Vue integration supplies the instance of the current app without replacing the server request scope. */
export function setI18nAppScope(scope: () => I18n | undefined): void {
  state().appScope = scope
}

/** The i18n instance of the current Vue app, server request, or browser page. */
export function getI18n(): I18n {
  const current = state()
  const scoped = current.appScope?.() ?? current.scope?.()
  if (scoped) return scoped
  if (!current.app) {
    const locale = current.config?.sourceLocale ?? "en"
    current.app = setupI18n({ locale, messages: { [locale]: {} } })
  }
  return current.app
}

const proxyMethods = new Map<PropertyKey, (...args: unknown[]) => unknown>()

function ambientMethod(key: PropertyKey): (...args: unknown[]) => unknown {
  let fn = proxyMethods.get(key)
  if (!fn) {
    fn = (...args: unknown[]) => {
      const target = getI18n()
      const value: unknown = Reflect.get(target, key, target)
      if (typeof value !== "function") return value
      return Reflect.apply(value, target, args)
    }
    proxyMethods.set(key, fn)
  }
  return fn
}

// SAFETY: Every property read forwards to a real I18n instance.
export const i18n: I18n = new Proxy({} as I18n, {
  get(_target, key) {
    state().track?.()
    const target = getI18n()
    const value: unknown = Reflect.get(target, key, target)
    return typeof value === "function" ? ambientMethod(key) : value
  },
})

/** The active locale, such as `"es"`. On the server it is the locale of the current request. */
export function getLocale(): string {
  return getI18n().locale || state().config?.sourceLocale || "en"
}

/** The configured locales. The first one is the source locale. */
export function getLocales(): readonly string[] {
  return state().config?.locales ?? [getLocale()]
}

function isCompiledMessage(value: unknown): boolean {
  return Array.isArray(value) && value.every((token) => {
    if (typeof token === "string") return true
    if (!Array.isArray(token) || token.length < 1 || token.length > 3 || typeof token[0] !== "string") return false
    const [, type, format] = token
    if (type === undefined) return token.length === 1
    if (typeof type !== "string") return false
    if (type === "plural" || type === "selectordinal" || type === "select") {
      return isRecord(format) && Object.hasOwn(format, "other") && Object.entries(format).every(([key, choice]) =>
        key === "offset" && type !== "select" ? typeof choice === "number" && Number.isFinite(choice) : isCompiledMessage(choice))
    }
    return format === undefined || format === null || typeof format === "string" || isRecord(format)
  })
}

function isMessages(value: unknown): value is Messages {
  return isRecord(value) && Object.values(value).every(message => typeof message === "string" || isCompiledMessage(message))
}

function readLiveCatalog(body: unknown): { revision: string, messages: Messages } | undefined {
  if (!isRecord(body) || typeof body.revision !== "string") return
  const messages = body.messages ?? {}
  return isMessages(messages) ? { revision: body.revision, messages } : undefined
}

async function liveMessages(live: string, locale: string): Promise<Messages> {
  let response: Response
  try {
    response = await fetch(`${live}/${encodeURIComponent(locale)}.json`)
  }
  catch (cause) {
    console.warn(i18nErrorDiagnostics.I18N_LIVE_CATALOG_UNAVAILABLE({ cause, locale, route: live }))
    return {}
  }
  if (!response.ok) {
    console.warn(i18nErrorDiagnostics.I18N_LIVE_CATALOG_UNAVAILABLE({ locale, route: live, status: response.status }))
    return {}
  }
  let body: unknown
  try {
    body = await response.json()
  }
  catch (cause) {
    console.warn(i18nErrorDiagnostics.I18N_LIVE_CATALOG_INVALID({ cause, locale, route: live }))
    return {}
  }
  const catalog = readLiveCatalog(body)
  if (!catalog) {
    console.warn(i18nErrorDiagnostics.I18N_LIVE_CATALOG_INVALID({ locale, route: live }))
    return {}
  }
  return catalog.revision === "build" ? {} : catalog.messages
}

async function loadMessages(config: I18nRuntimeConfig | undefined, locale: string): Promise<Messages> {
  const loader = config?.catalogs[locale]
  const [{ messages }, live] = await Promise.all([
    loader ? loader() : { messages: {} },
    config?.live && browserDocument() ? liveMessages(config.live, locale) : {},
  ])
  return { ...messages, ...live }
}

/** Load the compiled messages of a locale, activate it, and set the document language in the browser. */
export async function activateLocale(target: I18n, locale: string): Promise<void> {
  const messages = await loadMessages(state().config, locale)
  target.loadAndActivate({ locale, messages })
  const page = browserDocument()
  if (page) page.documentElement.lang = locale
}

interface BrowserDocument {
  cookie: string
  documentElement: { lang: string }
}

function browserDocument(): BrowserDocument | undefined {
  return (globalThis as { document?: BrowserDocument }).document
}

function pickLocale(cookie: string | undefined, preferred: () => readonly string[], config: I18nLocaleConfig): string {
  return (cookie && matchLocale([cookie], config.locales)) || matchLocale(preferred(), config.locales) || config.sourceLocale
}

/** The locale that the browser should start with: the saved cookie, then the browser languages, then the source locale. */
export function resolveBrowserLocale(config: I18nLocaleConfig): string {
  const page = browserDocument()
  const languages = typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language]
  return pickLocale(page ? readCookie(page.cookie, config.cookie) : undefined, () => languages, config)
}

/** The locale for a request: the cookie that `setLocale()` wrote, then `Accept-Language`, then the source locale. */
export function resolveRequestLocale(headers: { get(name: string): string | null }, config: I18nLocaleConfig): string {
  return pickLocale(readCookie(headers.get("cookie"), config.cookie), () => parseAcceptLanguage(headers.get("accept-language")), config)
}

/**
 * Switch the page to another locale. It loads the catalog, re-renders the messages, and saves the choice in a
 * cookie, so the next server render uses it too. A superseded selection returns `I18N_LOCALE_SUPERSEDED`.
 */
export async function setLocale(locale: string): Promise<Result<string, "I18N_UNKNOWN_LOCALE" | "I18N_LOCALE_SUPERSEDED">> {
  return setLocaleFor(getI18n(), locale)
}

/** Select a locale on the instance owned by a Vue app or server request. */
export async function setLocaleFor(target: I18n, locale: string): Promise<Result<string, "I18N_UNKNOWN_LOCALE" | "I18N_LOCALE_SUPERSEDED">> {
  const current = state()
  const config = current.config
  const locales = config?.locales ?? []
  const match = locales.find(entry => entry.toLowerCase() === locale.toLowerCase())
  if (!config || !match) return [i18nErrorDiagnostics.I18N_UNKNOWN_LOCALE({ locale, locales }), undefined]
  const shared = current.shared
  const factory = shared?.get(target)
  const owned = factory ? (current.forkShared?.(target) ?? factory()) : target
  const selections = current.selections ||= new WeakMap<I18n, symbol>()
  const selection = Symbol()
  selections.set(owned, selection)
  const messages = await loadMessages(config, match)
  if (selections.get(owned) !== selection) return [i18nErrorDiagnostics.I18N_LOCALE_SUPERSEDED({ locale: match }), undefined]
  owned.loadAndActivate({ locale: match, messages })
  const page = browserDocument()
  if (page) {
    page.cookie = `${config.cookie}=${encodeURIComponent(match)}; Path=/; Max-Age=31536000; SameSite=Lax`
    page.documentElement.lang = match
  }
  return [undefined, match]
}

/** Translate a message that `msg` declared, in the active locale. */
export function translate(descriptor: MessageDescriptor): string {
  state().track?.()
  return getI18n()._(descriptor)
}
