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
