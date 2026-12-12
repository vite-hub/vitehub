import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import { afterEach, expect, it } from "vitest"

import { compileEmailVueTemplates } from "../src/vue-compile.ts"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

it("watches project imports from folders whose names start with ..", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vitehub-email-vue-compile-"))
  tempDirs.push(dir)
  const project = join(dir, "project")
  await mkdir(join(project, "node_modules", "@vitejs"), { recursive: true })
  for (const name of ["vue", "@vitejs/plugin-vue"]) await symlink(resolve("node_modules", name), join(project, "node_modules", name), "dir")
  const labels = { inside: join(project, "notes", "label.ts"), dotted: join(project, "..notes", "label.ts"), outside: join(dir, "other", "label.ts") }
  for (const file of Object.values(labels)) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, `export default ${JSON.stringify(file)}\n`)
  }
  const template = join(project, "..notes", "message.vue")
  await writeFile(template, [
    "<script setup lang=\"ts\">",
    "import inside from \"../notes/label.ts\"",
    "import dotted from \"./label.ts\"",
    "import outside from \"../../other/label.ts\"",
    "</script>",
    "<template><p>{{ inside }} {{ dotted }} {{ outside }}</p></template>",
    "",
  ].join("\n"))

  const watched = await compileEmailVueTemplates([{ file: template, name: "..notes/message" }], join(project, "out"), project)

  expect(watched).toEqual(expect.arrayContaining([template, labels.inside, labels.dotted]))
  expect(watched).not.toContain(labels.outside)
})
