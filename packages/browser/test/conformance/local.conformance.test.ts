import { localBrowserCapabilities } from "../../src/capabilities.ts"
import { createBrowser } from "../../src/client.ts"
import { findChromiumExecutable, localBrowser } from "../../src/drivers/local.ts"
import { defineBrowserConformance } from "./spec.ts"

const client = createBrowser({ driver: localBrowser({ sandbox: false, startupTimeout: "45s" }) })

defineBrowserConformance({
  capabilities: localBrowserCapabilities,
  async client() {
    return client
  },
  async connect() {
    return { client, kind: "page" }
  },
  driver: "local",
  skip: findChromiumExecutable() ? undefined : "no Chromium on this machine",
})
