import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { format } from "node:util"
import { kv } from "@vite-hub/kv"
import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"
import { beforeEach, onTestFinished, vi } from "vitest"

import { createFakeGitHub } from "../../../workspace/test/fake-github.ts"
import { registerContentKV, registerContentSnapshots } from "../../src/index.ts"

import type { MockInstance } from "vitest"
import type { FakeGitHub } from "../../../workspace/test/fake-github.ts"

export interface GitHubSourceTestOptions {
  contentKey?: string
  fake?: boolean
  owner?: string
  prefix?: string
  registerKV?: boolean
  repo?: string
  resetSnapshots?: boolean
  spyWarn?: boolean
  testMode?: boolean
  token?: string
  webhookSecret?: string
}

export interface GitHubSourceTestContext {
  downloads(): number
  readonly fake: FakeGitHub
  useFake(owner?: string, repo?: string): FakeGitHub
  readonly warn: MockInstance<typeof console.warn>
  warned(code: string): string[]
}

export function useGitHubSourceTest(options: GitHubSourceTestOptions = {}): GitHubSourceTestContext {
  let currentFake!: FakeGitHub
  let currentWarn!: MockInstance<typeof console.warn>

  function useFake(owner = options.owner ?? "acme", repo = options.repo ?? "docs"): FakeGitHub {
    currentFake = createFakeGitHub({ owner, repo })
    vi.stubGlobal("fetch", vi.fn(currentFake.fetch))
    return currentFake
  }

  const fake = new Proxy({} as FakeGitHub, {
    get(_target, prop) {
      const value = Reflect.get(currentFake, prop, currentFake)
      return typeof value === "function" ? value.bind(currentFake) : value
    },
    set(_target, prop, value) {
      return Reflect.set(currentFake, prop, value, currentFake)
    },
    has(_target, prop) {
      return Reflect.has(currentFake, prop)
    },
    ownKeys() {
      return Reflect.ownKeys(currentFake)
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Reflect.getOwnPropertyDescriptor(currentFake, prop)
    },
  })

  beforeEach(async () => {
    const teardown: Array<() => Promise<void> | void> = []
    onTestFinished(async () => {
      vi.useRealTimers()
      if (options.resetSnapshots) registerContentSnapshots({})
      if (options.registerKV !== false || options.resetSnapshots) registerContentKV(undefined)
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      for (const dispose of teardown.splice(0).reverse()) await dispose()
    })

    if (options.testMode !== false) {
      const root = await mkdtemp(join(tmpdir(), options.prefix ?? "vitehub-content-github-"))
      enableViteHubTestMode({ root })
      teardown.push(async () => {
        await enableViteHubTestMode({ root }).reset()
        Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
        await rm(root, { recursive: true, force: true })
      })
    }

    if (options.fake !== false) useFake()
    vi.stubEnv("VITEHUB_GITHUB_TOKEN", options.token ?? "token")
    vi.stubEnv("FORGES_GITHUB_TOKEN", "")
    if (options.contentKey !== undefined) vi.stubEnv("VITEHUB_CONTENT_KEY", options.contentKey)
    if (options.webhookSecret !== undefined) {
      vi.stubEnv("VITEHUB_GITHUB_WEBHOOK_SECRET", options.webhookSecret)
      vi.stubEnv("FORGES_GITHUB_WEBHOOK_SECRET", "")
    }
    if (options.spyWarn !== false) currentWarn = vi.spyOn(console, "warn").mockImplementation(() => {})
    if (options.registerKV !== false) registerContentKV(kv)
  })

  return {
    fake,
    get warn() {
      return currentWarn
    },
    useFake,
    downloads() {
      return currentFake.requests.filter(request => /\/tarball\/|\/tar\.gz\//.test(request.path)).length
    },
    warned(code: string) {
      return currentWarn.mock.calls.map(args => format(...args)).filter(message => message.includes(code))
    },
  }
}
