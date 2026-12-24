import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { discoverConnectionDefinitions } from "../src/discovery.ts"
import { tempDir, writeFiles } from "./support/fs.ts"

const createTempProject = () => tempDir("vitehub-connections-discovery-")
const touch = (root: string, ...paths: string[]) => writeFiles(root, Object.fromEntries(paths.map(path => [path, "export default {}\n"])))

describe("discoverConnectionDefinitions", () => {
  it("discovers server connections by file path", async () => {
    const root = await createTempProject()
    await touch(root, "server/connections/gmail.ts", "server/connections/google/drive.ts", "server/connections/billing/index.ts")

    expect(discoverConnectionDefinitions({ rootDir: root })).toEqual([
      { handler: join(root, "server/connections/billing/index.ts"), name: "billing", source: "server-connections" },
      { handler: join(root, "server/connections/gmail.ts"), name: "gmail", source: "server-connections" },
      { handler: join(root, "server/connections/google/drive.ts"), name: "google/drive", source: "server-connections" },
    ])
  })

  it("preserves filesystem-valid punctuation, spaces, and Unicode in names", async () => {
    const root = await createTempProject()
    await touch(root, "server/connections/sales+ops.ts", "server/connections/team/客户 inbox.ts")
    expect(discoverConnectionDefinitions({ rootDir: root }).map(definition => definition.name).sort())
      .toEqual(["sales+ops", "team/客户 inbox"])
  })

  it("rejects names with surrounding whitespace", async () => {
    const root = await createTempProject()
    await touch(root, "server/connections/ mail.ts")
    expect(() => discoverConnectionDefinitions({ rootDir: root })).toThrow(expect.objectContaining({ code: "CONNECTIONS_INVALID_NAME", fix: expect.stringContaining("Rename") }))
  })

  it("preserves discovered names longer than the old management limit", async () => {
    const root = await createTempProject()
    await touch(root, `server/connections/${"n".repeat(129)}.ts`)
    expect(discoverConnectionDefinitions({ rootDir: root })[0]?.name).toBe("n".repeat(129))
  })

  it("limits nested names to the default Env key capacity", async () => {
    const root = await createTempProject()
    const name = ["a".repeat(166), "b".repeat(166), "c".repeat(167)].join("/")
    await touch(root, `server/connections/${name}.ts`)
    expect(discoverConnectionDefinitions({ rootDir: root })[0]?.name).toBe(name)
    await touch(root, `server/connections/${name}d.ts`)
    expect(() => discoverConnectionDefinitions({ rootDir: root })).toThrow("exceeds 501 characters")
  })

  it("returns no definitions without a connections directory", async () => {
    const root = await createTempProject()
    await touch(root, "server/channels/alerts.ts")

    expect(discoverConnectionDefinitions({ rootDir: root })).toEqual([])
  })

  it("uses configured server directories instead of the default", async () => {
    const root = await createTempProject()
    await touch(root, "server/connections/ignored.ts", "custom-server/connections/gmail.ts")

    expect(discoverConnectionDefinitions({ rootDir: root, serverDirs: [join(root, "custom-server")] })).toEqual([
      { handler: join(root, "custom-server/connections/gmail.ts"), name: "gmail", source: "server-connections" },
    ])
  })

  it("rejects duplicate names across server directories", async () => {
    const root = await createTempProject()
    await touch(root, "a/connections/gmail.ts", "b/connections/gmail.ts")

    expect(() => discoverConnectionDefinitions({ rootDir: root, serverDirs: [join(root, "a"), join(root, "b")] }))
      .toThrow("Duplicate connection name \"gmail\"")
  })
})

describe("suffix files of a framework", () => {
  it("leaves a route file that ends in .connection.ts to its framework", async () => {
    const root = await createTempProject()
    await writeFiles(root, { "app/routes/oauth.connection.ts": "export async function action() {\n  return Response.json({ ok: true })\n}\n" })
    await touch(root, "src/gmail.connection.ts")

    expect(discoverConnectionDefinitions({ rootDir: root }).map(definition => definition.name)).toEqual(["gmail"])
  })
})
