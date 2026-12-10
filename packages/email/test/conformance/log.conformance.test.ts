import { vi } from "vitest"

import { createEmail } from "../../src/client.ts"
import { logCapabilities } from "../../src/capabilities.ts"
import log from "../../src/drivers/log.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

const info = vi.spyOn(console, "info").mockImplementation(() => {})

defineEmailConformanceSuite({
  capabilities: logCapabilities,
  client: definition => createEmail({ ...definition, driver: log() }),
  delivered: () => info.mock.calls.length,
  name: "log",
})
