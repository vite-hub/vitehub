import { cdpBrowserCapabilities } from "../../src/capabilities.ts"
import { createBrowser } from "../../src/client.ts"
import { cdpBrowser } from "../../src/drivers/cdp.ts"
import { findChromiumExecutable, localBrowser } from "../../src/drivers/local.ts"
import { defineBrowserConformance } from "./spec.ts"

import type { CDPBrowserConnection } from "../../src/internal/connections.ts"
import type { BrowserClient, BrowserDriverSession } from "../../src/types.ts"

let chromium: Promise<BrowserDriverSession<CDPBrowserConnection>> | undefined
let client: Promise<BrowserClient<CDPBrowserConnection>> | undefined

function sharedClient() {
  chromium ??= Promise.resolve(localBrowser({ sandbox: false, startupTimeout: "45s" }).open())
  client ??= chromium.then(session => createBrowser({ driver: cdpBrowser({ url: session.connection.endpoint }) }))
  return client
}

defineBrowserConformance({
  capabilities: cdpBrowserCapabilities,
  client: sharedClient,
  async connect() {
    return { client: await sharedClient(), kind: "page" }
  },
  driver: "cdp",
  skip: findChromiumExecutable() ? undefined : "no Chromium on this machine",
  async teardown() {
    await (await chromium)?.close()
  },
})
