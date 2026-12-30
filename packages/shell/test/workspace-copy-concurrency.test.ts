import { describe, expect, it } from "vitest"

import { createWritableWorkspaceFs } from "../src/workspace/filesystem.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"

const pause = (ms = 3) => new Promise<void>(resolve => setTimeout(resolve, ms))

describe("shell workspace copyWorkspacePath concurrency", () => {
  it("copies directories and files with bounded concurrency while preserving all contents", async () => {
    const initial: Record<string, string> = {}
    for (let i = 0; i < 24; i++) {
      initial[`src/dir-${i % 4}/file-${String(i).padStart(2, "0")}.txt`] = `body-${i}`
    }
    const workspace = new MemoryWorkspace(initial)
    let activeWrites = 0
    let maxWrites = 0
    const origWrite = workspace.writeFile.bind(workspace)
    workspace.writeFile = async (path, content) => {
      activeWrites++
      maxWrites = Math.max(maxWrites, activeWrites)
      await pause(3)
      activeWrites--
      await origWrite(path, content)
    }

    const fs = createWritableWorkspaceFs(workspace)
    await fs.cp("/workspace/src", "/workspace/dst", { recursive: true })

    expect(maxWrites).toBeGreaterThan(1)
    expect(maxWrites).toBeLessThanOrEqual(16)
    expect(await fs.readFile("/workspace/dst/dir-0/file-00.txt")).toBe("body-0")
    expect(await fs.readFile("/workspace/dst/dir-3/file-23.txt")).toBe("body-23")
  })
})
