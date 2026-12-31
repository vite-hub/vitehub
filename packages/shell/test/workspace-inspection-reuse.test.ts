import { afterEach, describe, expect, it, vi } from "vitest"

import { loadJustBashBrowser } from "../src/internal/just-bash.ts"
import type { JustBashInstance } from "../src/internal/just-bash.ts"
import { createJustBashDriver } from "../src/providers/just-bash.ts"
import {
  createReadonlyWorkspaceFs,
  runWorkspaceInspectionCommand,
  workspaceMountPoint,
} from "../src/workspace/index.ts"
import { MemoryWorkspace } from "./workspace-test-utils.ts"

async function trackBashInstances() {
  const justBash = await loadJustBashBrowser()
  const instances = new Set<object>()
  const originalExec = justBash.Bash.prototype.exec
  const spy = vi.spyOn(justBash.Bash.prototype, "exec").mockImplementation(function (
    this: JustBashInstance,
    ...args: Parameters<JustBashInstance["exec"]>
  ) {
    instances.add(this)
    return originalExec.apply(this, args)
  })
  return {
    count: () => instances.size,
    restore: () => spy.mockRestore(),
  }
}

describe("runWorkspaceInspectionCommand driver reuse", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("reuses the cached JustBashDriver across sequential calls without state bleed", async () => {
    const tracker = await trackBashInstances()
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
      "models/orders.sql": "select 1\n",
    })
    const fs = createReadonlyWorkspaceFs(workspace)

    await expect(runWorkspaceInspectionCommand(workspace, "cd models; export LEAKED=yes; LOCAL=1; pwd", {
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "/workspace/models\n",
    })

    await expect(runWorkspaceInspectionCommand(workspace, 'echo "$LEAKED|$LOCAL|$(pwd)"', {
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "||/workspace\n",
    })

    await expect(runWorkspaceInspectionCommand(workspace, "cat README.md", {
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "# Docs\n",
    })

    expect(tracker.count()).toBe(1)
  })

  it("canonicalizes command allowlists and detects caller array mutations", async () => {
    const tracker = await trackBashInstances()
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n" })
    const fs = createReadonlyWorkspaceFs(workspace)
    const commands = ["cat", "ls"]

    await expect(runWorkspaceInspectionCommand(workspace, "cat README.md", {
      commands,
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({ exitCode: 0, stdout: "# Docs\n" })

    await expect(runWorkspaceInspectionCommand(workspace, "cat README.md", {
      commands: ["ls", "cat", "cat"],
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({ exitCode: 0, stdout: "# Docs\n" })

    expect(tracker.count()).toBe(1)

    commands.push("pwd")
    await expect(runWorkspaceInspectionCommand(workspace, "pwd", {
      commands,
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({ exitCode: 0, stdout: "/workspace\n" })

    expect(tracker.count()).toBe(2)
  })

  it("isolates distinct networkGrants objects and concurrent invocations on the same fs", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
      "models/orders.sql": "select 1\n",
    })
    const fs = createReadonlyWorkspaceFs(workspace)
    const grantA = {
      executeSourceRequest: vi.fn(async (req: { url: string }) => {
        await new Promise(resolve => setTimeout(resolve, 10))
        return { content: `grantA:${req.url}\n` }
      }),
    }
    const grantB = {
      executeSourceRequest: vi.fn(async (req: { url: string }) => ({ content: `grantB:${req.url}\n` })),
    }
    const commands = ["cat", "cd", "curl", "echo", "pwd"]

    const results = await Promise.all([
      runWorkspaceInspectionCommand(workspace, "curl https://portal.example.com/a1", {
        commands,
        cwd: workspaceMountPoint,
        fs,
        networkGrants: grantA,
      }),
      runWorkspaceInspectionCommand(workspace, "curl https://portal.example.com/b1", {
        commands,
        cwd: workspaceMountPoint,
        fs,
        networkGrants: grantB,
      }),
      runWorkspaceInspectionCommand(workspace, "curl https://portal.example.com/a2", {
        commands,
        cwd: workspaceMountPoint,
        fs,
        networkGrants: grantA,
      }),
      runWorkspaceInspectionCommand(workspace, "cd models; pwd", {
        commands,
        cwd: workspaceMountPoint,
        fs,
      }),
      runWorkspaceInspectionCommand(workspace, "pwd", {
        commands,
        cwd: "/workspace/models",
        fs,
      }),
    ])

    expect(results[0]).toMatchObject({ exitCode: 0, stdout: "grantA:https://portal.example.com/a1\n" })
    expect(results[1]).toMatchObject({ exitCode: 0, stdout: "grantB:https://portal.example.com/b1\n" })
    expect(results[2]).toMatchObject({ exitCode: 0, stdout: "grantA:https://portal.example.com/a2\n" })
    expect(results[3]).toMatchObject({ exitCode: 0, stdout: "/workspace/models\n" })
    expect(results[4]).toMatchObject({ exitCode: 0, stdout: "/workspace/models\n" })

    expect(grantA.executeSourceRequest).toHaveBeenCalledTimes(2)
    expect(grantB.executeSourceRequest).toHaveBeenCalledTimes(1)
  })

  it("reuses the fallback driver when networkGrants bypass an injected driver", async () => {
    const tracker = await trackBashInstances()
    const workspace = new MemoryWorkspace({})
    const fs = createReadonlyWorkspaceFs(workspace)
    const injectedDriver = createJustBashDriver({ commands: ["curl"], cwd: workspaceMountPoint, fs })

    const grant = {
      executeSourceRequest: vi.fn(async (req: { url: string }) => ({ content: `ok:${req.url}\n` })),
    }

    await expect(runWorkspaceInspectionCommand(workspace, "curl https://portal.example.com/one", {
      commands: ["curl"],
      cwd: workspaceMountPoint,
      driver: injectedDriver,
      fs,
      networkGrants: grant,
    })).resolves.toMatchObject({ exitCode: 0, stdout: "ok:https://portal.example.com/one\n" })

    await expect(runWorkspaceInspectionCommand(workspace, "curl https://portal.example.com/two", {
      commands: ["curl"],
      cwd: workspaceMountPoint,
      driver: injectedDriver,
      fs,
      networkGrants: grant,
    })).resolves.toMatchObject({ exitCode: 0, stdout: "ok:https://portal.example.com/two\n" })

    expect(tracker.count()).toBe(1)
  })

  it("bounds cached drivers per fs with LRU eviction", async () => {
    const tracker = await trackBashInstances()
    const files: Record<string, string> = {}
    for (let index = 0; index < 17; index++) {
      files[`d${index}/file.txt`] = `${index}\n`
    }
    const workspace = new MemoryWorkspace(files)
    const fs = createReadonlyWorkspaceFs(workspace)

    for (let index = 0; index < 17; index++) {
      await expect(runWorkspaceInspectionCommand(workspace, "pwd", {
        commands: ["pwd"],
        cwd: `/workspace/d${index}`,
        fs,
      })).resolves.toMatchObject({ exitCode: 0, stdout: `/workspace/d${index}\n` })
    }
    expect(tracker.count()).toBe(17)

    await expect(runWorkspaceInspectionCommand(workspace, "pwd", {
      commands: ["pwd"],
      cwd: "/workspace/d16",
      fs,
    })).resolves.toMatchObject({ exitCode: 0, stdout: "/workspace/d16\n" })
    expect(tracker.count()).toBe(17)

    await expect(runWorkspaceInspectionCommand(workspace, "pwd", {
      commands: ["pwd"],
      cwd: "/workspace/d0",
      fs,
    })).resolves.toMatchObject({ exitCode: 0, stdout: "/workspace/d0\n" })
    expect(tracker.count()).toBe(18)
  })
})
