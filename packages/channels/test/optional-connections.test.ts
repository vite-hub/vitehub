import { execFile } from "node:child_process"
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { bundleEsmEntry } from "@vite-hub/internal/build/rolldown"
import { it } from "vitest"

it("bundles the adapters without Connections or Forge and reports a missing Connections only when Bluesky runs", async () => {
  const root = await mkdtemp(join(tmpdir(), "vitehub-channels-no-connections-"))
  try {
    const entry = join(root, "entry.mjs")
    const output = join(root, "output.mjs")
    await cp(new URL("../dist/", import.meta.url), join(root, "dist"), { recursive: true })
    await writeFile(entry, 'export { bluesky, forgejo, github, gitlab, gmail, webhook } from "./dist/adapters.js"\n')
    await mkdir(join(root, "node_modules/@vite-hub"), { recursive: true })
    for (const name of ["@vite-hub/kv", "@vite-hub/runtime", "@vite-hub/webhooks", "nostics", "pathe", "valibot"]) {
      const location = await realpath(new URL(`../node_modules/${name}`, import.meta.url))
      await symlink(location, join(root, "node_modules", name), "junction")
    }
    await bundleEsmEntry(entry, output, { platform: "node", workingDir: root })

    await writeFile(join(root, "check.mjs"), `
      import assert from "node:assert/strict"
      import { bluesky, forgejo, github, gitlab, gmail, webhook } from "./output.mjs"
      assert.equal(webhook({ secret: false }).kind, "webhook")
      assert.equal(gmail().kind, "gmail")
      assert.deepEqual([github().kind, gitlab().kind, forgejo().kind], ["github", "gitlab", "forgejo"])
      await assert.rejects(bluesky({ connection: "bluesky" }).send({ text: "Hello" }), error => {
        assert.equal(error.code, "BLUESKY_CONNECTIONS_LOAD_FAILED")
        assert.equal(error.cause?.code, "ERR_MODULE_NOT_FOUND")
        return true
      })
    `)
    await promisify(execFile)(process.execPath, [join(root, "check.mjs")])
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})
