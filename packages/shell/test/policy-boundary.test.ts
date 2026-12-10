import { describe, expect, it } from "vitest"

import { useShell } from "../src/index.ts"
import { unwrap } from "./unwrap.ts"

import type { ShellDriver } from "../src/index.ts"

const driver: ShellDriver = {
  boundary: {
    cwd: true,
    env: true,
    filesystem: { writable: false },
    network: false,
    processes: { background: false, interactive: false },
    streaming: false,
    timeout: { enforcedBy: "provider", supported: true },
  },
  async exec(command) {
    return { command, event: "command_finished", exitCode: 0, stderr: "", stdout: "ok" }
  },
}

describe("shell runtime policy boundaries", () => {
  it("does not inherit policy limits from a prototype", async () => {
    const policy = Object.create({ maxShellCalls: 0 }) as { maxShellCalls?: number }
    const runtime = useShell({ driver, policy })

    await expect(unwrap(runtime.exec("echo ok"))).resolves.toMatchObject({
      event: "command_finished",
      stdout: "ok",
    })
  })

  it("snapshots policy values when the runtime is created", async () => {
    const policy = { maxShellCalls: 1 }
    const runtime = useShell({ driver, policy })
    policy.maxShellCalls = 0

    await expect(unwrap(runtime.exec("echo ok"))).resolves.toMatchObject({
      event: "command_finished",
      stdout: "ok",
    })
  })
})
