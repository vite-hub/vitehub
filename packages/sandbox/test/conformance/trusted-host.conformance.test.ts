import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { capabilities } from "../../src/drivers/trusted-host.ts"
import { defineSandboxConformance } from "./spec.ts"

let root: string | undefined

defineSandboxConformance({
  name: "trusted-host",
  column: "`trusted-host`",
  capabilities,
  port: 38418,
  async setup() {
    root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-conformance-"))
  },
  driver() {
    return "trusted-host"
  },
  options() {
    if (!root) throw new Error("The trusted host conformance root is not set up.")
    return { cwd: root }
  },
  async teardown() {
    if (root) await rm(root, { force: true, recursive: true })
    root = undefined
  },
})
