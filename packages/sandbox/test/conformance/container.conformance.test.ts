import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { capabilities } from "../../src/drivers/container.ts"
import { fakeDocker } from "./fake-docker.ts"
import { defineSandboxConformance } from "./spec.ts"

let root: string | undefined

defineSandboxConformance({
  name: "container",
  column: "`container`",
  capabilities,
  port: 38417,
  async setup() {
    root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-conformance-"))
    await writeFile(join(root, "docker"), fakeDocker(root))
    await chmod(join(root, "docker"), 0o755)
  },
  driver() {
    if (!root) throw new Error("The container conformance root is not set up.")
    return { kind: "container", image: "fake", docker: join(root, "docker") }
  },
  options: () => ({ networkPolicy: "allow-all" }),
  async credentialRequest(host, headers) {
    if (!root) throw new Error("The container conformance root is not set up.")
    const secrets = JSON.parse(await readFile(join(root, "broker.json"), "utf8")) as { hosts: string[], placeholder: string, value: string }[]
    const result = { ...headers }
    for (const secret of secrets) {
      if (!secret.hosts.includes(host)) continue
      for (const [name, value] of Object.entries(result)) result[name] = value.replaceAll(secret.placeholder, secret.value)
    }
    return result
  },
  async teardown() {
    if (root) await rm(root, { force: true, recursive: true })
    root = undefined
  },
})
