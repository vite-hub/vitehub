import { sql } from "drizzle-orm"
import { ViteHubError } from "@vite-hub/runtime"
import { createDatabaseEnvStore, envSqlRunner, envTableStatements, listDatabaseEnvNamespaces } from "vite-hub/env/database"
import { importSealKey, sealKeyId, unsealWithKey } from "vite-hub/env/seal"

import type { SQL } from "drizzle-orm"
import type { EnvActivity, EnvActor } from "vite-hub/env/bridge"
import type { DatabaseEnvStore, EnvDatabase, EnvSqlBatchStatement, EnvSqlRunner } from "vite-hub/env/database"
import type { SealKey } from "vite-hub/env/seal"

/**
 * Env values in a Console. Whoever runs a Console can read the values that it stores, so it stores none until its
 * operator turns them on.
 */
export const envValuesVariable = "VITEHUB_CONSOLE_ENV_VALUES"

/** The 32-byte AES-GCM key of the stored values: 64 hex digits, or base64. It is not `VITEHUB_CONSOLE_SECRET`. */
export const envKeyVariable = "VITEHUB_CONSOLE_ENV_KEY"

/**
 * The keyring for a rotation, in place of `VITEHUB_CONSOLE_ENV_KEY`: comma-separated keys, the current key first, then
 * the previous keys. New writes use the first key. A value that a previous key sealed still reads.
 */
export const envKeysVariable = "VITEHUB_CONSOLE_ENV_KEYS"

/** Every project has these stages. Other stages appear when they hold a value. */
export const defaultEnvStages: readonly string[] = ["production", "preview"]

/** A stage is also the suffix of a `.env.<stage>` file, so it stays a plain file name. */
export const envStagePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/

/** The names that a shell and a `.env` file accept. */
export const envNamePattern = /^[A-Z_a-z]\w{0,255}$/

/** 64 KiB, larger than any real env value. */
export const maxEnvValueLength = 65_536

export type ConsoleEnvConfig =
  | { state: "off" }
  | { state: "on", keys: Uint8Array[] }
  | { state: "misconfigured", problem: string }

export const envValuesOffMessage = `This Console does not store env values. Keep them in .env.<stage> files and on the host. The operator of this Console turns them on with ${envValuesVariable}=1 and ${envKeyVariable} or ${envKeysVariable}.`

/** A key as 64 hex digits, or as base64 or base64url of 32 bytes, such as `openssl rand -base64 32`. */
export function parseEnvKey(text: string): Uint8Array | undefined {
  const value = text.trim()
  if (/^[\da-f]{64}$/i.test(value)) return Uint8Array.from(value.match(/../g) ?? [], byte => Number.parseInt(byte, 16))
  if (!/^[\w+/-]{43}=?$/.test(value)) return undefined
  const binary = atob(value.replace(/=$/, "").replace(/-/g, "+").replace(/_/g, "/"))
  return binary.length === 32 ? Uint8Array.from(binary, character => character.charCodeAt(0)) : undefined
}

/**
 * Read the switch and the keyring. Values stay off unless the switch is exactly `1` or `true`. The keyring is
 * `VITEHUB_CONSOLE_ENV_KEYS`, or the one key of `VITEHUB_CONSOLE_ENV_KEY`. Both at once is a mistake: the Console
 * would have to guess which one is current.
 */
export function readConsoleEnvConfig(env: Record<string, string | undefined>): ConsoleEnvConfig {
  const flag = env[envValuesVariable]?.trim()
  if (flag !== "1" && flag !== "true") return { state: "off" }
  const one = env[envKeyVariable]?.trim()
  const list = env[envKeysVariable]?.trim()
  if (one && list) return { problem: `Set ${envKeysVariable} or ${envKeyVariable}, not both. During a rotation, ${envKeysVariable} holds the new key first, then the old key.`, state: "misconfigured" }
  if (!one && !list) return { problem: `${envValuesVariable} is on, but ${envKeyVariable} is not set. Create a key with \`openssl rand -base64 32\` and keep a copy outside the database.`, state: "misconfigured" }
  const variable = list ? envKeysVariable : envKeyVariable
  const texts = list ? list.split(",") : [one!]
  const keys: Uint8Array[] = []
  for (const [index, text] of texts.entries()) {
    const key = parseEnvKey(text)
    if (!key) return { problem: `${variable} must hold 32-byte keys as 64 hex digits or base64${list ? `, separated by commas. Key ${index + 1} is not one` : ""}. Create one with \`openssl rand -base64 32\`.`, state: "misconfigured" }
    keys.push(key)
  }
  return { keys, state: "on" }
}

export interface ConsoleEnvRevealInput {
  actor: EnvActor
  names?: readonly string[]
  target?: EnvActor
}

export type ConsoleEnvRevealResult =
  | { ok: true, values: Record<string, string> }
  | { failedKey: string, ok: false, sealInvalid: true }

/** The values of one project: one Env database namespace for each stage, `<project>:<stage>`. */
export interface ConsoleEnvValues {
  /** The default stages and every stage that holds a value, sorted. */
  stages(): Promise<string[]>
  stage(stage: string): DatabaseEnvStore
  reveal(stage: string, input: ConsoleEnvRevealInput): Promise<ConsoleEnvRevealResult>
}

interface StoreKey {
  id: string
  key: SealKey
}

const encoder = new TextEncoder()
const hexBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"))
const maxCachedStoresPerDb = 128
const maxCachedKeyrings = 16
const maxKeysPerSelect = 89
const maxActivityRowsPerInsert = 20

const initByDb = new WeakMap<EnvDatabase, Promise<void>>()
const runnerByDb = new WeakMap<EnvDatabase, EnvSqlRunner>()
const storesByDb = new WeakMap<EnvDatabase, Map<string, DatabaseEnvStore>>()
const keyringCache = new Map<string, Promise<StoreKey[]>>()

function runnerFor(db: EnvDatabase): EnvSqlRunner {
  let runner = runnerByDb.get(db)
  if (!runner) {
    runner = envSqlRunner(db)
    runnerByDb.set(db, runner)
  }
  return runner
}

function initializeDb(db: EnvDatabase): Promise<void> {
  let ready = initByDb.get(db)
  if (!ready) {
    const runner = runnerFor(db)
    ready = runner.define(...envTableStatements(runner)).catch((error: unknown) => {
      if (initByDb.get(db) === ready) initByDb.delete(db)
      throw error
    })
    initByDb.set(db, ready)
  }
  return ready
}

function keysFingerprint(keys: readonly Uint8Array[]): string {
  return keys.map((key) => {
    let out = ""
    for (let index = 0; index < key.length; index++) out += hexBytes[key[index]!]!
    return out
  }).join(",")
}

function importedKeyring(fingerprint: string, keys: readonly Uint8Array[]): Promise<StoreKey[]> {
  const cached = keyringCache.get(fingerprint)
  if (cached) {
    keyringCache.delete(fingerprint)
    keyringCache.set(fingerprint, cached)
    return cached
  }
  const pending = Promise.all(keys.map(async key => ({ id: await sealKeyId(key), key: await importSealKey(key) }))).catch((error: unknown) => {
    if (keyringCache.get(fingerprint) === pending) keyringCache.delete(fingerprint)
    throw error
  })
  if (keyringCache.size >= maxCachedKeyrings) {
    const oldest = keyringCache.keys().next().value
    if (oldest !== undefined) keyringCache.delete(oldest)
  }
  keyringCache.set(fingerprint, pending)
  return pending
}

function cachedStageStore(db: EnvDatabase, fingerprint: string, keys: readonly Uint8Array[], namespace: string): DatabaseEnvStore {
  let cache = storesByDb.get(db)
  if (!cache) {
    cache = new Map()
    storesByDb.set(db, cache)
  }
  const cacheKey = `${fingerprint}\0${namespace}`
  const cached = cache.get(cacheKey)
  if (cached) {
    cache.delete(cacheKey)
    cache.set(cacheKey, cached)
    return cached
  }
  const store = createDatabaseEnvStore({
    db,
    encryptionKeys: keys,
    initialize: () => initializeDb(db),
    namespace,
  })
  if (cache.size >= maxCachedStoresPerDb) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(cacheKey, store)
  return store
}

function isLowerHexRange(value: string, start: number, end: number): boolean {
  for (let index = start; index < end; index++) {
    const code = value.charCodeAt(index)
    if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102))) return false
  }
  return true
}

function isSealInvalid(error: unknown): boolean {
  return error instanceof Object && Reflect.get(error, "code") === "SEAL_INVALID"
}

async function unsealPayload(keyring: readonly StoreKey[], namespace: string, key: string, revision: string, payload: string): Promise<string> {
  const additionalData = encoder.encode(JSON.stringify([namespace, key, revision]))
  if (payload.startsWith("v2:")) {
    if (payload.length < 77 || payload.charCodeAt(19) !== 58 || !isLowerHexRange(payload, 3, 19)) {
      throw new ViteHubError("SEAL_INVALID", "Invalid sealed value or key.")
    }
    const id = payload.slice(3, 19)
    const match = keyring.find(candidate => candidate.id === id)
    if (!match) {
      throw new ViteHubError("SEAL_INVALID", `No configured encryption key has the key id ${id}. Add the key that sealed this value to the keyring.`)
    }
    return await unsealWithKey(match.key, additionalData, payload.slice(20))
  }
  let failure: unknown
  for (const candidate of keyring) {
    try {
      return await unsealWithKey(candidate.key, additionalData, payload)
    }
    catch (error) {
      failure ??= error
    }
  }
  throw failure
}

function activityInsertStatements(namespace: string, events: readonly EnvActivity[]): EnvSqlBatchStatement[] {
  const statements: EnvSqlBatchStatement[] = []
  for (let start = 0; start < events.length; start += maxActivityRowsPerInsert) {
    const chunk = events.slice(start, start + maxActivityRowsPerInsert)
    const values = sql.join(
      chunk.map(event => sql`(${namespace}, ${event.key}, ${event.id}, ${JSON.stringify(event)})`),
      sql`, `,
    )
    statements.push({
      kind: "run",
      query: sql`INSERT INTO vitehub_env_activity (namespace, key, id, payload) VALUES ${values}`,
    })
  }
  return statements
}

function keySelectStatements(namespace: string, keys: readonly string[], columns: SQL): EnvSqlBatchStatement[] {
  const statements: EnvSqlBatchStatement[] = []
  for (let start = 0; start < keys.length; start += maxKeysPerSelect) {
    const chunk = keys.slice(start, start + maxKeysPerSelect)
    const inList = sql.join(chunk.map(key => sql`${key}`), sql`, `)
    statements.push({
      kind: "all",
      query: sql`SELECT ${columns} FROM vitehub_env_secrets WHERE namespace = ${namespace} AND key IN (${inList})`,
    })
  }
  return statements
}

function rowString(row: unknown, field: string): string | undefined {
  if (typeof row !== "object" || row === null) return undefined
  const value: unknown = Reflect.get(row, field)
  return typeof value === "string" ? value : undefined
}

export function consoleEnvValues(db: EnvDatabase, keys: Uint8Array[], projectId: string): ConsoleEnvValues {
  const prefix = `${projectId}:`
  const fingerprint = keysFingerprint(keys)
  const stageStore = (stage: string) => cachedStageStore(db, fingerprint, keys, `${prefix}${stage}`)
  return {
    async stages() {
      const stored = (await listDatabaseEnvNamespaces(db, prefix)).map(namespace => namespace.slice(prefix.length))
      return [...new Set([...defaultEnvStages, ...stored])].sort((a, b) => stageRank(a) - stageRank(b) || a.localeCompare(b))
    },
    stage: stageStore,
    async reveal(stage, input) {
      const namespace = `${prefix}${stage}`
      const runner = runnerFor(db)
      const store = stageStore(stage)
      let targets: Array<{ key: string, revision: string }>
      if (input.names === undefined) {
        targets = (await store.list()).map(item => ({ key: item.key, revision: item.revision }))
      }
      else {
        const distinct = [...new Set(input.names)]
        if (!distinct.length) return { ok: true, values: {} }
        await initializeDb(db)
        const chunks = await runner.batch(keySelectStatements(namespace, distinct, sql`key, revision`))
        const revisions = new Map<string, string>()
        for (const rows of chunks) {
          for (const row of rows) {
            const key = rowString(row, "key")
            const revision = rowString(row, "revision")
            if (key !== undefined && revision !== undefined) revisions.set(key, revision)
          }
        }
        targets = distinct.flatMap((key) => {
          const revision = revisions.get(key)
          return revision === undefined ? [] : [{ key, revision }]
        })
      }
      if (!targets.length) return { ok: true, values: {} }

      const startedAt = new Date().toISOString()
      const reveals = targets.map(({ key, revision }) => {
        const id = crypto.randomUUID()
        const event: EnvActivity = {
          action: "resolve",
          actor: input.actor,
          id,
          key,
          operation: "console.reveal",
          operationId: id,
          outcome: "started",
          revision,
          ...(input.target ? { target: input.target } : {}),
          timestamp: startedAt,
        }
        return { event, key }
      })

      await runner.batch(activityInsertStatements(namespace, reveals.map(item => item.event)))

      const finish = async (outcomes: readonly ("failed" | "succeeded")[]) => {
        const finishedAt = new Date().toISOString()
        const events: EnvActivity[] = reveals.map(({ event }, index) => ({
          ...event,
          id: crypto.randomUUID(),
          outcome: outcomes[index]!,
          timestamp: finishedAt,
        }))
        await runner.batch(activityInsertStatements(namespace, events))
      }

      const [secretChunks, keyring] = await Promise.all([
        runner.batch(keySelectStatements(namespace, reveals.map(item => item.key), sql`key, payload, revision`)),
        importedKeyring(fingerprint, keys),
      ]).catch(async (error: unknown) => {
        await finish(reveals.map(() => "failed"))
        throw error
      })
      const storedByKey = new Map<string, { payload: string, revision: string }>()
      for (const rows of secretChunks) {
        for (const row of rows) {
          const key = rowString(row, "key")
          const payload = rowString(row, "payload")
          const revision = rowString(row, "revision")
          if (key !== undefined && payload !== undefined && revision !== undefined) {
            storedByKey.set(key, { payload, revision })
          }
        }
      }

      const settled = await Promise.all(reveals.map(async ({ key }) => {
        const stored = storedByKey.get(key)
        if (!stored) return { ok: true as const, value: undefined }
        try {
          return { ok: true as const, value: await unsealPayload(keyring, namespace, key, stored.revision, stored.payload) }
        }
        catch (error) {
          return { error, ok: false as const }
        }
      }))

      for (let index = 0; index < settled.length; index++) {
        const outcome = settled[index]!
        if (!outcome.ok) {
          await finish(reveals.map(() => "failed"))
          if (isSealInvalid(outcome.error)) return { failedKey: reveals[index]!.key, ok: false, sealInvalid: true }
          throw outcome.error
        }
      }

      const revealed: Record<string, string> = {}
      const outcomes: ("failed" | "succeeded")[] = []
      for (let index = 0; index < settled.length; index++) {
        const entry = settled[index]!
        if (entry.ok && entry.value !== undefined) {
          revealed[reveals[index]!.key] = entry.value
          outcomes.push("succeeded")
        }
        else {
          outcomes.push("failed")
        }
      }
      await finish(outcomes)
      return { ok: true, values: revealed }
    },
  }
}

/** The result of `rotateConsoleEnvValues()`: the stages of every project, and the values that it sealed again. */
export interface ConsoleEnvRotation {
  namespaces: number
  rotated: number
  skipped: number
}

/**
 * Seal each stored value of every project and stage with the current key, the first of `keys`. A value that the current
 * key sealed stays as it is. Revisions stay the same, and a value that a write replaces during the rotation keeps the
 * write. When it is done, no value needs the previous keys.
 */
export async function rotateConsoleEnvValues(db: EnvDatabase, keys: Uint8Array[]): Promise<ConsoleEnvRotation> {
  const result: ConsoleEnvRotation = { namespaces: 0, rotated: 0, skipped: 0 }
  for (const namespace of await listDatabaseEnvNamespaces(db, "")) {
    const { rotated, skipped } = await createDatabaseEnvStore({ db, encryptionKeys: keys, initialize: () => initializeDb(db), namespace }).rotate()
    result.namespaces++
    result.rotated += rotated
    result.skipped += skipped
  }
  return result
}

function stageRank(stage: string): number {
  const index = defaultEnvStages.indexOf(stage)
  return index === -1 ? defaultEnvStages.length : index
}

