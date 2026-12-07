import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { capabilities } from "../../src/drivers/crabbox.ts"
import { defineSandboxConformance } from "./spec.ts"

const fakeCrabbox = `#!/bin/sh
verb="$1"
shift
case "$verb" in
  warmup)
    printf '%s\\n' '{"provider":"ssh","leaseId":"static_test","exitCode":0}' >&2
    ;;
  run)
    while [ "$#" -gt 0 ]; do
      if [ "$1" = --shell ]; then exec node "\${0%/*}/group.cjs" "$2"; fi
      if [ "$1" = --script-stdin ]; then exec /bin/sh; fi
      shift
    done
    exit 21
    ;;
  cp)
    source=
    destination=
    for value in "$@"; do source="$destination"; destination="$value"; done
    exec /bin/cp "\${source#SANDBOX:}" "\${destination#SANDBOX:}"
    ;;
  *) exit 21 ;;
esac
`

const processGroup = `const { constants } = require("node:os")
const { spawn } = require("node:child_process")
const child = spawn("/bin/sh", ["-c", process.argv[2]], { detached: true, stdio: "inherit" })
process.on("SIGTERM", () => process.kill(-child.pid, "SIGTERM"))
child.on("exit", (code, signal) => process.exit(code ?? 128 + constants.signals[signal]))
`

let root: string | undefined
let path: string | undefined

function workspace(): string {
  if (!root) throw new Error("The Crabbox conformance root is not set up.")
  return join(root, "workspace")
}

defineSandboxConformance({
  name: "crabbox",
  column: "Crabbox",
  capabilities,
  port: 38417,
  async setup() {
    root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-conformance-"))
    await mkdir(join(root, "bin"))
    await mkdir(workspace())
    await writeFile(join(root, "bin", "crabbox"), fakeCrabbox)
    await chmod(join(root, "bin", "crabbox"), 0o755)
    await writeFile(join(root, "bin", "group.cjs"), processGroup)
    path = process.env.PATH
    process.env.PATH = `${join(root, "bin")}:${path ?? ""}`
  },
  driver() {
    return { kind: "crabbox", network: "direct" }
  },
  options() {
    return { cwd: workspace() }
  },
  async teardown() {
    if (path === undefined) delete process.env.PATH
    else process.env.PATH = path
    if (root) await rm(root, { force: true, recursive: true })
    root = undefined
  },
})
