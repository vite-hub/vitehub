// oxlint-disable-next-line typescript/triple-slash-reference -- Declares the client module that the Vite plugin generates.
/// <reference path="./virtual.d.ts" preserve="true" />
import "virtual:vite-hub/i18n/client"
import { createLingui, Trans } from "@lingui/vue"
import { hasInjectionContext, inject, readonly, shallowRef } from "vue"

import { activateLocale, getI18n, getI18nConfig, getLocales, resolveBrowserLocale, setI18nAppScope, setI18nTracker, setLocale, setLocaleFor } from "./runtime.ts"

import type { I18n, MessageDescriptor } from "@lingui/core"
import type { App, ComponentCustomProperties, InjectionKey, Plugin, Ref } from "vue"

export interface LocaleState {
  /** The active locale. Templates that read it re-render when it changes. */
  locale: Readonly<Ref<string>>
  /** The configured locales. The first one is the source locale. */
  locales: readonly string[]
  /** Switch to another locale and save the choice in a cookie. */
  setLocale: typeof setLocale
}

interface VueI18nContext {
  i18n: I18n
  locale: Ref<string>
  proxy?: I18n
}

const runtimeStateKey = Symbol.for("vite-hub.i18n.state")
const localeKey: InjectionKey<LocaleState> = Symbol("vite-hub.i18n.locale")
const instanceKey: InjectionKey<VueI18nContext> = Symbol.for("vite-hub.i18n.instance")

const activeLocale = shallowRef<string>()
const unboundProxies = new WeakMap<I18n, I18n>()
const boundMethods = new WeakMap<I18n, Map<PropertyKey, unknown>>()

interface RuntimePoolHost {
  shared?: WeakMap<I18n, () => I18n>
  forkShared?: (target: I18n) => I18n | undefined
}

function runtimePoolHost(): RuntimePoolHost | undefined {
  // SAFETY: globalThis stores the process-wide i18n runtime state under Symbol.for("vite-hub.i18n.state").
  return (globalThis as typeof globalThis & { [runtimeStateKey]?: RuntimePoolHost })[runtimeStateKey]
}

function isSharedI18n(instance: I18n): boolean {
  return runtimePoolHost()?.shared?.has(instance) === true
}

function forkSharedI18n(target: I18n): I18n | undefined {
  const host = runtimePoolHost()
  const factory = host?.shared?.get(target)
  if (!factory) return undefined
  return host?.forkShared?.(target) ?? factory()
}

function readCachedProperty(target: I18n, key: PropertyKey): unknown {
  const value: unknown = Reflect.get(target, key, target)
  if (typeof value !== "function") return value
  let cache = boundMethods.get(target)
  if (!cache) boundMethods.set(target, cache = new Map())
  let bound = cache.get(key)
  if (bound === undefined) {
    bound = value.bind(target)
    cache.set(key, bound)
  }
  return bound
}

function createContextProxy(context: VueI18nContext): I18n {
  return new Proxy(context.i18n, {
    get(_target, key) {
      void context.locale.value
      return readCachedProperty(context.i18n, key)
    },
  })
}

/**
 * Translate a compiled template message. The build calls it for ``t`...` `` in a template when `<script setup>`
 * also imports `t`. Do not call it yourself.
 */
export function translateInTemplate(descriptor: MessageDescriptor): string {
  return getI18n()._(descriptor)
}

setI18nAppScope(() => {
  const context = hasInjectionContext() ? inject(instanceKey, undefined) : undefined
  if (!context) return undefined
  void context.locale.value
  return context.i18n
})

/** The build captures the component's instance during setup for messages in computed values and callbacks. */
export function useI18n(): I18n {
  const context = hasInjectionContext() ? inject(instanceKey, undefined) : undefined
  if (context) {
    return context.proxy ??= createContextProxy(context)
  }
  const target = getI18n()
  let proxy = unboundProxies.get(target)
  if (!proxy) {
    proxy = new Proxy(target, {
      get(obj, key) {
        void activeLocale.value
        return readCachedProperty(obj, key)
      },
    })
    unboundProxies.set(target, proxy)
  }
  return proxy
}

setI18nTracker(() => {
  void activeLocale.value
})

/**
 * Install messages in a Vue app: `t` and `<Trans>` work in every template without an import.
 * Pass `i18n` to use a specific instance, such as the instance of a server request.
 */
export function i18nPlugin(options: { i18n?: I18n } = {}): Plugin {
  return {
    install(app: App) {
      const initial = options.i18n ?? getI18n()
      const locale = shallowRef(initial.locale)
      const context: VueI18nContext = { i18n: initial, locale }
      app.provide(instanceKey, context)
      const subscribe = (instance: I18n) => {
        instance.on("change", () => {
          locale.value = instance.locale
          activeLocale.value = instance.locale
        })
      }
      if (!isSharedI18n(initial)) subscribe(initial)
      app.use(createLingui({ i18n: initial }))
      app.component("Trans", Trans)
      // SAFETY: the build compiles each ``t`...` `` call in a template to `t(descriptor)`, so the runtime receives a descriptor.
      app.config.globalProperties.t = ((descriptor: MessageDescriptor) => {
        void locale.value
        return context.i18n._(descriptor)
      }) as unknown as ComponentCustomProperties["t"]
      app.provide(localeKey, {
        locale: readonly(locale),
        locales: getLocales(),
        setLocale: (nextLocale) => {
          if (isSharedI18n(context.i18n)) {
            const forked = forkSharedI18n(context.i18n)
            if (forked) {
              context.i18n = forked
              subscribe(forked)
            }
          }
          return setLocaleFor(context.i18n, nextLocale)
        },
      })
    },
  }
}

/**
 * Pick the browser locale, load its catalog, and return the Vue plugin. Use it in a Vite app:
 * `createApp(App).use(await createI18n()).mount("#app")`. Nuxt apps get it from `vite-hub/nuxt`.
 */
export async function createI18n(): Promise<Plugin> {
  const config = getI18nConfig()
  const i18n = getI18n()
  if (config) await activateLocale(i18n, resolveBrowserLocale(config))
  return i18nPlugin({ i18n })
}

/** The active locale and a way to change it. */
export function useLocale(): LocaleState {
  const state = inject(localeKey, undefined)
  if (state) return state
  return { locale: readonly(shallowRef(getI18n().locale)), locales: getLocales(), setLocale }
}

declare module "vue" {
  interface ComponentCustomProperties {
    t: (strings: TemplateStringsArray, ...values: unknown[]) => string
  }
}
