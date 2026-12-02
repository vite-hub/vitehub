import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { redactInspectionValue } from "@vite-hub/internal/inspect"

import { hubRealtime, inspectRealtimeDefinitions } from "../src/vite.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-realtime-inspect-"))
  roots.push(root)
  for (const [file, source] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true })
    await writeFile(join(root, file), source)
  }
  return root
}

describe("Realtime inspection", () => {
  it("describes adapters, codecs, access, persistence, and driver without executing definitions", async () => {
    const root = await project({
      "server/realtime/docs.ts": `import { defineRealtime } from "vite-hub/realtime"
export default defineRealtime({ authorize: true, document: { workspace: "docs" }, history: { checkpoint: true } })
`,
      "server/realtime/content.ts": `import { defineRealtime } from "vite-hub/realtime"
import { contentDocument, contentEditor } from "./content-adapter"
throw new Error("inspection must not execute definitions")
export default defineRealtime({
  authorize: ({ mode }) => mode === "read",
  document: contentDocument("pages"),
  editor: contentEditor,
  identify: ({ request }) => null,
  persistence: { debounce: 500 },
})
`,
    })

    const summaries = await inspectRealtimeDefinitions({ driver: "memory", projectRoot: root })
    const fields = Object.fromEntries(summaries.map(summary => [summary.name, Object.fromEntries(summary.fields.map(field => [field.label, field.value]))]))

    expect(fields.docs).toEqual({
      Driver: "memory: one Node process, rooms lost on restart",
      Access: "every identified user",
      Document: "Workspace \"docs\" (Markdown file per path)",
      Editor: "built-in Markdown kit",
      History: "history.checkpoint() enabled",
      Identity: "ViteHub Auth session, required",
      Persistence: "idle save after 2000 ms (at most 10000 ms) and when the last client leaves",
    })
    expect(fields.content).toEqual({
      Driver: "memory: one Node process, rooms lost on restart",
      Access: "authorize() per document and mode",
      Document: "custom adapter (contentDocument())",
      Editor: "custom codec (contentEditor)",
      History: "none",
      Identity: "identify()",
      Persistence: "idle save after 500 ms (at most 10000 ms) and when the last client leaves",
    })
  })

  it("describes a definition without a document", async () => {
    const root = await project({
      "server/realtime/presence.ts": `import { defineRealtime } from "vite-hub/realtime"
export default defineRealtime({ authorize: () => true, document: false })
`,
    })

    const [summary] = await inspectRealtimeDefinitions({ driver: "memory", projectRoot: root })

    expect(Object.fromEntries(summary!.fields.map(field => [field.label, field.value]))).toEqual({
      Driver: "memory: one Node process, rooms lost on restart",
      Access: "authorize() per room, read only",
      Document: "none: presence only, nothing stored",
      Identity: "ViteHub Auth session when signed in",
    })
  })

  it("describes a const-asserted Agent page definition", async () => {
    const file = ".vitehub/realtime/agent-pages.mjs"
    const root = await project({
      [file]: `export default /** @type {const} */ ({ access: "public", document: false, requests: true, scope: "user" })`,
    })

    const [summary] = await inspectRealtimeDefinitions({
      contributed: [{ handler: join(root, file), name: "agent-pages", source: "contributed" }],
      driver: "memory",
      projectRoot: root,
    })

    expect(summary?.fields).toEqual(expect.arrayContaining([
      { label: "Document", value: "none: presence only, nothing stored" },
      { label: "Identity", value: "anonymous; presence names are client-asserted" },
      { label: "Access", value: "public: anyone may read and write" },
    ]))
  })

  it("shows public access and a definition that sets no access rule", async () => {
    const root = await project({
      "server/realtime/open.ts": `import { defineRealtime } from "vite-hub/realtime"
export default defineRealtime({ access: "public", document: { workspace: "docs" } })
`,
      "server/realtime/unset.ts": `export default { document: false }`,
    })

    const summaries = await inspectRealtimeDefinitions({ driver: "memory", projectRoot: root })
    const access = Object.fromEntries(summaries.map(summary => [summary.name, summary.fields.find(field => field.label === "Access")?.value]))

    expect(access).toEqual({
      open: "public: anyone may read and write",
      unset: "missing: the server rejects this definition",
    })
    for (const field of summaries.flatMap(summary => summary.fields)) expect(redactInspectionValue(field.value, field.label)).toBe(field.value)
  })

  it("reports access that the source does not establish as unknown", async () => {
    const root = await project({
      "server/realtime/constant.ts": `import { defineRealtime } from "vite-hub/realtime"
const roomAccess = "public" as const
export default defineRealtime({ access: roomAccess, document: false })
`,
      "server/realtime/signed.ts": `import { defineRealtime } from "vite-hub/realtime"
const signedIn = true as const
export default defineRealtime({ authorize: signedIn, document: false })
`,
      "server/realtime/spread.ts": `import { defineRealtime } from "vite-hub/realtime"
const shared = { access: "public" } as const
export default defineRealtime({ ...shared, document: false })
`,
    })

    const summaries = await inspectRealtimeDefinitions({ driver: "memory", projectRoot: root })
    const fields = Object.fromEntries(summaries.map(summary => [summary.name, Object.fromEntries(summary.fields.map(field => [field.label, field.value]))]))

    expect(fields.constant?.Access).toBe("unknown: not statically inspectable")
    expect(fields.signed?.Access).toBe("unknown: not statically inspectable")
    expect(fields.signed?.Identity).toBe("whether a session is used or required is not statically inspectable")
    expect(fields.spread?.Access).toBe("unknown: not statically inspectable")
  })

  it.each([
    { name: "a later opaque spread", setup: `const rules: { authorize?: true } = { authorize: true }`, options: `authorize: () => true, ...rules`, access: "unknown: not statically inspectable", identity: "unknown: not statically inspectable" },
    { name: "a later literal spread", options: `authorize: () => true, ...{ ...{ authorize: true } }`, access: "every identified user", identity: "ViteHub Auth session, required" },
    { name: "an earlier literal spread", options: `...{ authorize: () => true }, authorize: true`, access: "every identified user", identity: "ViteHub Auth session, required" },
    { name: "an unrelated spread", options: `...{ requests: true }, access: "public"`, access: "public: anyone may read and write", identity: "anonymous; presence names are client-asserted" },
    { name: "an unresolved computed name", setup: `const access = "authorize" as const`, options: `[access]: true`, access: "unknown: not statically inspectable", identity: "unknown: not statically inspectable" },
    { name: "literal computed names", options: `["authorize"]() { return true }, [0]: true, "": true`, access: "authorize() per room, read only", identity: "ViteHub Auth session when signed in" },
    { name: "an authorize getter", options: `get authorize() { return true as const }`, access: "unknown: not statically inspectable", identity: "whether a session is used or required is not statically inspectable" },
    { name: "known custom identity with unknown authorization", setup: `const rules: { authorize?: true } = { authorize: true }`, options: `...rules, identify() { return { id: "member" } }`, access: "unknown: not statically inspectable", identity: "identify(); whether it is required is not statically inspectable" },
  ])("reports access and identity with $name", async ({ setup, options, access, identity }) => {
    const root = await project({
      "server/realtime/room.ts": `import { defineRealtime } from "vite-hub/realtime"
${setup ?? ""}
export default defineRealtime({ ${options}, document: false })
`,
    })

    const [summary] = await inspectRealtimeDefinitions({ driver: "memory", projectRoot: root })

    expect(summary?.fields).toEqual(expect.arrayContaining([
      { label: "Access", value: access },
      { label: "Identity", value: identity },
    ]))
  })

  it("reports the resolved Durable Object driver through the plugin inspector", async () => {
    const root = await project({
      "server/realtime/docs.ts": `export default { document: { workspace: "docs" }, persistence: false }`,
    })
    const plugin = hubRealtime({ driver: "cloudflare", projectRoot: root })
    const config = { nitro: { preset: "cloudflare-module" }, root }
    await (plugin.config as (config: object, environment: object) => Promise<void>)(config, { command: "serve", mode: "development" })
    const contributor = typeof plugin.vitehub.inspect === "function" ? await plugin.vitehub.inspect() : plugin.vitehub.inspect
    const [summary] = await contributor!.definitions![0]!.list()

    expect(summary!.fields).toEqual(expect.arrayContaining([
      { label: "Driver", value: "cloudflare: one Durable Object per document, Yjs state in SQLite" },
      { label: "Persistence", value: "explicit saves only" },
    ]))
  })
})
