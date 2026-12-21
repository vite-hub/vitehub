import { onTestFinished } from "vitest"

import { apiKey } from "../../src/api-key.ts"
import { defineConnection } from "../../src/definition.ts"
import { createConnectionsRuntime } from "../../src/runtime.ts"
import { createChatGPTFake } from "../chatgpt-fake.ts"
import { connect, createStore, createTestRuntime, mailConnection } from "../helpers.ts"

import type { ConnectionsRuntime } from "../../src/runtime.ts"
import type { ConnectionStore } from "../../src/store.ts"
import type { ConnectionApiKeyProvider, ConnectionDefinition } from "../../src/types.ts"
import type { TestRuntime } from "../helpers.ts"

export const MAIL_LABELS_URL = "https://mail.example.com/mail/v1/users/me/labels"
export const MAIL_MODIFY_URL = "https://mail.example.com/mail/v1/users/me/messages/m1/modify"
export const MAIL_REDIRECT_URI = "http://127.0.0.1:8976/callback"
export const AUTH_TOKEN_URL = "https://auth.example.com/token"
export const AUTH_REVOKE_URL = "https://auth.example.com/revoke"
export const API_ITEMS_URL = "https://api.example.com/items"

export async function connectMail(
  definition: ConnectionDefinition | (() => Promise<unknown>) = mailConnection(),
  token: Record<string, unknown> = {},
  store?: ConnectionStore,
): Promise<TestRuntime> {
  const test = createTestRuntime(definition, store)
  await connect(test, token)
  return test
}

export function runtimeWith(
  test: TestRuntime,
  overrides: {
    definition?: ConnectionDefinition | (() => Promise<unknown>)
    definitions?: Record<string, ConnectionDefinition | (() => Promise<unknown>)>
    fetch?: typeof fetch
    store?: ConnectionStore
  } = {},
): ConnectionsRuntime {
  return createConnectionsRuntime({
    definitions: overrides.definitions ?? { mail: overrides.definition ?? mailConnection() },
    fetch: overrides.fetch ?? test.provider.fetch,
    now: () => test.now.value,
    store: overrides.store ?? test.store,
  })
}

export function runtimePair(
  test: TestRuntime,
  fetch: typeof globalThis.fetch = test.provider.fetch,
  definition: ConnectionDefinition = mailConnection(),
): [ConnectionsRuntime, ConnectionsRuntime] {
  const first = runtimeWith(test, { definition, fetch })
  const second = runtimeWith(test, { definition, fetch, store: { ...test.store } })
  return [first, second]
}

export function connectWith(
  test: TestRuntime,
  runtime: ConnectionsRuntime,
  token: Record<string, unknown> = {},
): Promise<void> {
  return connect({ ...test, runtime }, token)
}

export async function openChatGPTFake(now?: () => number) {
  const fake = await createChatGPTFake(now)
  onTestFinished(() => fake.close())
  return fake
}

export interface ApiKeyCall {
  body?: string
  headers: Headers
  method: string
  redirect?: RequestInit["redirect"]
  url: string
}

export function apiKeyRuntime<TStore extends ConnectionStore | (() => ConnectionStore) = ConnectionStore>(
  provider: ConnectionApiKeyProvider = apiKey({ origins: ["https://api.example.com"] }),
  options: {
    access?: ConnectionDefinition["access"]
    name?: string
    store?: TStore
  } = {},
) {
  const calls: ApiKeyCall[] = []
  const routes = new Map<string, () => Response>()
  const fetcher: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    calls.push({
      ...(init?.body ? { body: String(init.body) } : {}),
      headers: new Headers(init?.headers),
      method: init?.method ?? "GET",
      redirect: init?.redirect,
      url,
    })
    const route = routes.get(url)
    if (route) return route()
    return Response.json({ items: ["a"] })
  }
  const definition = defineConnection({ provider, ...(options.access ? { access: options.access } : {}) })
  const store = (options.store ?? createStore()) as TStore
  const runtime = createConnectionsRuntime({
    definitions: { [options.name ?? "executor"]: definition },
    fetch: fetcher,
    store,
  })
  return { calls, routes, runtime, store }
}

export function base64Url(input: string | ArrayBuffer): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input)
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}
