import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { capabilities } from "../../src/drivers/container.ts"
import { defineSandboxConformance } from "./spec.ts"

let root: string | undefined

function fakeDocker(folder: string): string {
  return `#!/usr/bin/env node
const { spawn } = require("node:child_process")
const root = ${JSON.stringify(folder)}
const rewrite = value => value.replace(/(^|[\\s'"=:])\\/vitehub(?=[\\/\\s'"]|$)/g, "$1" + root + "/vitehub").replaceAll("corepack enable", "true")
const argv = process.argv.slice(2)
if (argv[0] === "version") process.stdout.write("29.1.3\\n")
if (argv[0] !== "exec") process.exit(0)
const env = { ...process.env }
let cwd = root
let index = 1
while (argv[index].startsWith("-")) {
  const flag = argv[index]
  if (flag === "-i") index += 1
  else if (flag === "-u") index += 2
  else if (flag === "-w") {
    cwd = root + argv[index + 1]
    index += 2
  }
  else if (flag === "-e") {
    const entry = argv[index + 1]
    const split = entry.indexOf("=")
    const name = split === -1 ? entry : entry.slice(0, split)
    const value = split === -1 ? process.env[name] : entry.slice(split + 1)
    if (value !== undefined) env[name] = rewrite(value)
    index += 2
  }
  else process.exit(125)
}
const [command, ...args] = argv.slice(index + 1).map(rewrite)
const child = spawn(command, args, { cwd, env, stdio: "inherit" })
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 : 1)))
`
}

defineSandboxConformance({
  name: "container",
  column: "`container`",
  capabilities,
  port: 8080,
  async setup() {
    root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-conformance-"))
    await writeFile(join(root, "docker"), fakeDocker(root))
    await chmod(join(root, "docker"), 0o755)
  },
  driver() {
    if (!root) throw new Error("The container conformance root is not set up.")
    return { kind: "container", image: "fake", docker: join(root, "docker"), egress: "direct" }
  },
  async teardown() {
    if (root) await rm(root, { force: true, recursive: true })
    root = undefined
  },
})
