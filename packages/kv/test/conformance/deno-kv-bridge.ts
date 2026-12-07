import { spawn, spawnSync } from "node:child_process"
import { createInterface } from "node:readline"

type Key = [unknown, ...unknown[]]

interface Entry {
  key: Key
  value: unknown
  versionstamp: string | null
}

interface Reply {
  id: number
  error?: string
  result?: unknown
}

const script = `
const kv = await Deno.openKv(Deno.env.get("KV_PATH"))
const decoder = new TextDecoder()
let buffer = ""
async function handle({ op, args }) {
  if (op === "get") return await kv.get(args.key)
  if (op === "set") return await kv.set(args.key, args.value, args.options)
  if (op === "delete") return await kv.delete(args.key)
  if (op === "list") {
    const iterator = kv.list(args.selector, args.options)
    const entries = []
    for await (const entry of iterator) entries.push(entry)
    return { entries, cursor: iterator.cursor }
  }
  if (op === "commit") {
    let atomic = kv.atomic().check(...args.checks)
    for (const mutation of args.mutations) atomic = mutation.type === "delete" ? atomic.delete(mutation.key) : atomic.set(mutation.key, mutation.value, mutation.options)
    return { ok: (await atomic.commit()).ok }
  }
  throw new Error("Unknown operation " + op)
}
for await (const chunk of Deno.stdin.readable) {
  buffer += decoder.decode(chunk, { stream: true })
  let index
  while ((index = buffer.indexOf("\\n")) !== -1) {
    const message = JSON.parse(buffer.slice(0, index))
    buffer = buffer.slice(index + 1)
    handle(message).then(
      result => console.log(JSON.stringify({ id: message.id, result: result ?? null })),
      error => console.log(JSON.stringify({ id: message.id, error: String(error) })),
    )
  }
}
`

export function hasDeno(): boolean {
  return spawnSync("deno", ["--version"], { stdio: "ignore" }).status === 0
}

interface Mutation {
  type: "delete" | "set"
  key: Key
  value?: unknown
  options?: { expireIn: number }
}

export function openDenoKVBridge(path: string) {
  const child = spawn("deno", ["eval", "--unstable-kv", script], { env: { ...process.env, KV_PATH: path }, stdio: ["pipe", "pipe", "inherit"] })
  const pending = new Map<number, { resolve: (value: unknown) => void, reject: (error: Error) => void }>()
  let next = 0
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply: Reply = JSON.parse(line)
    const request = pending.get(reply.id)
    pending.delete(reply.id)
    if (reply.error !== undefined) request?.reject(new Error(reply.error))
    else request?.resolve(reply.result)
  })

  function call<T>(op: string, args: Record<string, unknown>): Promise<T> {
    const id = next++
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { reject, resolve: value => resolve(value as T) })
      child.stdin.write(`${JSON.stringify({ args, id, op })}\n`)
    })
  }

  function atomic() {
    const checks: { key: Key, versionstamp: string | null }[] = []
    const mutations: Mutation[] = []
    const operation = {
      check(...entries: { key: Key, versionstamp: string | null }[]) {
        checks.push(...entries.map(({ key, versionstamp }) => ({ key, versionstamp })))
        return operation
      },
      delete(key: Key) {
        mutations.push({ key, type: "delete" })
        return operation
      },
      set(key: Key, value: unknown, options?: { expireIn: number }) {
        mutations.push({ key, options, type: "set", value })
        return operation
      },
      commit: () => call<{ ok: boolean }>("commit", { checks, mutations }),
    }
    return operation
  }

  const kv = {
    atomic,
    close() {
      child.stdin.end()
      child.kill()
    },
    delete: (key: Key) => call<void>("delete", { key }),
    get: (key: Key) => call<Entry>("get", { key }),
    list(selector: unknown, options?: { cursor?: string, limit?: number }) {
      const page = call<{ entries: Entry[], cursor: string }>("list", { options, selector })
      const iterable = {
        cursor: undefined as string | undefined,
        async* [Symbol.asyncIterator]() {
          const { cursor, entries } = await page
          iterable.cursor = cursor
          yield* entries
        },
      }
      return iterable
    },
    set: (key: Key, value: unknown, options?: { expireIn: number }) => call<unknown>("set", { key, options, value }),
  }
  return kv
}
