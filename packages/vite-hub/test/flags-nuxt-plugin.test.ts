import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { afterEach, expect, it, vi } from "vitest"
import { nextTick, ref, watch } from "vue"

import { addFlagsPlugins } from "../src/internal/nuxt-user-plugins.ts"

const roots: string[] = []
const stubs = Symbol.for("vitehub.test.flags-plugin")

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true })
  Reflect.deleteProperty(globalThis, stubs)
})

it("reads the flags again at sign-out after a session read failed", async () => {
  const root = mkdtempSync(join(tmpdir(), "vitehub-flags-plugin-"))
  roots.push(root)
  await addFlagsPlugins({ options: {} }, root, { auth: true })
  const stub = join(root, "stub.mjs")
  writeFileSync(stub, `const stubs = globalThis[Symbol.for("vitehub.test.flags-plugin")]
export const watch = (...args) => stubs.watch(...args)
export const defineNuxtPlugin = plugin => plugin
export const useRuntimeConfig = () => ({ app: { baseURL: "/" } })
export const useState = () => ({ value: { values: {}, personal: true } })
export const createFlagsState = () => stubs.state
export const flagsStateKey = "flags"
export const useUserSession = () => stubs.session
`)
  const client = join(root, ".vitehub/flags/nuxt-plugin.client.mjs")
  const source = readFileSync(client, "utf8").replace(/from "(?:#imports|vite-hub\/flags\/vue|vite-hub\/auth\/vue)"/g, `from ${JSON.stringify(pathToFileURL(stub).href)}`)
  writeFileSync(client, source)
  const session = { ready: ref(true), error: ref<unknown>(null), user: ref<{ id: string } | null>({ id: "ada" }) }
  const state = { personal: true, refresh: vi.fn(async () => {}), switchUser: vi.fn(async () => {}) }
  Reflect.set(globalThis, stubs, { session, state, watch })
  const plugin = (await import(pathToFileURL(client).href)).default
  plugin.setup({ vueApp: { provide: () => {} }, payload: { serverRendered: true }, hooks: { hookOnce: () => {} } })
  session.error.value = new Error("offline")
  await nextTick()
  session.error.value = null
  session.user.value = null
  await nextTick()
  expect(state.switchUser).toHaveBeenCalledOnce()
  expect(state.refresh).not.toHaveBeenCalled()
})

async function renderServerFlags(routeRules: object | undefined, options: { userReadFails?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "vitehub-flags-plugin-"))
  roots.push(root)
  await addFlagsPlugins({ options: {} }, root, { auth: true })
  const stub = join(root, "stub.mjs")
  writeFileSync(stub, `const stubs = globalThis[Symbol.for("vitehub.test.flags-plugin")]
export const defineNuxtPlugin = plugin => plugin
export const useRequestEvent = () => stubs.event
export const useRuntimeConfig = () => ({ app: { baseURL: "/" } })
export const useState = (_key, init) => ({ value: init() })
export const readPublicFlags = async input => ({ flags: { newEditor: input === stubs.event }, signedIn: input === stubs.event })
export const readBrowserFlags = async input => stubs.userReadFails ? [new Error("Auth is down."), undefined] : [undefined, await readPublicFlags(input)]
export const createFlagsState = options => options.initial
export const flagsStateKey = "flags"
`)
  const server = join(root, ".vitehub/flags/nuxt-plugin.server.mjs")
  const source = readFileSync(server, "utf8").replace(/from "(?:#imports|vite-hub\/flags\/runtime|vite-hub\/flags\/vue)"/g, `from ${JSON.stringify(pathToFileURL(stub).href)}`)
  writeFileSync(server, source)
  Reflect.set(globalThis, stubs, { event: { context: { routeRules } }, userReadFails: options.userReadFails })
  const provide = vi.fn()
  await (await import(pathToFileURL(server).href)).default.setup({ vueApp: { provide } })
  return provide.mock.calls[0]
}

it.each([
  { name: "a route with no shared cache", routeRules: {}, personal: true },
  { name: "a swr route", routeRules: { cache: { swr: true, maxAge: 60 } }, personal: false },
  { name: "an isr route", routeRules: { isr: 60 }, personal: false },
  { name: "a request without route rules", routeRules: undefined, personal: false },
])("renders the server flags as personal only when the route rules allow it: $name", async ({ routeRules, personal }) => {
  expect(await renderServerFlags(routeRules)).toEqual(["flags", { values: { newEditor: personal }, personal }])
})

it("server render with a failing Auth read lets the client refresh", async () => {
  expect(await renderServerFlags({}, { userReadFails: true })).toEqual(["flags", { values: { newEditor: false }, personal: false }])
})
