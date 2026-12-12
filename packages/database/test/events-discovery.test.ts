import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, expect, it } from "vitest"

import { findEventListeners, renderEventsPlugin, renderEventsSweepSchedule } from "../src/internal/events-discovery.ts"

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async root => await rm(root, { force: true, recursive: true })))
})

async function serverDir(files: string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-events-"))
  roots.push(root)
  await mkdir(join(root, "events"), { recursive: true })
  for (const file of files) await writeFile(join(root, "events", file), "export default {}\n")
  return root
}

it("names each listener by its file and skips helpers and declarations", async () => {
  const server = await serverDir(["notify-team.ts", "audit.mjs", "_shared.ts", "types.d.ts", "README.md"])
  expect(findEventListeners([server, join(server, "missing")])).toEqual([
    { file: join(server, "events", "audit.mjs"), name: "audit" },
    { file: join(server, "events", "notify-team.ts"), name: "notify-team" },
  ])
})

it("rejects a file name that cannot be a listener name", async () => {
  const server = await serverDir(["notifyTeam.ts"])
  expect(() => findEventListeners([server])).toThrow(expect.objectContaining({ code: "DATABASE_EVENT_LISTENER_NAME_INVALID" }))
})

it("rejects two listeners with one name", async () => {
  const layer = await serverDir(["audit.ts"])
  const app = await serverDir(["audit.mjs"])
  expect(() => findEventListeners([layer, app])).toThrow(expect.objectContaining({ code: "DATABASE_EVENT_LISTENER_DUPLICATE" }))
})

it("renders a plugin that installs the listeners by name", () => {
  expect(renderEventsPlugin([{ file: "/app/server/events/audit.ts", name: "audit" }], "@vite-hub/database/events")).toBe([
    "import { installEvents } from \"@vite-hub/database/events\"",
    "import listener0 from \"/app/server/events/audit.ts\"",
    "",
    "export default function viteHubEvents() {",
    "  installEvents({ \"audit\": listener0 })",
    "}",
    "",
  ].join("\n"))
})

it("renders a recovery Schedule with a literal cron that sweeps the deliveries", () => {
  const source = renderEventsSweepSchedule()
  expect(source).toContain("cron: \"*/5 * * * *\"")
  expect(source).toContain("useEvents().sweep()")
})
