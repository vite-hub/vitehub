import { describe, expect, it } from "vitest"
import { resolveSandbox } from "@vite-hub/sandbox"

import { defineWorkspace } from "../src/core/define.ts"
import { createWorkspace } from "../src/core/workspace.ts"

describe("Workspace Session on a trusted-host Sandbox", () => {
  it("runs commands in the host cwd when target is not set", async () => {
    const docs = createWorkspace({ ...defineWorkspace({ store: { driver: "memory" } }), name: "docs" })
    await docs.writeFile("README.md", "hello\n")
    const host = await (await resolveSandbox({ runtime: "trusted-host" }, {})).open()
    try {
      const session = await docs.startSession({ host })
      try {
        await expect(session.exec("cat", ["README.md"])).resolves.toMatchObject({ exitCode: 0, stdout: "hello\n" })
        await expect(session.exec("pwd")).resolves.toMatchObject({ stdout: `${host.cwd}\n` })
        await session.exec("sh", ["-c", "echo changed > README.md"])
        await session.commit()
      }
      finally {
        await session.close()
      }
      await expect(docs.readFile("README.md")).resolves.toBe("changed\n")
    }
    finally {
      await host.close()
    }
  })
})
