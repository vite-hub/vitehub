import { cloudflareBrowserCapabilities } from "../../src/capabilities.ts"
import { createBrowser } from "../../src/client.ts"
import { cloudflareBrowser } from "../../src/drivers/cloudflare.ts"
import { findChromiumExecutable, localBrowser } from "../../src/drivers/local.ts"
import { readPageAction } from "../../src/internal/page-actions.ts"
import { defineBrowserConformance } from "./spec.ts"

import type { BrowserRunBinding } from "../../src/internal/browser-actions.ts"
import type { CDPBrowserConnection } from "../../src/internal/connections.ts"
import type { BrowserDriverSession } from "../../src/types.ts"

const local = localBrowser({ sandbox: false, startupTimeout: "45s" })
const localClient = createBrowser({ driver: local })
const sessions = new Map<string, BrowserDriverSession<CDPBrowserConnection>>()
let sessionCount = 0

function sessionOf(id: string) {
  const session = sessions.get(id)
  if (!session) throw new Error(`The fake Browser Run has no session ${id}.`)
  return session
}

const fakeBinding = {
  async fetch(url: URL | string) {
    const id = decodeURIComponent(new URL(url).pathname.split("/").at(-1) ?? "")
    const socket = new WebSocket(sessionOf(id).connection.endpoint)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true })
      socket.addEventListener("error", () => reject(new Error("The fake Browser Run could not reach Chromium.")), { once: true })
    })
    return { status: 101, webSocket: socket }
  },
}

const fakeDriver = {
  async acquire() {
    const sessionId = `fake-session-${++sessionCount}`
    sessions.set(sessionId, await local.open())
    return { sessionId }
  },
  async connect(_binding: unknown, sessionId: string) {
    return {
      async close() {},
      async newBrowserCDPSession() {
        return {
          async detach() {},
          async send() {
            await sessionOf(sessionId).close()
            sessions.delete(sessionId)
          },
        }
      },
    }
  },
}

let warmup: Promise<void> | undefined

const quickActionBinding: BrowserRunBinding = {
  async quickAction(action, input) {
    warmup ??= Promise.resolve(local.open()).then(session => session.close())
    await warmup
    if (action === "json") return Response.json({ result: { title: "Conformance" }, success: true })
    const data = await readPageAction(localClient, action, input)
    if ("bytes" in data) return new Response(data.bytes, { headers: { "content-type": action === "pdf" ? "application/pdf" : "image/png" } })
    return Response.json({ result: data.value, success: true })
  },
}

const client = createBrowser({ driver: cloudflareBrowser({ binding: fakeBinding, driver: fakeDriver }) })

defineBrowserConformance({
  capabilities: cloudflareBrowserCapabilities,
  async client() {
    return client
  },
  async connect() {
    return { binding: quickActionBinding, kind: "browser-run" }
  },
  driver: "cloudflare",
  open: { require: ["fullChromium"] },
  skip: findChromiumExecutable() ? undefined : "no Chromium on this machine",
  async teardown() {
    await Promise.all([...sessions.values()].map(session => session.close()))
    sessions.clear()
  },
})
