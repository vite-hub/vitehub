import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { containerTaskCapabilities as capabilities } from "../../../src/task/capabilities.ts"
import { resolveContainerTaskSandbox } from "../../../src/task/runtime/providers/container.ts"
import { fakeDocker } from "../../conformance/fake-docker.ts"
import { defineSandboxTaskConformance } from "./spec.ts"

let root: string | undefined

defineSandboxTaskConformance({
  name: "container",
  capabilities,
  async setup() {
    root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-task-conformance-"))
    await writeFile(join(root, "docker"), fakeDocker(root))
    await chmod(join(root, "docker"), 0o755)
  },
  config() {
    if (!root) throw new Error("The container conformance root is not set up.")
    return { driver: "container", image: "fake", docker: join(root, "docker"), networkPolicy: "allow-all" }
  },
  resolve: async config => await resolveContainerTaskSandbox({ provider: config || {} }),
  async teardown() {
    if (root) await rm(root, { force: true, recursive: true })
    root = undefined
  },
})
