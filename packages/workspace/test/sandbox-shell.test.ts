import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { useSandbox } from "@vite-hub/sandbox"
import { sandboxShell, useShell } from "@vite-hub/shell"

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-shell-"))
  await writeFile(join(root, "notes.md"), "draft\nready to ship\n")
})

afterAll(async () => {
  await rm(root, { force: true, recursive: true })
})

describe("sandboxShell(useSandbox())", () => {
  it("runs a pipeline in a trusted-host Sandbox", async () => {
    const sandbox = useSandbox(undefined, { cwd: root, driver: "trusted-host" })
    const shell = useShell({ driver: sandboxShell(sandbox), policy: { timeout: "10s" } })
    try {
      await expect(shell.exec("grep ready notes.md | wc -l")).resolves.toEqual([undefined, expect.objectContaining({ event: "command_finished", exitCode: 0, stdout: expect.stringMatching(/^\s*1\n$/) })])
      await expect(shell.exec("exit 7")).resolves.toEqual([undefined, expect.objectContaining({ exitCode: 7 })])
      await expect(shell.exec("sleep 5", { timeout: "50ms" })).resolves.toEqual([undefined, expect.objectContaining({ event: "command_timed_out", timedOut: true })])
    }
    finally {
      await shell.close()
      await sandbox.close()
    }
  })
})
