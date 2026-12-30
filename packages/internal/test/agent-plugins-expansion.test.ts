import { realpath } from "node:fs/promises"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { expandPluginArgs, expandPluginPlaceholders, expandStdioServer, isLexicallyContained, resolveContainedPath, resolvePluginRelativePath, resolveStdioCwd } from "../src/agent-plugins/index.ts"
import { fixturesRoot, specExamples } from "./agent-plugins/oracle.ts"

const directories = { root: "/plugins/a", data: "/data/a" }

describe("placeholder expansion", () => {
  it.each([
    ["${PLUGIN_ROOT}/dist/server.js", "/plugins/a/dist/server.js"],
    ["--data=${PLUGIN_DATA} --root=${PLUGIN_ROOT} ${PLUGIN_ROOT}", "--data=/data/a --root=/plugins/a /plugins/a"],
    ["${PLUGIN_ROOTS} $PLUGIN_ROOT ${plugin_root} ${ PLUGIN_ROOT } ${HOME} $${PLUGIN_DATA", "${PLUGIN_ROOTS} $PLUGIN_ROOT ${plugin_root} ${ PLUGIN_ROOT } ${HOME} $${PLUGIN_DATA"],
    ["\\${PLUGIN_ROOT}", "\\/plugins/a"],
  ])("expands %s", (text, expected) => {
    expect(expandPluginPlaceholders(text, directories)).toBe(expected)
  })

  it("does not expand the text that a replacement adds", () => {
    expect(expandPluginPlaceholders("${PLUGIN_ROOT}|${PLUGIN_DATA}", { root: "${PLUGIN_DATA}", data: "${PLUGIN_ROOT}" })).toBe("${PLUGIN_DATA}|${PLUGIN_ROOT}")
    expect(expandPluginPlaceholders("${PLUGIN_ROOT}", { root: "/a/$&/$1", data: "/d" })).toBe("/a/$&/$1")
  })

  it("expands `args`, `env` values and `cwd` of a stdio server, and no `env` name", () => {
    expect(expandStdioServer({ args: ["${PLUGIN_ROOT}/a"], env: { "${PLUGIN_ROOT}": "${PLUGIN_DATA}/db" }, cwd: "${PLUGIN_DATA}/work" }, directories)).toEqual({
      args: ["/plugins/a/a"],
      env: { "${PLUGIN_ROOT}": "/data/a/db" },
      cwd: { base: "/data/a", path: "/data/a/work" },
    })
    expect(expandStdioServer({}, directories)).toEqual({ args: [], env: {}, cwd: { base: "/plugins/a", path: "/plugins/a" } })
    expect(expandPluginArgs(["${PLUGIN_DATA}", "a"], directories)).toEqual(["/data/a", "a"])
  })

  it("expands the examples of the specification", () => {
    const servers = specExamples.filter(example => ["4.1 General requirements", "9.2 Placeholder expansion"].includes(example.heading)).flatMap(example => Object.values<{ args?: string[], env?: Record<string, string>, cwd?: string }>(Object(example.value).mcpServers))
    const expanded = JSON.stringify(servers.map(server => expandStdioServer(server, directories)))

    expect(servers).toHaveLength(3)
    expect(JSON.stringify(servers)).toContain("${PLUGIN_")
    expect(expanded).not.toContain("${PLUGIN_")
    expect(expanded).toContain("/plugins/a/")
  })
})

describe("path containment", () => {
  it.each([
    ["./work", { base: "/plugins/a", path: "/plugins/a/work" }],
    ["./", { base: "/plugins/a", path: "/plugins/a" }],
    ["./a/../b", { base: "/plugins/a", path: "/plugins/a/b" }],
    ["${PLUGIN_ROOT}", { base: "/plugins/a", path: "/plugins/a" }],
    ["${PLUGIN_ROOT}/x", { base: "/plugins/a", path: "/plugins/a/x" }],
    ["${PLUGIN_DATA}", { base: "/data/a", path: "/data/a" }],
    ["${PLUGIN_DATA}/x/y", { base: "/data/a", path: "/data/a/x/y" }],
    ["./${PLUGIN_DATA}", { base: "/plugins/a", path: "/plugins/a/data/a" }],
    [undefined, { base: "/plugins/a", path: "/plugins/a" }],
    [".", undefined],
    ["work", undefined],
    ["/plugins/a/work", undefined],
    ["./..", undefined],
    ["./a/../../b", undefined],
    ["${PLUGIN_ROOT}/..", undefined],
    ["${PLUGIN_DATA}/../b", undefined],
    ["${PLUGIN_ROOT}x", undefined],
  ])("resolves the cwd %s", (cwd, expected) => {
    expect(resolveStdioCwd(cwd, directories)).toEqual(expected)
  })

  it("resolves a plugin-relative path and rejects one that leaves the root", () => {
    expect(resolvePluginRelativePath("./bin/run me", "/plugins/a")).toEqual({ base: "/plugins/a", path: "/plugins/a/bin/run me" })
    expect(resolvePluginRelativePath("./../b", "/plugins/a")).toBeUndefined()
    expect(resolvePluginRelativePath("bin/run", "/plugins/a")).toBeUndefined()
    expect(isLexicallyContained("./a/..")).toBe(true)
    expect(isLexicallyContained("./a/../..")).toBe(false)
  })

  it("uses the realpath of the caller to reject a link that leaves the base directory", async () => {
    const links: Record<string, string> = { "/plugins/a/out": "/etc", "/plugins/a/in": "/plugins/a/bin" }
    const resolveLink = (path: string) => links[path] ?? path

    await expect(resolveContainedPath({ base: "/plugins/a", path: "/plugins/a/in" }, resolveLink)).resolves.toBe("/plugins/a/bin")
    await expect(resolveContainedPath({ base: "/plugins/a", path: "/plugins/a/out" }, resolveLink)).resolves.toBeUndefined()
    await expect(resolveContainedPath({ base: "/plugins/a", path: "/plugins/a/none" }, () => Promise.reject(new Error("ENOENT")))).rejects.toThrow("ENOENT")
  })

  it.skipIf(process.platform === "win32")("rejects the links of the recovery fixture with the realpath of the filesystem", async () => {
    const root = join(fixturesRoot, "conformance/plugins/agent-plugins-conformance-recovery")

    await expect(resolveContainedPath(resolveStdioCwd("./escape-link", { root, data: "/data/a" })!, realpath)).resolves.toBeUndefined()
    await expect(resolveContainedPath(resolvePluginRelativePath("./escape-command-posix", root)!, realpath)).resolves.toBeUndefined()
    await expect(resolveContainedPath(resolvePluginRelativePath("./escape-command-windows.exe", root)!, realpath)).rejects.toThrow("ENOENT")
    await expect(resolveContainedPath(resolvePluginRelativePath("./dist/probe.mjs", root)!, realpath)).resolves.toBe(join(await realpath(root), "dist/probe.mjs"))
  })
})
