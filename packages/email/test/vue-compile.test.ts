import { mkdir, symlink } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, it } from "vitest"

import { compileEmailVueTemplates } from "../src/vue-compile.ts"
import { tempDir, writeFiles } from "./support/env.ts"

it("watches project imports from folders whose names start with ..", async () => {
  const dir = await tempDir("vitehub-email-vue-compile-")
  const project = join(dir, "project")
  await mkdir(join(project, "node_modules", "@vitejs"), { recursive: true })
  for (const name of ["vue", "@vitejs/plugin-vue"]) await symlink(resolve("node_modules", name), join(project, "node_modules", name), "dir")
  const labels = { inside: join(project, "notes", "label.ts"), dotted: join(project, "..notes", "label.ts"), outside: join(dir, "other", "label.ts") }
  const template = join(project, "..notes", "message.vue")
  await writeFiles(dir, {
    "other/label.ts": `export default ${JSON.stringify(labels.outside)}\n`,
    "project/..notes/label.ts": `export default ${JSON.stringify(labels.dotted)}\n`,
    "project/..notes/message.vue": [
      "<script setup lang=\"ts\">",
      "import inside from \"../notes/label.ts\"",
      "import dotted from \"./label.ts\"",
      "import outside from \"../../other/label.ts\"",
      "</script>",
      "<template><p>{{ inside }} {{ dotted }} {{ outside }}</p></template>",
      "",
    ].join("\n"),
    "project/notes/label.ts": `export default ${JSON.stringify(labels.inside)}\n`,
  })

  const watched = await compileEmailVueTemplates([{ file: template, name: "..notes/message" }], join(project, "out"), project)

  expect(watched).toEqual(expect.arrayContaining([template, labels.inside, labels.dotted]))
  expect(watched).not.toContain(labels.outside)
})
