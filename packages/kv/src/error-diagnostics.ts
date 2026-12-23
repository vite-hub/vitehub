import { defineErrors } from "@vite-hub/runtime"
import type { InferDiagnosticCodes } from "nostics"

import type { KVOperation } from "./types.ts"

const cursorProblems = {
  "expired": "The list cursor has expired.",
  "foreign": "The list cursor belongs to a different storage backend.",
  "in-use": "The list cursor is already in use.",
  "invalid": "The list cursor is invalid or exceeds the maximum size.",
} as const

export type KVCursorProblem = keyof typeof cursorProblems

export const kvErrorDiagnostics = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/kv/diagnostics",
  codes: {
    // Runtime errors.
    KV_INVALID_CLEAR_OPTIONS: {
      why: "`kv.clear()` needs an options object with an optional string `prefix`, or no argument. It rejects a string argument before deleting any keys.",
      fix: "Use `kv.clear({ prefix: 'drafts:' })` to clear the keys below `drafts`, or `kv.clear()` to clear the whole store.",
    },
    KV_INVALID_CURSOR: {
      why: ({ problem }: { problem: KVCursorProblem }) => cursorProblems[problem],
      fix: "Pass the `cursor` of the previous page once, to the same store. If it fails, start again without `cursor`.",
    },
    KV_INVALID_KEY: {
      why: ({ key }: { key: string }) => `The key ${JSON.stringify(key)} is empty, has a "." or ".." segment, has a NUL or "?" character, or contains an unpaired surrogate. Both "/" and ":" separate segments.`,
      fix: "Use a well-formed Unicode key with at least one segment, no `.` or `..` segment, and no NUL or `?` character, such as `users:alice`. For well-formed request text, use `` `users:id-${encodeURIComponent(text)}` ``.",
      status: 400,
    },
    KV_INVALID_LIMIT: {
      why: "`limit` must be a positive integer.",
      fix: "Pass a positive integer, for example `kv.list({ limit: 100 })`.",
    },
    KV_INVALID_OPTION: {
      why: ({ operation, option }: { operation: "increment" | "set" | "setIfAbsent" | "setMany", option: string }) => operation === "increment"
        ? `kv.increment() does not accept ${option === "by" ? "this value for `by`" : `\`${option}\``}. It accepts \`{ by, ttl }\`, and \`by\` is a safe integer.`
        : `kv.${operation}() does not accept ${option === "metadata" ? "this value for `metadata`" : option === "expiresAt" ? "`expiresAt` together with `ttl`" : `the option \`${option}\``}. It accepts \`ttl\` or \`expiresAt\`${operation === "setIfAbsent" ? "" : ", and `metadata`, a plain object"}.`,
      fix: "For a write, pass `{ ttl: \"1h\" }` or `{ expiresAt: new Date(...) }` to expire the value, and `{ metadata: { owner: \"ana\" } }` to keep JSON data with it. For `kv.increment()`, pass `{ by: 5, ttl: \"1m\" }`.",
    },
    KV_INVALID_TTL: {
      why: "`ttl` must be a duration longer than 0 such as `\"1h\"`, and `expiresAt` must be a `Date` in the future.",
      fix: "Pass the TTL as a duration, for example `kv.set('session', value, { ttl: \"1h\" })`, or an `expiresAt` that has not passed.",
    },
    KV_INVALID_VALUE: {
      why: ({ operation, problem }: { operation: "deleteIfEquals" | "get" | "getMany" | "set" | "setIfAbsent" | "setMany", problem: "missing" | "nul" | "schema" | "unserializable" }) => problem === "schema"
        ? `The value that kv.${operation}() read does not match \`schema\`.`
        : problem === "missing"
          ? `kv.${operation}() needs a value. Use kv.delete() to remove a key.`
          : problem === "nul"
            ? `kv.${operation}() cannot store a string with a NUL character (\\u0000). The \`database\` driver cuts the string at the NUL on SQLite and rejects it on Postgres.`
            : "KV cannot serialize this value.",
      fix: ({ problem }: { problem: "missing" | "nul" | "schema" | "unserializable" }) => {
        if (problem === "schema") return "Read `error.cause` for the schema issues. A value that an older deployment wrote can have an older shape: write the key again, or read it without `schema`."
        if (problem === "nul") return "Pass a string without a NUL character. To keep a NUL character, put the string inside an object or an array, because JSON writes it as `\\u0000`."
        return "Pass a string, a number, a boolean, `null`, an array, a plain object, or an object with `toJSON()` to `kv.setIfAbsent()` or `kv.deleteIfEquals()`. Use `kv.delete()` to remove a key."
      },
    },
    KV_INVALID_WAIT: {
      why: "`wait` must be a duration such as `\"5s\"`. A number is not a duration.",
      fix: "Pass the wait as a duration, for example `kv.lock('jobs:report', { ttl: \"1m\", wait: \"5s\" })`, or omit `wait` to return at once.",
    },
    KV_KEY_TOO_LONG: {
      why: ({ bytes, limit }: { bytes: number, limit: number }) => `The key is ${bytes} bytes in UTF-8. KV accepts keys of at most ${limit} bytes.`,
      fix: "Use a shorter key. To keep a long identifier, store a hash of it as the key.",
    },
    KV_VALUE_TOO_LARGE: {
      why: ({ bytes, limit }: { bytes: number, limit: number }) => `The value is ${bytes} bytes. Cloudflare KV accepts values of at most ${limit} bytes (25 MiB).`,
      fix: "Store large files in Blob, and keep the Blob pathname in KV.",
    },
    KV_OPERATION_FAILED: {
      why: ({ operation, store }: { operation: KVOperation, store: string }) => `kv.${operation}() failed on the "${store}" store.`,
      fix: "Read `error.cause` for the provider error. Retry when the provider is available again.",
    },

    // Operation errors.
    KV_INVALID_INPUT: {
      why: ({ limit, operation, problem }: { limit?: number, operation?: string, problem: "key" | "key-length" | "limit" | "prefix-length" | "ttl" | "value" }) => ({
        "key": `The ${operation} operation requires a key.`,
        "key-length": "The key is too long.",
        "limit": `limit must be at most ${limit}.`,
        "prefix-length": "The prefix is too long.",
        "ttl": "Upstash TTL must be at least 1 second.",
        "value": "The set operation requires a value.",
      })[problem],
      fix: "Pass a `key` and a `prefix` of at most 2,048 characters, a `limit` of at most 1,000, and, for `kv.set`, a `value`. On Upstash, pass a `ttl` of at least 1 second.",
    },
    KV_RESERVED_KEY: {
      why: ({ key, operation }: { key: string, operation: string }) => `The ${operation} operation cannot change ${key}. ViteHub owns the keys that start with \`vitehub:\`.`,
      fix: "Use another key. Read access (get, has, list) stays open.",
    },
    KV_VALUE_UNSUPPORTED: {
      why: "The stored value cannot be represented by the KV inspection protocol.",
      fix: "Read the value in the app with `kv.get()`. The `kv.get` operation shows JSON values, bigint values, and bytes, without getters, symbols, or class instances.",
    },

    // Config errors.
    KV_DATABASE_UNAVAILABLE: {
      why: ({ database, problem }: { database: string, problem: "driver" | "missing" | "unsupported" }) => problem === "missing"
        ? `The KV \`database\` driver keeps keys in the Database "${database}", and the app has no Database with that name.`
        : problem === "driver"
          ? `The KV \`database\` driver keeps keys in the Database "${database}", which sets \`driver: "drizzle-postgres"\`. KV cannot query through Drizzle's own Postgres driver yet.`
          : `The KV \`database\` driver needs the Database "${database}" to use Postgres, libSQL, or a native D1 binding or session. D1 over HTTP is not supported.`,
      fix: ({ problem }: { database: string, problem: "driver" | "missing" | "unsupported" }) => problem === "missing"
        ? "Add a Database Definition for this name, such as `server/databases/default.ts` for the default Database, or select another KV driver."
        : problem === "driver"
          ? "Remove `driver: \"drizzle-postgres\"` from the Database to use postgres.js, or select another KV driver."
          : "Point the Database at Postgres, libSQL, or a D1 binding, or select another KV driver.",
    },
    KV_DENO_KV_UNAVAILABLE: {
      why: "The `deno-kv` driver needs `Deno.openKv()`, and this runtime does not have it.",
      fix: "Run on Deno with KV enabled, or select another KV driver.",
    },
    KV_DISABLED: {
      why: "KV is not configured in this runtime.",
      fix: "Set `kv` in `vitehub()` to `true` or to a KV config. With `@vite-hub/kv` alone, add `hubKV()` to the Vite plugins and do not pass `false` to it.",
    },
    KV_FS_LITE_UNSUPPORTED: {
      why: "AWS Lambda mounts the function directory as read-only. The `fs-lite` KV driver cannot write there.",
      fix: "Configure a shared KV store for each local store. Use Redis, Upstash, or a Postgres Default Database.",
    },
    KV_INVALID_CONFIG: {
      why: ({ path }: { path: "kv" | "kv.stores" }) => path === "kv" ? "KV options must be a plain object or `false`. Only `vitehub()` accepts `kv: true`." : "`kv.stores` must be a plain object.",
      fix: ({ path }: { path: "kv" | "kv.stores" }) => path === "kv"
        ? "In `vitehub()`, set `kv: true` for the default store, `kv: { driver: 'redis' }` to choose a driver, or `kv: false` to turn KV off. Call `hubKV()` for the default store in a standalone app, pass a plain object to choose a driver, or pass `false` to turn KV off."
        : "Set `kv.stores` to an object of named stores, such as `kv: { stores: { default: { driver: 'redis' } } }`.",
    },
    KV_INVALID_DRIVER: {
      why: ({ driver }: { driver: string }) => `\`kv.driver\` ${driver} is not a KV driver.`,
      fix: "Set `kv.driver` to \"cloudflare\", \"database\", \"deno-kv\", \"fs-lite\", \"redis\", or \"upstash\".",
    },
    KV_INVALID_REMOTE: {
      why: ({ store }: { store: string }) => `\`remote\` of the KV store "${store}" must be \`true\` or \`false\`.`,
      fix: "Set `remote: true` to use the real store in `vite dev`, or remove `remote` to keep the store local.",
    },
    KV_REMOTE_CONFLICT: {
      why: ({ driver, remote, store }: { driver: string, remote: boolean, store: string }) => remote
        ? `The KV store "${store}" sets \`remote: true\`, but it uses the local \`${driver}\` driver in \`vite dev\`.`
        : `The KV store "${store}" sets \`remote: false\`, but the \`${driver}\` driver is always remote.`,
      fix: ({ remote }: { driver: string, remote: boolean, store: string }) => remote
        ? "Remove `remote: true`, or select a remote store: the `upstash` or `cloudflare` driver, Upstash env, or the Vercel or Cloudflare host."
        : "Remove `remote: false`, or select a local driver such as `fs-lite` for `vite dev`.",
    },
    KV_INVALID_BATCH: {
      why: ({ operation }: { operation: "getMany" | "setMany" }) => operation === "getMany"
        ? "`kv.getMany()` needs an array of keys."
        : "`kv.setMany()` needs an array of `{ key, value }` entries.",
      fix: ({ operation }: { operation: "getMany" | "setMany" }) => operation === "getMany"
        ? "Pass an array, for example `kv.getMany(['a', 'b'])`."
        : "Pass an array, for example `kv.setMany([{ key: 'a', value: 1 }])`.",
    },
    KV_INVALID_STORE_MODE: {
      why: ({ mode }: { mode: string }) => `\`kv.store()\` mode ${mode} is not "read" or "write".`,
      fix: "Pass `{ mode: 'read' }` for a read-only handle, or omit `mode` for a writable one.",
    },
    KV_MISSING_DEFAULT_STORE: {
      why: "`kv.stores.default` is missing.",
      fix: "Add a `default` store when you configure named KV stores.",
    },
    KV_MISSING_ENV: {
      why: ({ driver, names }: { driver: "redis" | "upstash", names: string }) => `${driver === "redis" ? "Redis" : "Upstash"} KV needs the runtime environment variable ${names}.`,
      fix: ({ driver }: { driver: "redis" | "upstash", names: string }) => driver === "redis"
        ? "Set the variable in the server environment, or set `url` in the KV config."
        : "Set the variable in the host environment, or set `url` and `token` in the KV config.",
    },
    KV_STORE_NOT_FOUND: {
      why: ({ store, stores }: { store: string, stores?: string }) => stores ? `KV store "${store}" was not found. Stores: ${stores}.` : `The KV store "${store}" is not configured.`,
      fix: "Add the store under `kv.stores`, or use the name of a configured store.",
    },
    KV_UNKNOWN_STORE_OPTION: {
      why: ({ driver, key, path, stores }: { drivers: readonly string[], driver?: string, key: string, path: string, stores?: true }) => stores
        ? `\`${path}\` has \`stores\`, so it takes no other key, and it has \`${key}\`.`
        : driver
          ? `\`${path}.${key}\` is not an option of the \`${driver}\` KV driver.`
          : `\`${path}.${key}\` is not an option of a KV store without \`driver\`. ViteHub picks the driver from the host and would ignore it.`,
      fix: ({ drivers, driver, key, stores }: { drivers: readonly string[], driver?: string, key: string, path: string, stores?: true }) => stores
        ? `Move \`${key}\` into a store under \`stores\`, for example \`stores: { default: { driver: "fs-lite" } }\`.`
        : drivers.length && !driver
          ? `Set \`driver\` to ${drivers.map(name => `"${name}"`).join(" or ")}, which reads \`${key}\`.`
          : drivers.length
            ? `Remove \`${key}\`, or set \`driver\` to ${drivers.map(name => `"${name}"`).join(" or ")}, which reads it.`
            : `Remove \`${key}\`. A KV store takes \`driver\`, \`remote\`, and the options of its driver.`,
    },

    // Provider and tool errors.
    KV_INVALID_COUNTER: {
      why: "kv.increment() needs a stored integer below 9007199254740991. The value did not change.",
      fix: "Delete the key or replace its value with a canonical integer below Number.MAX_SAFE_INTEGER, then retry kv.increment().",
    },
    KV_CLI_USAGE: {
      why: ({ problem }: { problem: string }) => problem,
      fix: "Run `vitehub kv --help` to see the commands and options.",
    },
    KV_PROVIDER_INVALID_RESPONSE: {
      why: ({ problem }: { problem: string }) => `The KV provider returned a response that ViteHub cannot use. ${problem}`,
      fix: "Retry the operation. If it fails again, open a ViteHub issue with the driver name.",
    },
    KV_PROVISION_FAILED: {
      why: ({ problem }: { problem: string }) => `Cloudflare KV provisioning failed. ${problem}`,
      fix: "Run `vitehub provision run --host cloudflare --dry-run` and check the Cloudflare token permissions.",
    },

    KV_REDIS_UNREACHABLE: {
      why: ({ reason, server }: { reason: string, server: string }) => `KV cannot connect to the Redis server at ${server}: ${reason}.`,
      fix: "Start the Redis server, or correct the URL that the store reads, `REDIS_URL` by default.",
    },
    KV_REDIS_URL_UNUSED: {
      why: ({ name, store }: { name: string, store: string }) => store === "upstash"
        ? `KV on Vercel uses Upstash, and the build has no \`KV_REST_API_URL\` and \`KV_REST_API_TOKEN\`, so KV fails at runtime. The build has \`${name}\`, and KV does not select Redis on its own.`
        : `The build has \`${name}\`, but KV does not select Redis on its own. The KV store "default" uses ${store}.`,
      fix: ({ name }: { name: string, store: string }) => `To keep KV in that Redis, set \`kv: { driver: "redis"${name === "REDIS_URL" ? "" : `, url: "env:${name}"`} }\`. To keep this store, set its \`driver\`.`,
    },
  },
})

/** Codes that a KV operation throws because the code or the deployment must change. */
export const kvConfigErrorCodes: ReadonlySet<InferDiagnosticCodes<typeof kvErrorDiagnostics>> = new Set([
  "KV_DATABASE_UNAVAILABLE",
  "KV_INVALID_BATCH",
  "KV_DENO_KV_UNAVAILABLE",
  "KV_DISABLED",
  "KV_MISSING_ENV",
  "KV_STORE_NOT_FOUND",
])
