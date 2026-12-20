import type { Document, HTMLElement } from "happy-dom"
import { createApp, createRenderer, ssrContextKey, type App, type Component, type Plugin } from "vue"
import { createMemoryHistory, createRouter, type RouteLocationRaw, type RouteRecordRaw, type Router } from "vue-router"
import { onTestFinished } from "vitest"

export const noopRenderer = createRenderer({
  createComment: () => ({}),
  createElement: () => ({}),
  createText: () => ({}),
  insert() {},
  nextSibling: () => null,
  parentNode: () => null,
  patchProp() {},
  remove() {},
  setElementText() {},
  setText() {},
})

export function autoUnmount<T extends { unmount(): void }>(mounted: T): T {
  const unmount = mounted.unmount.bind(mounted)
  let active = true
  mounted.unmount = () => {
    if (!active) return
    active = false
    unmount()
  }
  onTestFinished(() => mounted.unmount())
  return mounted
}

export function mountHeadless<State extends object = Record<string, unknown>>(
  component: Component,
  props?: Record<string, unknown>,
  options: { plugins?: Plugin[], provide?: Record<PropertyKey, unknown>, render?: false } = {},
): { app: App, state: State } {
  const root = options.render === false ? component : { ...component, render: () => null }
  const app = noopRenderer.createApp(root, props)
  for (const plugin of options.plugins ?? []) app.use(plugin)
  app.provide(ssrContextKey, {})
  if (options.provide) {
    for (const key of Reflect.ownKeys(options.provide)) {
      app.provide(key as string | symbol, options.provide[key])
    }
  }
  const instance = app.mount({})
  autoUnmount(app)
  return { app, state: (instance.$ as unknown as { setupState: State }).setupState }
}

export async function memoryRouter(routes: RouteRecordRaw[], initial?: RouteLocationRaw): Promise<Router> {
  const router = createRouter({ history: createMemoryHistory(), routes })
  if (initial !== undefined) await router.push(initial)
  return router
}

export function mountDomApp(
  component: Component,
  props?: Record<string, unknown>,
  options: { components?: Record<string, Component>, plugins?: Plugin[] } = {},
): { app: App, root: HTMLElement } {
  const doc = Reflect.get(globalThis, "document") as unknown as Document
  const root = doc.createElement("div")
  doc.body.append(root)
  const app = createApp(component, props)
  for (const [name, stub] of Object.entries(options.components ?? {})) app.component(name, stub)
  for (const plugin of options.plugins ?? []) app.use(plugin)
  app.mount(root as unknown as Parameters<App["mount"]>[0])
  const unmount = app.unmount.bind(app)
  let active = true
  app.unmount = () => {
    if (!active) return
    active = false
    unmount()
    root.remove()
  }
  onTestFinished(() => app.unmount())
  return { app, root }
}

export function memoryStorage(entries: Record<string, string> = {}) {
  const values = new Map(Object.entries(entries))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, reject, resolve }
}
