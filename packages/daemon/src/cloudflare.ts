/*
 * Runs Daemons on Cloudflare. One SQLite Durable Object `ViteHubDaemon` holds one Daemon and runs it with the Node
 * host and a Lease in memory, because the object is the only holder. Metadata (`meta`) and the JSON state (`state`)
 * are stored separately and cached in Durable Object memory so heartbeats never read or rewrite the state blob.
 * The Worker calls `ensure()` once per isolate, and an alarm starts `run()` again after a deploy or an eviction.
 * Cloudflare stops an object with no warning, so `onStop()` runs only on `restart()`.
 */
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { isRecord } from "@vite-hub/internal/object"
import { createMemoryLeaseStore } from "@vite-hub/runtime"

import { daemonErrors } from "./errors.ts"
import { daemonTiming, installDaemonHost, startDaemonHost } from "./runtime.ts"
import { applyDaemonMetadataPatch, parseDaemonRecord } from "./store.ts"

import type { DaemonDefinition } from "./index.ts"
import type { DaemonHost, DaemonTiming } from "./runtime.ts"
import type { DaemonRecord, DaemonStore } from "./store.ts"

/** The Durable Object binding that the Cloudflare build adds to `wrangler.json`. */
export const daemonBinding = "VITEHUB_DAEMON"
/** The Durable Object class that the Worker exports. One object runs one Daemon. */
export const daemonClassName = "ViteHubDaemon"
/** The `wrangler.json` migration that creates the SQLite Durable Object class. */
export const daemonMigrationTag = "vitehub-daemon-v1"
/** How often the alarm of each object starts `run()` again when the object was dropped. */
export const daemonAlarmMs = 30_000

/** The parts of `DurableObjectState` that a Daemon object uses. */
export interface DaemonObjectState {
  id: { toString(): string }
  storage: {
    get(key: string): Promise<unknown>
    put(key: string, value: unknown): Promise<void>
    delete?(key: string): Promise<boolean>
    getAlarm(): Promise<number | null>
    setAlarm(time: number): Promise<void>
  }
}

/** The RPC methods of a Daemon object. */
export interface DaemonObject {
  /** Starts `run()` when it does not run in this object, and sets the alarm. */
  ensure(name: string): Promise<void>
  /** Starts `run()` again when Cloudflare dropped the object, and sets the next alarm. */
  alarm(): Promise<void>
  /** Aborts `signal`, runs the `onStop()` callbacks, and starts `run()` again. */
  restart(name: string): Promise<"now" | "requested">
  read(): Promise<DaemonRecord | undefined>
  readMetadata?(): Promise<Omit<DaemonRecord, "state"> | undefined>
}

export interface DaemonObjectOptions {
  daemons: Record<string, DaemonDefinition>
  timing?: Partial<DaemonTiming>
  /** Default: `daemonAlarmMs`. */
  alarmMs?: number
}

function hasMetadataFields(patch: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(patch)) {
    if (key !== "state" && value !== undefined) return true
  }
  return false
}

function createObjectStore(storage: DaemonObjectState["storage"]): DaemonStore {
  let queue: Promise<void> = Promise.resolve()
  let legacy = false
  let metaLoaded = false
  let cachedMeta: Omit<DaemonRecord, "state"> | undefined
  let stateLoaded = false
  let cachedState: string | undefined

  async function loadMeta(): Promise<Omit<DaemonRecord, "state"> | undefined> {
    if (metaLoaded) return cachedMeta
    const rawMeta = await storage.get("meta")
    if (rawMeta !== undefined) {
      const parsed = parseDaemonRecord(rawMeta)
      if (parsed) {
        const { state, ...meta } = parsed
        cachedMeta = meta
        if (state !== undefined) {
          cachedState = state
          stateLoaded = true
        }
      }
      metaLoaded = true
      return cachedMeta
    }
    const rawLegacy = await storage.get("record")
    if (rawLegacy !== undefined) {
      const parsed = parseDaemonRecord(rawLegacy)
      if (parsed) {
        const { state, ...meta } = parsed
        legacy = true
        cachedMeta = meta
        cachedState = state
        stateLoaded = true
      }
    }
    metaLoaded = true
    return cachedMeta
  }

  async function saveMeta(meta: Omit<DaemonRecord, "state">, stateWritten = false) {
    if (legacy && !stateWritten && cachedState !== undefined) await storage.put("state", cachedState)
    await storage.put("meta", meta)
    legacy = false
    cachedMeta = meta
  }

  async function loadState(): Promise<string | undefined> {
    if (stateLoaded) return cachedState
    if (!metaLoaded) await loadMeta()
    if (stateLoaded) return cachedState
    const raw = await storage.get("state")
    cachedState = typeof raw === "string" ? raw : undefined
    stateLoaded = true
    return cachedState
  }

  async function readMetadata(): Promise<Omit<DaemonRecord, "state"> | undefined> {
    const meta = await loadMeta()
    return meta ? { ...meta } : undefined
  }

  async function read(): Promise<DaemonRecord | undefined> {
    const meta = await loadMeta()
    if (!meta) return undefined
    const state = await loadState()
    return state === undefined ? { ...meta } : { ...meta, state }
  }

  return {
    read,
    readMetadata,
    write(_name, patch) {
      queue = queue.catch(() => undefined).then(async () => {
        const meta = await loadMeta()
        const writesMeta = hasMetadataFields(patch) || meta === undefined
        const writesState = patch.state !== undefined
        if (writesState) {
          if (patch.state === null) {
            cachedState = undefined
            stateLoaded = true
            if (storage.delete) await storage.delete("state")
            else await storage.put("state", null)
          }
          else {
            cachedState = patch.state
            stateLoaded = true
            await storage.put("state", patch.state)
          }
        }
        if (writesMeta || legacy) {
          const nextMeta = applyDaemonMetadataPatch(meta, patch)
          await saveMeta(nextMeta, writesState)
        }
      })
      return queue
    },
    heartbeat(_name, heartbeatAt) {
      const result = queue.catch(() => undefined).then(async () => {
        const meta = await loadMeta()
        const nextMeta = applyDaemonMetadataPatch(meta, { heartbeatAt })
        await saveMeta(nextMeta)
        return { written: true, restartRequestedAt: nextMeta.restartRequestedAt }
      })
      queue = result.then(() => undefined, () => undefined)
      return result
    },
  }
}

/**
 * The work of one Daemon object. The object is the only holder of its Daemon, so it runs the Node host with a Lease
 * in memory, and keeps the record and the state in Durable Object storage.
 */
export function createDaemonObject(state: DaemonObjectState, options: DaemonObjectOptions, env?: Record<string, unknown>): DaemonObject {
  const alarmMs = options.alarmMs ?? daemonAlarmMs
  const store = createObjectStore(state.storage)
  let host: DaemonHost | undefined
  let cachedName: string | undefined

  function findDefinition(name: string) {
    return Object.hasOwn(options.daemons, name) ? options.daemons[name] : undefined
  }

  async function runs(definition: DaemonDefinition | undefined): Promise<boolean> {
    return definition?.instances !== 0 && await runWithActiveCloudflareEnv(env, () => definition?.disabled?.()) === undefined
  }

  async function start(name: string): Promise<DaemonHost> {
    if (host) return host
    const definition = findDefinition(name)
    if (!definition) throw daemonErrors.DAEMON_NOT_FOUND({ name })
    if (cachedName !== name) {
      await state.storage.put("name", name)
      cachedName = name
    }
    host = runWithActiveCloudflareEnv(env, () => startDaemonHost({ name, definition, store, leases: createMemoryLeaseStore(), owner: state.id.toString(), timing: options.timing }))
    return host
  }

  return {
    async ensure(name) {
      if (!await runs(findDefinition(name))) return
      await start(name)
      if (await state.storage.getAlarm() === null) await state.storage.setAlarm(Date.now() + alarmMs)
    },
    async alarm() {
      const name = cachedName ?? await state.storage.get("name")
      if (typeof name !== "string") return
      cachedName = name
      const definition = findDefinition(name)
      if (!definition || !await runs(definition)) return
      await start(name)
      await state.storage.setAlarm(Date.now() + alarmMs)
    },
    async restart(name) {
      const current = await start(name)
      return await runWithActiveCloudflareEnv(env, () => current.restart())
    },
    read: () => store.read(""),
    readMetadata: () => store.readMetadata!(""),
  }
}

/** The `DurableObject` class of `cloudflare:workers`. */
export type DurableObjectBase = new (state: DaemonObjectState, env: unknown) => object

/**
 * The `ViteHubDaemon` Durable Object class. The generated Worker passes `DurableObject` from `cloudflare:workers`, so
 * the Worker can call the methods over RPC.
 */
export function createDaemonObjectClass(Base: DurableObjectBase, options: DaemonObjectOptions): new (state: DaemonObjectState, env: unknown) => DaemonObject {
  return class ViteHubDaemon extends Base implements DaemonObject {
    readonly #daemon: DaemonObject

    constructor(state: DaemonObjectState, env: unknown) {
      super(state, env)
      this.#daemon = createDaemonObject(state, options, isRecord(env) ? env : undefined)
    }

    ensure(name: string) {
      return this.#daemon.ensure(name)
    }

    alarm() {
      return this.#daemon.alarm()
    }

    restart(name: string) {
      return this.#daemon.restart(name)
    }

    read() {
      return this.#daemon.read()
    }

    readMetadata() {
      return this.#daemon.readMetadata!()
    }
  }
}

interface DaemonNamespace {
  idFromName(name: string): { toString(): string }
  get(id: { toString(): string }): DaemonObject
}

/** The Cloudflare part of a Worker event, as Nitro passes it: the bindings and the execution context. */
export interface DaemonWorkerEvent {
  env: Record<string, unknown>
  context: { waitUntil(promise: Promise<unknown>): void }
}

export interface StartCloudflareDaemonsOptions {
  daemons: Record<string, DaemonDefinition>
}

/**
 * Connects the Worker to the Daemon objects. The first Worker event of each isolate calls `ensure()` on the object of
 * each Daemon. The `daemon.*` operations read and restart the objects.
 */
export function startCloudflareDaemons(options: StartCloudflareDaemonsOptions): (event: DaemonWorkerEvent) => void {
  let namespace: DaemonNamespace | undefined
  const id = (name: string) => namespace!.idFromName(name)
  const stub = (name: string) => namespace!.get(id(name))
  const enabled: [string, DaemonDefinition][] = []
  const reasons = new Map<string, string>()
  const checks = new Map<string, Promise<string | undefined>>()
  for (const [name, definition] of Object.entries(options.daemons)) {
    const disabled = definition.instances === 0
    if (!disabled) enabled.push([name, definition])
    installDaemonHost({
      name,
      definition,
      read: async () => {
        await checks.get(name)
        return await stub(name).read()
      },
      readMetadata: async () => {
        await checks.get(name)
        const current = stub(name)
        return current.readMetadata ? await current.readMetadata() : await current.read()
      },
      heartbeatMs: daemonTiming.heartbeatMs,
      gracefulStop: false,
      get owner() {
        return id(name).toString()
      },
      role: () => disabled || reasons.has(name) ? "off" : "holder",
      disabled: () => reasons.get(name),
      holder: () => disabled || reasons.has(name) ? undefined : id(name).toString(),
      restart: () => stub(name).restart(name),
      stop: async () => {},
    })
  }
  let ensured = false
  return (event) => {
    // SAFETY: the Cloudflare build binds `VITEHUB_DAEMON` to the `ViteHubDaemon` class.
    namespace ??= event.env[daemonBinding] as DaemonNamespace
    if (ensured || !enabled.length) return
    ensured = true
    event.context.waitUntil(runWithActiveCloudflareEnv(event.env, () => Promise.all(enabled.map(async ([name, definition]) => {
      const check = Promise.resolve().then(async () => {
        const reason = await definition.disabled?.()
        if (reason !== undefined) {
          if (!reasons.has(name)) console.info(`[vitehub:daemon] ${name} is off.${reason ? ` ${reason}` : ""}`)
          reasons.set(name, reason)
        }
        return reason
      })
      checks.set(name, check)
      if (await check === undefined) await stub(name).ensure(name)
    }))).catch((error: unknown) => {
      ensured = false
      console.error("[vitehub:daemon] Could not start the Daemon objects:", error)
    }))
  }
}
