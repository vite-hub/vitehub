import { AsyncLocalStorage } from "node:async_hooks"

import { describe, expect, it, vi } from "vitest"

import { matchLocale, parseAcceptLanguage, resolveI18nLocaleConfig } from "../src/locales.ts"
import { activateLocale, configureI18n, getI18n, getLocale, resolveBrowserLocale, resolveRequestLocale, setLocale, translate } from "../src/runtime.ts"
import { getRequestI18n, installI18nServer } from "../src/server.ts"
import { t } from "../src/index.ts"

const config = resolveI18nLocaleConfig({ locales: ["en", "es", "pt-BR"] })

function delayedCatalog() {
  let resolve!: (catalog: { messages: { greeting: string } }) => void
  const promise = new Promise<{ messages: { greeting: string } }>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("locale config", () => {
  it("takes the first locale as the source language", () => {
    expect(config).toEqual({ locales: ["en", "es", "pt-BR"], sourceLocale: "en", cookie: "locale" })
  })

  it("throws a config error for an empty, invalid, or repeated locale", () => {
    expect(() => resolveI18nLocaleConfig({ locales: [] })).toThrow(expect.objectContaining({ code: "I18N_INVALID_LOCALES" }))
    expect(() => resolveI18nLocaleConfig({ locales: ["en", "not a tag"] })).toThrow(expect.objectContaining({ code: "I18N_INVALID_LOCALES" }))
    expect(() => resolveI18nLocaleConfig({ locales: ["en", "EN"] })).toThrow(expect.objectContaining({ code: "I18N_INVALID_LOCALES" }))
  })
})

describe("locale matching", () => {
  it("orders Accept-Language by quality and drops q=0", () => {
    expect(parseAcceptLanguage("fr;q=0.2, es-MX, de;q=0, en;q=0.8")).toEqual(["es-MX", "en", "fr"])
  })

  it("reads the quality parameter case-insensitively", () => {
    expect(parseAcceptLanguage("fr;Q=0, en;Q=0.2, es-MX;Q=0.8")).toEqual(["es-MX", "en"])
    expect(resolveRequestLocale(new Headers({ "accept-language": "fr;Q=0, es;Q=0.8" }), config)).toBe("es")
  })

  it("prefers an exact tag, then the same language", () => {
    expect(matchLocale(["pt-br"], config.locales)).toBe("pt-BR")
    expect(matchLocale(["pt-PT"], config.locales)).toBe("pt-BR")
    expect(matchLocale(["es-AR"], config.locales)).toBe("es")
    expect(matchLocale(["fr", "*"], config.locales)).toBeUndefined()
  })

  it("skips language negotiation when the cookie matches", () => {
    const reads: string[] = []
    const locale = resolveRequestLocale({ get(name) {
      reads.push(name)
      return name === "cookie" ? "locale=es" : null
    } }, config)
    expect(locale).toBe("es")
    expect(reads).toEqual(["cookie"])
  })

  it("reads the cookie before the browser languages", () => {
    const headers = (values: Record<string, string>) => new Headers(values)
    expect(resolveRequestLocale(headers({ "accept-language": "es" }), config)).toBe("es")
    expect(resolveRequestLocale(headers({ "accept-language": "es", "cookie": "locale=pt-BR" }), config)).toBe("pt-BR")
    expect(resolveRequestLocale(headers({ "cookie": "locale=xx" }), config)).toBe("en")
  })
})

describe("server scope", () => {
  it("gives concurrent requests their own locale", async () => {
    const context = new AsyncLocalStorage<object>()
    const hooks: ((event: { req: Request, context: Record<string, unknown> }) => void)[] = []
    installI18nServer({ hooks: { hook: (name: string, callback: (...args: never[]) => unknown) => name === "request" && hooks.push(callback as (event: { req: Request, context: Record<string, unknown> }) => void) } }, {
      config: { ...config, catalogs: {} },
      messages: { en: {}, es: { greeting: "Hola" }, "pt-BR": { greeting: "Olá" } },
      current: () => context.getStore(),
    })
    const handle = (language: string) => {
      const event = { req: new Request("http://app.test/", { headers: { "accept-language": language } }), context: {} }
      return context.run(event, async () => {
        for (const hook of hooks) hook(event)
        await new Promise(resolve => setTimeout(resolve, Math.random() * 10))
        return `${getLocale()}:${translate({ id: "greeting", message: "Hello" })}`
      })
    }
    const switched = { req: new Request("http://app.test/"), context: {} }
    expect(await context.run(switched, async () => {
      for (const hook of hooks) hook(switched)
      await setLocale("es")
      return `${getLocale()}:${translate({ id: "greeting", message: "Hello" })}`
    })).toBe("es:Hola")
    const languages = Array.from({ length: 30 }, (_, index) => ["en", "es", "pt-BR"][index % 3]!)
    expect(await Promise.all(languages.map(handle))).toEqual(languages.map(language => `${language}:${{ en: "Hello", es: "Hola", "pt-BR": "Olá" }[language]}`))

    const nodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    const untranslated = { req: new Request("http://app.test/", { headers: { "accept-language": "es" } }), context: {} }
    expect(context.run(untranslated, () => {
      for (const hook of hooks) hook(untranslated)
      return translate({ id: "missing", message: "{count, plural, one {# agent} other {# agents}}", values: { count: 2 } })
    })).toBe("2 agents")
    process.env.NODE_ENV = nodeEnv
    const switchRequest = (language: string) => {
      const event = { req: new Request("http://app.test/"), context: {} }
      return context.run(event, async () => {
        for (const hook of hooks) hook(event)
        await setLocale(language)
        return `${getLocale()}:${translate({ id: "greeting", message: "Hello" })}`
      })
    }
    expect(await Promise.all([switchRequest("es"), switchRequest("pt-BR")])).toEqual(["es:Hola", "pt-BR:Olá"])
  })
})

describe("server cache key", () => {
  it("writes the request locale to x-vitehub-locale and turns that Vary into Cookie and Accept-Language", async () => {
    const context = new AsyncLocalStorage<object>()
    type Event = { req: Request, context: Record<string, unknown> }
    let onRequest: (event: Event) => unknown
    let read: (request: Request) => Promise<Response>
    const app = {
      hooks: { hook: (_name: "request", callback: (event: Event) => unknown) => { onRequest = callback } },
      fetch: (request: Request) => read(request),
    }
    installI18nServer(app, { config: { ...config, catalogs: {} }, messages: {}, current: () => context.getStore() })
    const vary = async (request: Request, response: Response, translate: boolean) => {
      const event = { req: request, context: {} }
      read = () => context.run(event, async () => {
        await onRequest(event)
        if (translate) getLocale()
        return response
      })
      const result = await app.fetch(request)
      return [event.req.headers.get("x-vitehub-locale"), result.headers.get("vary")]
    }
    const forged = { "accept-language": "pt-BR", "x-vitehub-locale": "es" }
    expect(await vary(new Request("http://app.test/", { headers: forged }), new Response("cached", { headers: { vary: "X-Vitehub-Locale, Origin" } }), false)).toEqual(["pt-BR", "Origin, cookie, accept-language"])
    expect(await vary(new Request("http://app.test/", { headers: { cookie: "locale=es" } }), new Response("translated"), true)).toEqual(["es", "cookie, accept-language"])
    expect(await vary(new Request("http://app.test/"), new Response("plain"), false)).toEqual(["en", null])
    expect(await vary(new Request("http://app.test/"), new Response("any", { headers: { vary: "*" } }), true)).toEqual(["en", "*"])
    const fetched = await fetch("data:text/plain,translated")
    expect(await vary(new Request("http://app.test/"), fetched, true)).toEqual(["en", "cookie, accept-language"])
  })

  it("defers Lingui instantiation until a request accesses translations", async () => {
    const context = new AsyncLocalStorage<object>()
    let onRequest!: (event: { req: Request, context: Record<string, unknown> }) => unknown
    const app = {
      hooks: { hook: (_name: "request", callback: (event: { req: Request, context: Record<string, unknown> }) => unknown) => { onRequest = callback } },
    }
    installI18nServer(app, { config: { ...config, catalogs: {} }, messages: { en: {}, es: { greeting: "Hola" } }, current: () => context.getStore() })
    const untouched = { req: new Request("http://app.test/", { headers: { "accept-language": "es" } }), context: {} as Record<string, unknown> }
    await onRequest(untouched)
    expect(untouched.req.headers.get("x-vitehub-locale")).toBe("es")
    expect(Object.hasOwn(untouched.context, "vitehubI18n")).toBe(false)
    const lazyInstance = getRequestI18n(untouched)
    expect(lazyInstance?.locale).toBe("es")
    expect(untouched.context.vitehubI18n).toBe(lazyInstance)
    expect(getRequestI18n(untouched)).toBe(lazyInstance)
  })
})

describe("runtime", () => {
  it.each([
    { cookie: "locale=es", languages: ["en"], locale: "es" },
    { cookie: "", languages: ["es-MX"], locale: "es" },
    { cookie: "", languages: ["fr"], locale: "en" },
  ])("sets the initial document language to $locale for $cookie and $languages", async ({ cookie, languages, locale }) => {
    configureI18n({ ...config, catalogs: { es: async () => ({ messages: { greeting: "Hola" } }) } })
    const page = { cookie, documentElement: { lang: "en" } }
    vi.stubGlobal("document", page)
    vi.stubGlobal("navigator", { languages })
    try {
      await activateLocale(getI18n(), resolveBrowserLocale(config))
      expect(getLocale()).toBe(locale)
      expect(translate({ id: "greeting", message: "Hello" })).toBe(locale === "es" ? "Hola" : "Hello")
      expect(page.documentElement.lang).toBe(locale)
      expect(page.cookie).toBe(cookie)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("keeps the latest locale selection when an earlier catalog loads last", async () => {
    const spanish = delayedCatalog()
    const portuguese = delayedCatalog()
    configureI18n({
      ...config,
      catalogs: { es: () => spanish.promise, "pt-BR": () => portuguese.promise },
    })
    const page = { cookie: "", documentElement: { lang: "en" } }
    vi.stubGlobal("document", page)
    try {
      const earlier = setLocale("es")
      const latest = setLocale("pt-BR")
      portuguese.resolve({ messages: { greeting: "Olá" } })
      expect(await latest).toEqual([undefined, "pt-BR"])
      expect(getLocale()).toBe("pt-BR")
      const cookie = page.cookie
      expect(cookie).toContain("locale=pt-BR;")
      spanish.resolve({ messages: { greeting: "Hola" } })
      const [error, locale] = await earlier
      expect(locale).toBeUndefined()
      expect(error).toMatchObject({ code: "I18N_LOCALE_SUPERSEDED", docs: "https://vitehub.dev/docs/i18n/diagnostics/i18n_locale_superseded" })
      expect(getLocale()).toBe("pt-BR")
      expect(translate({ id: "greeting" })).toBe("Olá")
      expect(page.cookie).toBe(cookie)
      expect(page.documentElement.lang).toBe("pt-BR")
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("returns an error result for a locale that the app does not configure", async () => {
    const [error, locale] = await setLocale("fr")
    expect(locale).toBeUndefined()
    expect(error).toMatchObject({ code: "I18N_UNKNOWN_LOCALE", docs: "https://vitehub.dev/docs/i18n/diagnostics/i18n_unknown_locale" })
  })

  it("throws a clear error when a macro runs without the build", () => {
    expect(() => t`Hello`).toThrow(expect.objectContaining({ code: "I18N_MACRO_NOT_COMPILED" }))
  })
})
