import { fork } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createDrizzleWebhookEndpointStore, createDrizzleWebhookStore } from "../src/database.ts"
import { sendToMemberEndpoint } from "../src/index.ts"
import { deliverWebhookWake, installWebhooks, listWebhookDeliveries } from "../src/runtime.ts"

import type { Client } from "@libsql/client"
import type { IncomingMessage, Server, ServerResponse } from "node:http"

const worker = fileURLToPath(new URL("./fixtures/member-send-process.ts", import.meta.url))
const realFetch = globalThis.fetch

let directory: string
let server: Server
let receiver: string
let received: Array<{ delivery: string, body: string }> = []
let held: ((response: ServerResponse) => void) | undefined
let client: Client

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vitehub-webhooks-crash-"))
  received = []
  process.env.VITEHUB_WEBHOOKS_KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = ""
    request.on("data", (chunk: Buffer) => { body += chunk })
    request.on("end", () => {
      received.push({ delivery: String(request.headers["x-vitehub-delivery"]), body })
      if (held) held(response)
      else response.writeHead(202).end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (typeof address !== "object" || !address) throw new Error("The receiver has no port.")
  receiver = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete process.env.VITEHUB_WEBHOOKS_KEY
  client?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(directory, { recursive: true, force: true })
})

async function crashDuringSend(queue: boolean): Promise<void> {
  const child = fork(worker, {
    env: { ...process.env, DB_FILE: join(directory, "app.db"), QUEUE: queue ? "1" : "0", RECEIVER: receiver },
    execArgv: ["--no-warnings"],
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  })
  const exited = new Promise<NodeJS.Signals | null>(resolve => child.once("exit", (_code, signal) => resolve(signal)))
  await new Promise<void>((resolve) => {
    held = () => {
      child.kill("SIGKILL")
      resolve()
    }
    void exited.then(() => resolve())
  })
  held = undefined
  expect(await exited).toBe("SIGKILL")
  expect(received).toHaveLength(1)
}

function restart() {
  client = createClient({ url: `file:${join(directory, "app.db")}` })
  const db = drizzle({ client })
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    return realFetch(`${receiver}${url.pathname}${url.search}`, init)
  })
  installWebhooks({
    webhooks: {},
    store: createDrizzleWebhookStore(db),
    endpoints: createDrizzleWebhookEndpointStore(db),
    wake: async () => [undefined, undefined] as const,
  })
}

it("delivers a member send through its Queue wake after the server stops during the request", async () => {
  await crashDuringSend(true)
  restart()
  const wakes = (await client.execute("SELECT id, revision FROM wakes")).rows.map(row => ({ id: String(row.id), revision: Number(row.revision) }))
  expect(wakes).toHaveLength(1)
  const [, [stuck] = []] = await listWebhookDeliveries()
  expect(stuck).toMatchObject({ state: "sending", attempts: 1 })

  vi.spyOn(Date, "now").mockReturnValue(stuck!.updatedAt + 71_000)
  for (const wake of wakes) await deliverWebhookWake(wake)
  expect((await listWebhookDeliveries())[1]).toEqual([expect.objectContaining({ id: stuck!.id, state: "sent", attempts: 2, lastStatus: 202 })])
  expect(received.map(request => request.delivery)).toEqual([stuck!.id, stuck!.id])
})

it("takes over a member send that a stopped server left, on the next send with the same key", async () => {
  await crashDuringSend(false)
  restart()
  const [, [stuck] = []] = await listWebhookDeliveries()
  expect(stuck).toMatchObject({ state: "sending", attempts: 1 })
  const send = () => sendToMemberEndpoint("user_ana", { hello: true }, { event: "comments.send", key: "crash" })

  expect(await send()).toEqual([undefined, { id: stuck!.id, status: "pending" }])
  expect(received).toHaveLength(1)

  vi.spyOn(Date, "now").mockReturnValue(stuck!.updatedAt + 71_000)
  expect(await send()).toEqual([undefined, { id: stuck!.id, status: "sent" }])
  expect(received.map(request => request.delivery)).toEqual([stuck!.id, stuck!.id])
  expect((await listWebhookDeliveries())[1]).toEqual([expect.objectContaining({ state: "sent", attempts: 2 })])
})
