import { execFile } from "node:child_process"
import { rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { build } from "esbuild"
import { VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { expect, it } from "vitest"

import { EMAIL_DEFINITION_ID, hubEmail } from "../src/vite.ts"
import { tempDir, writeFiles } from "./support/env.ts"
import { configureEmailPlugin, loadDefinition, resolveDefinition } from "./support/vite.ts"

it.each([["serve", false], ["serve", undefined], ["build", false], ["build", undefined]] as const)("runs generated %s Email operations with outbox=%s in a separate runtime without source files", async (command, outbox) => {
  const root = await tempDir("vitehub-email-runtime-")
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir")
  const serverDirs = [join(root, "app", "server"), join(root, "layer", "server")]
  await writeFiles(root, {
    "app/server/emails/welcome.md": "# Hello {{ data.name }}\n",
    "layer/server/emails/receipt.md": "Receipt {{ data.id }}\n",
  })
  const plugin = hubEmail({ driver: "resend", outbox, remote: outbox === false })
  await configureEmailPlugin(plugin, root, command, { config: { [VITEHUB_SERVER_DIRS]: serverDirs } })
  let alias: Record<string, string>
  if (command === "serve") {
    const id = resolveDefinition(plugin)
    const source = id === `\0${EMAIL_DEFINITION_ID}` ? loadDefinition(plugin) : undefined
    if (typeof source !== "string") throw new Error("Expected generated runtime source")
    const virtual = join(root, "virtual-definition.mjs")
    await writeFile(virtual, source)
    alias = { [EMAIL_DEFINITION_ID]: virtual }
  }
  else {
    alias = await plugin.vitehub.providerOutput!.getImportAliases!()
  }
  const output = join(root, "runtime.mjs")
  await build({
    alias,
    bundle: true,
    format: "esm",
    outfile: output,
    packages: "external",
    platform: "node",
    tsconfigRaw: {},
    stdin: {
      contents: `
        import { createOperationRegistry } from "@vite-hub/internal/operations"
        import { emailOperations } from ${JSON.stringify(resolve("src/operations.ts"))}
        const registry = createOperationRegistry([{ operations: emailOperations }])
        const context = { access: { mode: "app", sections: ["email"] }, user: null }
        const outbox = await Promise.all([
          registry.call("email.outbox-list", {}, { app: context, caller: "http" }),
          registry.call("email.outbox-show", { id: "outbox-1" }, { app: context, caller: "http" }),
          registry.call("email.outbox-clear", {}, { app: context, caller: "http" }),
        ])
        const results = await Promise.all([
          registry.call("email.preview", { template: "welcome", data: { name: "Ada" } }, { app: context, caller: "http" }),
          registry.call("email.preview", { template: "receipt", data: { id: 42 } }, { app: context, caller: "http" }),
          registry.call("email.preview", { template: "missing" }, { app: context, caller: "http" }),
          registry.call("email.preview", { template: "welcome" }, { app: { ...context, access: { mode: "app", sections: ["kv"] } }, caller: "http" }),
        ])
        console.log(JSON.stringify({ outbox, previews: results }))
      `,
      resolveDir: resolve("."),
    },
  })
  await Promise.all([...serverDirs, join(root, ".vitehub")].map(dir => rm(dir, { recursive: true })))
  const { stdout } = await promisify(execFile)(process.execPath, [output], { cwd: tmpdir() })
  const results: { outbox: unknown, previews: unknown } = JSON.parse(stdout)
  expect(results.outbox).toMatchObject(command === "serve" && outbox !== false
    ? [
        { ok: true, output: { limit: null, messages: [] } },
        { failure: { code: "EMAIL_OUTBOX_MESSAGE_NOT_FOUND", status: 404 }, ok: false },
        { ok: true, output: { cleared: 0 } },
      ]
    : Array.from({ length: 3 }, () => ({ failure: { code: command === "build" ? "EMAIL_OUTBOX_IN_BUILD" : "EMAIL_OUTBOX_DISABLED", status: 409 }, ok: false })))
  expect(results.previews).toMatchObject([
    { ok: true, output: { file: "app/server/emails/welcome.md", html: '<h1 id="hello-ada">Hello Ada</h1>', template: "welcome", text: "# Hello Ada" } },
    { ok: true, output: { file: "layer/server/emails/receipt.md", template: "receipt", text: "Receipt 42" } },
    { failure: { code: "EMAIL_TEMPLATE_NOT_FOUND", status: 404, why: expect.stringContaining("Templates: welcome, receipt.") }, ok: false },
    { failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false },
  ])
}, 30_000)
