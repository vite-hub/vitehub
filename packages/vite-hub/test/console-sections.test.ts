import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import {
  consoleSectionGroupIds,
  consoleSectionGroupLabels,
  groupConsoleSections,
  consoleBuiltinSectionIds,
  consoleGoToKey,
  consoleOverviewShortcut,
  consoleSectionDetails,
  consoleSectionShortcut,
  consoleSectionShortcutKeys,
  consoleSectionRouteName,
  prioritizeConsoleSectionIds,
  readLastConsoleSection,
  rememberConsoleSection,
  resolveConsoleSectionGroup,
  resolveConsoleSectionIds,
} from "../src/console/runtime/sections.ts"
import { consoleContributedSections } from "../src/console/contributions.ts"
import { isConsoleSectionRevoked, loadConsoleNavigation, parseConsoleNavigation, seedConsoleNavigation, setConsoleMcpSection } from "../src/console/runtime/client/sections.ts"

function memoryStorage(initial?: string) {
  let value = initial ?? null
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next
    },
  }
}

describe("Console section preferences", () => {
  it("derives enabled primitive sections, and Workflow only from `workflow`", () => {
    expect(resolveConsoleSectionIds({ agent: true, blob: true, database: true, kv: true, queue: true, rateLimit: true, sandbox: { tasks: true }, schedule: true, workflow: true, workspace: true })).toEqual([
      "agents",
      "skills",
      "usage",
      "channels",
      "blob",
      "databases",
      "kv",
      "rate-limits",
      "sandbox-tasks",
      "workspaces",
      "workflows",
      "queues",
      "schedules",
    ])
    expect(resolveConsoleSectionIds({ agent: true })).toEqual(["agents", "skills", "usage", "channels"])
    expect(resolveConsoleSectionIds({ agent: true, workflow: { driver: "vercel" } })).toEqual([
      "agents",
      "skills",
      "usage",
      "channels",
      "workflows",
    ])
    expect(resolveConsoleSectionIds({ agent: true, queue: false, schedule: false, workflow: false })).toEqual(["agents", "skills", "usage", "channels"])
    expect(resolveConsoleSectionIds({})).toEqual([])
    expect(resolveConsoleSectionIds({ comments: true, database: true })).toEqual(["comments", "databases"])
    expect(resolveConsoleSectionIds({ env: true })).toEqual(["env"])
    expect(resolveConsoleSectionIds({ env: false })).toEqual([])
  })

  it("prioritizes the last active section without losing configured sections", () => {
    expect(prioritizeConsoleSectionIds(["agents", "usage", "kv"], "kv")).toEqual(["kv", "agents", "usage"])
    expect(prioritizeConsoleSectionIds(["agents", "usage", "blob", "databases", "kv", "rate-limits", "sandbox-tasks", "workspaces", "workflows", "queues", "schedules"], "schedules")).toEqual([
      "schedules",
      "agents",
      "usage",
      "blob",
      "databases",
      "kv",
      "rate-limits",
      "sandbox-tasks",
      "workspaces",
      "workflows",
      "queues",
    ])
    expect(prioritizeConsoleSectionIds(["agents"], "kv")).toEqual(["agents"])
    expect(prioritizeConsoleSectionIds(["agents", "usage", "kv"], undefined)).toEqual(["agents", "usage", "kv"])
  })

  it("persists and validates the last section", () => {
    const storage = memoryStorage()

    expect(readLastConsoleSection(storage)).toBeUndefined()
    rememberConsoleSection("schedules", storage)
    expect(readLastConsoleSection(storage)).toBe("schedules")
    expect(readLastConsoleSection(memoryStorage("future-primitive"))).toBe("future-primitive")
    expect(readLastConsoleSection(memoryStorage("Future Primitive"))).toBeUndefined()
  })

  it("keeps navigation usable when browser storage is unavailable", () => {
    const storage = {
      getItem: () => { throw new Error("Storage disabled") },
      setItem: () => { throw new Error("Storage disabled") },
    }

    expect(readLastConsoleSection(storage)).toBeUndefined()
    expect(() => rememberConsoleSection("agents", storage)).not.toThrow()
  })
})

describe("Console section routes", () => {
  it("gives every built-in section a client route and adds owner contributions dynamically", () => {
    const client = readFileSync(new URL("../src/console/runtime/client/main.js", import.meta.url), "utf8")
    const routedSections = new Set([...client.matchAll(/consoleSection: "([^"]+)"/g)].map(match => match[1]))

    expect([...routedSections].sort()).toEqual([...consoleBuiltinSectionIds].sort())
    for (const section of consoleBuiltinSectionIds) {
      expect(consoleSectionDetails[section].routeName).toBe(consoleSectionRouteName(section))
      expect(client).toContain(`name: "${consoleSectionDetails[section].routeName}"`)
    }
    expect(client).toContain("subscribeConsoleNavigation(sectionsBase, addContributedRoutes)")
    expect(client).toContain("const name = consoleSectionRouteName(section)")
    expect(client).toContain("consolePendingSectionRoute,")
    expect(client).toContain("return resolveConsoleSectionDeepLink(router, to, async () => {")
  })
})

describe("MCP section of a project", () => {
  it("joins the AI group while the app announces a server, in every later answer, and never counts as revoked", async () => {
    seedConsoleNavigation("/mcp-sections", parseConsoleNavigation({ sections: ["kv", "agents", "env"] }))
    expect((await loadConsoleNavigation("/mcp-sections"))?.sections).toEqual(["kv", "agents", "env"])

    setConsoleMcpSection("/mcp-sections", true)
    expect((await loadConsoleNavigation("/mcp-sections"))?.sections).toEqual(["kv", "mcp", "agents", "env"])
    seedConsoleNavigation("/mcp-sections", parseConsoleNavigation({ sections: ["kv", "env"] }))
    expect((await loadConsoleNavigation("/mcp-sections"))?.sections).toEqual(["kv", "mcp", "env"])
    expect(isConsoleSectionRevoked("mcp", { sections: ["env"] })).toBe(false)
    expect(isConsoleSectionRevoked("kv", { sections: ["env"] })).toBe(true)

    setConsoleMcpSection("/mcp-sections", false)
    expect((await loadConsoleNavigation("/mcp-sections"))?.sections).toEqual(["kv", "env"])
  })
})

describe("Console section groups", () => {
  it("groups the sidebar by purpose, keeps the navigation order, and puts unknown sections last", () => {
    const ids = ["env", "agents", "usage", "comments", "blob", "databases", "auth", "email", "kv", "rate-limits", "sandbox-tasks", "workspaces", "workflows", "queues", "schedules", "custom-tool"]
    const groups = groupConsoleSections(ids.map(id => ({ id }))).map(group => group.map(section => section.id))
    expect(groups).toEqual([
      ["comments"],
      ["blob", "databases", "kv", "workspaces"],
      ["auth", "email"],
      ["agents", "usage"],
      ["env", "rate-limits", "sandbox-tasks", "workflows", "queues", "schedules"],
      ["custom-tool"],
    ])
  })

  it("drops empty groups", () => {
    expect(groupConsoleSections([{ id: "kv" }, { id: "env" }]).map(group => group.map(section => section.id))).toEqual([["kv"], ["env"]])
  })

  it("does not read inherited keys as groups", () => {
    expect(groupConsoleSections([{ id: "constructor" }]).map(group => group.map(section => section.id))).toEqual([["constructor"]])
  })

  it("labels every group and resolves the group of one section", () => {
    expect(consoleSectionGroupIds.map(group => consoleSectionGroupLabels[group])).toEqual(["Site", "Data", "Users", "AI", "Runtime", "More"])
    expect(resolveConsoleSectionGroup("usage")).toBe("ai")
    expect(resolveConsoleSectionGroup("schedules")).toBe("runtime")
    expect(resolveConsoleSectionGroup("connections")).toBe("runtime")
    expect(resolveConsoleSectionGroup("custom-tool")).toBe("more")
    expect(resolveConsoleSectionGroup("constructor")).toBe("more")
  })
})

describe("Console Go to shortcuts", () => {
  it("gives every built-in and contributed section one unique chord", () => {
    const known = [...consoleBuiltinSectionIds, ...consoleContributedSections.keys()]
    for (const section of known) expect(consoleSectionShortcut(section)?.[0]).toBe(consoleGoToKey)
    expect(Object.keys(consoleSectionShortcutKeys).sort()).toEqual([...new Set(known)].sort())
    const keys = [consoleOverviewShortcut[1], ...Object.values(consoleSectionShortcutKeys)]
    expect(new Set(keys).size).toBe(keys.length)
    for (const key of keys) expect(key).toMatch(/^[a-z]$/)
  })

  it("keeps the documented chords stable", () => {
    expect(consoleOverviewShortcut).toEqual(["g", "o"])
    expect(
      Object.fromEntries(
        Object.keys(consoleSectionShortcutKeys).map(section => [section, consoleSectionShortcut(section)?.join(" ")]),
      ),
    ).toEqual({
      auth: "g h",
      agents: "g a",
      content: "g t",
      skills: "g i",
      comments: "g n",
      usage: "g u",
      channels: "g v",
      mcp: "g p",
      databases: "g d",
      kv: "g k",
      cache: "g j",
      logs: "g l",
      blob: "g b",
      workspaces: "g w",
      workflows: "g f",
      queues: "g q",
      schedules: "g s",
      "sandbox-tasks": "g x",
      env: "g e",
      email: "g m",
      "rate-limits": "g r",
      site: "g c",
      setup: "g y",
    })
  })

  it("gives no chord to unknown or inherited section ids", () => {
    expect(consoleSectionShortcut("custom-tool")).toBeUndefined()
    expect(consoleSectionShortcut("constructor")).toBeUndefined()
  })
})
