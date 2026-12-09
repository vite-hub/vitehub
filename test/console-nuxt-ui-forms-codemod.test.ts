import { spawn } from "node:child_process"
import { once } from "node:events"
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "vitest"

it("maps the Nuxt UI form props to the Console form components and skips what it cannot map", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "console-forms-codemod-"))
  try {
    const components = join(root, "packages/vite-hub/src/console/runtime/components")
    const script = join(root, "scripts/console-nuxt-ui-forms-codemod.mjs")
    const file = join(components, "fixture.vue")
    mkdirSync(components, { recursive: true })
    mkdirSync(join(root, "scripts"))
    copyFileSync(join(import.meta.dirname, "../scripts/console-nuxt-ui-forms-codemod.mjs"), script)
    symlinkSync(join(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "junction")
    writeFileSync(file, `<script setup lang="ts">
import Icon from "./console-icon.vue";

const error = "";
const name = "";
const items = ["a", "b"];
</script>

<template>
  <UFormField label="Name" name="name" :error="error" :ui="{ error: error ? undefined : 'mt-0' }">
    <UInput v-model="name" :highlight="Boolean(error)" :color="error ? 'error' : undefined" :ui="{ base: 'font-mono' }" autofocus />
  </UFormField>
  <UFormField label="Outer"><UFormField label="Inner"><UInput /></UFormField></UFormField>
  <UInput v-model="name" leading-icon="i-lucide-search" />
  <USelectMenu v-model="name" :items="items" value-key="value" :search-input="{ placeholder: 'Find a team' }" create-item />
  <USelect v-model="name" :items="items" :content="{ align: 'end' }" />
  <UPopover :content="{ align: 'start', sideOffset: 4 }">
    <button>Open</button>
    <template #content><UInput v-model="name" /></template>
  </UPopover>
  <UPopover>
    <button>Menu</button>
    <template #content><p>Hello</p></template>
  </UPopover>
  <URadioGroup v-model="name" :items="items" :ui="{ fieldset: 'gap-2', item: 'p-2' }" />
  <Icon name="i-lucide-x" />
</template>
`)

    const log = join(root, "report.txt")
    const stdoutFd = openSync(log, "w")
    try {
      const child = spawn(process.execPath, [script, "UFormField", "UInput", "USelect", "USelectMenu", "URadioGroup", "UPopover"], {
        stdio: ["ignore", stdoutFd, "inherit"],
        timeout: 20_000,
      })
      const result = await once(child, "close")
      expect(result).toEqual([0, null])
    }
    finally {
      closeSync(stdoutFd)
    }
    const stdout = readFileSync(log, "utf8")
    const output = readFileSync(file, "utf8")
    expect(output).toContain(`<ConsoleField label="Name" :error="error">`)
    expect(output).toContain(`</ConsoleField>`)
    expect(output).toContain(`<ConsoleField label="Outer"><ConsoleField label="Inner"><ConsoleInput /></ConsoleField></ConsoleField>`)
    expect(output).toContain(`<ConsoleInput v-model="name" :invalid="Boolean(error)" input-class="font-mono" autofocus />`)
    expect(output).toContain(`<UInput v-model="name" leading-icon="i-lucide-search" />`)
    expect(output).toContain(`<ConsoleSelect v-model="name" :items="items" search="Find a team" create />`)
    expect(output).toContain(`<ConsoleSelect v-model="name" :items="items" content-align="end" />`)
    expect(output).toContain(`<ConsolePopover align="start" :side-offset="4">`)
    expect(output).toContain(`<template #content><ConsoleInput v-model="name" /></template>\n  </ConsolePopover>`)
    expect(output).toContain(`<UPopover>\n    <button>Menu</button>`)
    expect(output).toContain(`<ConsoleRadioGroup v-model="name" :items="items" fieldset-class="gap-2" item-class="p-2" />`)
    expect(output).toContain(`import ConsoleField from "./console-field.vue";
import Icon from "./console-icon.vue";
import ConsoleInput from "./console-input.vue";
import ConsolePopover from "./console-popover.vue";
import ConsoleRadioGroup from "./console-radio-group.vue";
import ConsoleSelect from "./console-select.vue";`)
    expect(stdout).toMatch(/fixture\.vue:\d+ UInput: `leading-icon="i-lucide-search"` has no mapping/)
    expect(stdout).toMatch(/fixture\.vue:\d+ UPopover: hosts no form control/)
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})
