import { createSyncLive } from "../src/client/live.ts"
import { createSyncStore } from "../src/client/store.ts"
import { createMemoryStorage } from "../src/client/storage.ts"
import { syncLiveRoute, syncRoute } from "../src/protocol.ts"
import { createFakeSyncServer } from "./client-fake-server.ts"

import type { SyncEnvironment, SyncEvent, SyncMessage } from "../src/client/environment.ts"
import type { SyncLive } from "../src/client/live.ts"
import type { SyncValues } from "../src/protocol.ts"
import type { SyncStorage } from "../src/client/storage.ts"
import type { SyncOptimisticAction, SyncPage } from "../src/client/store.ts"
import type { SyncOptimisticActions, SyncStore } from "../src/client/types.ts"
import type { FakeSyncServer } from "./client-fake-server.ts"

export interface FakeBrowser extends SyncEnvironment {
  visible: boolean
  online: boolean
  emit: (event: SyncEvent) => void
  timers: { ms: number, task: () => void }[]
  fire: () => number[]
}

export interface FakeBus {
  tabs: Set<(message: SyncMessage) => void>
  locks: Map<string, Promise<unknown>>
}

export function createFakeBus(): FakeBus {
  return { tabs: new Set(), locks: new Map() }
}

export function createFakeBrowser(bus: FakeBus = createFakeBus()): FakeBrowser {
  const listeners = new Set<(event: SyncEvent) => void>()
  const own = new Set<(message: SyncMessage) => void>()
  const browser: FakeBrowser = {
    visible: true,
    online: true,
    emit(event) {
      if (event === "online") browser.online = true
      if (event === "offline") browser.online = false
      if (event === "visible") browser.visible = true
      if (event === "hidden") browser.visible = false
      for (const listener of listeners) listener(event)
    },
    listen(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    isVisible: () => browser.visible,
    isOnline: () => browser.online,
    async lock(name, task) {
      const previous = bus.locks.get(name) ?? Promise.resolve()
      const current = previous.catch(() => undefined).then(task)
      bus.locks.set(name, current)
      return current
    },
    lead(name, task) {
      const controller = new AbortController()
      void browser.lock(name, () => controller.signal.aborted ? Promise.resolve() : task(controller.signal))
      return () => controller.abort()
    },
    post(message) {
      for (const tab of bus.tabs) {
        if (!own.has(tab)) queueMicrotask(() => tab(structuredClone(message)))
      }
    },
    receive(listener) {
      own.add(listener)
      bus.tabs.add(listener)
      return () => {
        own.delete(listener)
        bus.tabs.delete(listener)
      }
    },
    random: () => 0.5,
    timers: [],
    schedule(task, ms) {
      const timer = { ms, task }
      browser.timers.push(timer)
      return () => {
        browser.timers = browser.timers.filter(item => item !== timer)
      }
    },
    fire() {
      const due = browser.timers.splice(0)
      for (const timer of due) timer.task()
      return due.map(timer => timer.ms)
    },
  }
  return browser
}

export interface Tab {
  store: SyncStore<Todo, TodoActions>
  browser: FakeBrowser
  live: SyncLive
}

export interface Todo {
  id: string
  ownerId: string
  title: string
  done?: boolean
  teamId?: string
  listId?: string
}

export interface TodoActions {
  complete: { id: string }
  add: { id?: string, title: string }
  archive: Record<string, never>
}

export interface OpenOptions {
  name?: string
  interval?: number | false
  fetch?: typeof fetch
  storage?: SyncStorage
  where?: SyncValues
  actions?: SyncOptimisticActions<Todo, TodoActions>
  tab?: Tab
  page?: SyncPage
}

export interface Harness {
  server: FakeSyncServer
  storage: SyncStorage
  bus: FakeBus
  page: SyncPage
  open: (options?: OpenOptions) => Tab
  close: () => void
}

export function createHarness(): Harness {
  const server = createFakeSyncServer()
  const storage = createMemoryStorage()
  const bus = createFakeBus()
  const page: SyncPage = { stores: new Set(), version: 0 }
  const stores: SyncStore<Todo, TodoActions>[] = []
  return {
    server,
    storage,
    bus,
    page,
    open(options = {}) {
      const browser = options.tab?.browser ?? createFakeBrowser(bus)
      const fetch = options.fetch ?? server.fetch
      const live = options.tab?.live ?? createSyncLive({ url: syncLiveRoute, fetch, environment: browser })
      const name = options.name ?? "todos"
      const store = createSyncStore<Todo, TodoActions>(name, {
        url: syncRoute(name),
        page: options.page ?? page,
        ...(options.where ? { where: options.where } : {}),
        ...(options.actions ? { actions: options.actions as Record<string, SyncOptimisticAction> } : {}),
        fetch,
        storage: options.storage ?? storage,
        environment: browser,
        live,
        interval: options.interval ?? false,
      })
      stores.push(store)
      return { store, browser, live }
    },
    close() {
      for (const store of stores.splice(0)) store.destroy()
    },
  }
}

export async function until(check: () => boolean, timeout = 2000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error("The condition did not become true in time.")
    await new Promise(resolve => setTimeout(resolve, 1))
  }
}
