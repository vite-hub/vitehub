import { codexDriver, defineAgent } from "@vite-hub/agent"
import { skills } from "@vite-hub/agent/capabilities"
import { createWorkspace, defineWorkspace } from "@vite-hub/workspace"
import { describe, expect, it, vi } from "vitest"

import { skillSource } from "../src/skills.ts"

const markdown = "---\nname: release\ndescription: Check a release.\n---\n\n# Release\n"
const files = { "SKILL.md": markdown, "references/checklist.md": "Run the tests.", "assets/logo.png": new Uint8Array([137, 80]) }

describe("skillSource", () => {
  it("rejects an incomplete stored selection before loading files", async () => {
    const load = vi.fn(async () => ({ revision: "v3", files }))
    const source = skillSource({
      name: "release", revision: "v3", load,
      revisions: {
        agent: "review", list: () => ["v3"],
        store: { get: async () => [undefined, ["v3"]], set: async () => [undefined, undefined] },
      },
    })
    await expect(source.getKeys({ rootDir: "/" })).rejects.toMatchObject({ code: "SKILL_REVISION_INVALID" })
    expect(load).not.toHaveBeenCalled()
  })

  it("loads a complete revision on first use and mounts it through skills()", async () => {
    const load = vi.fn(async () => ({ revision: "v3", files }))
    const source = skillSource({ name: "release", revision: "v3", load })
    const agent = defineAgent({
      runtime: false,
      driver: codexDriver(),
      workspace: { materialize: "none" },
      capabilities: [skills({ path: "skills/release", source })],
    })
    const workspace = createWorkspace({
      name: "review",
      ...defineWorkspace({ store: { driver: "memory" }, sources: agent.sources }),
    })
    expect(load).not.toHaveBeenCalled()
    expect(await workspace.readFile("skills/release/SKILL.md")).toBe(markdown)
    expect(await workspace.readFile("skills/release/references/checklist.md")).toBe("Run the tests.")
    expect(await workspace.readFile("skills/release/assets/logo.png", { encoding: "binary" })).toEqual(files["assets/logo.png"])
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ revision: "v3" }))
  })

  it("isolates readers, retries a rejected load and shares a pending read within a reader", async () => {
    const load = vi.fn(async () => ({ revision: "v3", files })).mockRejectedValueOnce(new Error("Access denied"))
    const source = skillSource({ name: "release", revision: "v3", load })
    const ctx = { rootDir: "/", signal: new AbortController().signal }
    await expect(source.getKeys(ctx)).rejects.toThrow("Access denied")
    const [keys, item] = await Promise.all([source.getKeys(ctx), source.getItem("SKILL.md", ctx)])
    expect(keys.sort()).toEqual(Object.keys(files).sort())
    expect(item.content).toBe(markdown)
    expect(load).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenCalledWith({ revision: "v3", signal: ctx.signal })
    await source.getKeys({ rootDir: "/" })
    expect(load).toHaveBeenCalledTimes(3)
  })

  it.each([
    ["v2", files, "SKILL_REVISION_MISMATCH"],
    ["v3", { "SKILL.md": markdown.replace("release", "other") }, "SKILL_INVALID_FRONTMATTER"],
    ["v3", { ...files, "../escape": "x" }, "SKILL_INVALID_PATH"],
    ["v3", { "missing.md": "x" }, "SKILL_FILE_MISSING"],
  ] as const)("refuses a whole folder on %s with %s (%s)", async (revision, folder, code) => {
    const source = skillSource({ name: "release", revision: "v3", load: async () => ({ revision, files: folder }) })
    await expect(source.getItem("references/checklist.md", { rootDir: "/" })).rejects.toMatchObject({ code })
  })
})
