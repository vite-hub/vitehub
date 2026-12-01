import { execFile } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { expect, it } from "vitest"
import { parse } from "vue/compiler-sfc"

it("preserves routes, native links, classes, and both icons", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-codemod-"))
  try {
    const runtime = join(root, "packages/vite-hub/src/console/runtime")
    const script = join(root, "scripts/console-nuxt-ui-codemod.mjs")
    const file = join(runtime, "fixture.vue")
    mkdirSync(runtime, { recursive: true })
    mkdirSync(join(root, "scripts"))
    copyFileSync(join(import.meta.dirname, "../scripts/console-nuxt-ui-codemod.mjs"), script)
    symlinkSync(join(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "junction")
    writeFileSync(file, `<script setup>const destination = '/kv'; const busy = false</script>
<template>
  <UButton to="/kv" />
  <UButton :to="{ name: 'kv' }" target="_blank" />
  <UButton :to="'/kv'" />
  <UButton :to="'https://example.com'" />
  <UButton href="/outside" />
  <UButton :to="destination" external />
  <UButton :to="destination" target="_blank" />
  <UButton class="w-full" :class="busy ? 'active' : ''" icon="i-lucide-users" trailing-icon="i-lucide-chevron-down" :loading="busy" />
</template>`)

    await promisify(execFile)(process.execPath, [script, "UButton"])
    const output = readFileSync(file, "utf8")
    expect(output).toMatch(/<RouterLink\b[^>]* to="\/kv"/)
    expect(output).toMatch(/<RouterLink\b[^>]* :to="\{ name: 'kv' \}"[^>]* target="_blank"/)
    expect(output).toMatch(/<RouterLink\b[^>]* :to="'\/kv'"/)
    expect(output).toMatch(/<a\b[^>]* :href="'https:\/\/example\.com'"/)
    expect(output).toMatch(/<a\b[^>]* href="\/outside"/)
    expect(output).toMatch(/<a\b[^>]* :href="destination"/)
    expect(output).toContain('<UButton :to="destination" target="_blank" />')
    expect(output).toContain(`:class="busy ? 'active' : ''" class="w-full"`)
    expect(output).toContain('v-if="busy" name="i-lucide-loader-circle" data-slot="spinner"')
    expect(output).toContain('v-else name="i-lucide-users" data-slot="leadingIcon"')
    expect(output).toContain('name="i-lucide-chevron-down" data-slot="trailingIcon"')
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it("converts tooltips and empty states with adjacent closing tags", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-codemod-"))
  try {
    const runtime = join(root, "packages/vite-hub/src/console/runtime")
    const script = join(root, "scripts/console-nuxt-ui-codemod.mjs")
    const file = join(runtime, "fixture.vue")
    mkdirSync(runtime, { recursive: true })
    mkdirSync(join(root, "scripts"))
    copyFileSync(join(import.meta.dirname, "../scripts/console-nuxt-ui-codemod.mjs"), script)
    symlinkSync(join(import.meta.dirname, "../node_modules"), join(root, "node_modules"), "junction")
    writeFileSync(file, `<script setup>const label = 'Help'</script>
<template>
  <div><UTooltip :text="label"><button>?</button></UTooltip></div>
  <section><UEmpty><template #description>Try again</template></UEmpty></section>
</template>`)

    await promisify(execFile)(process.execPath, [script, "UTooltip", "UEmpty"])
    const output = readFileSync(file, "utf8")
    expect(parse(output).errors).toEqual([])
    expect(output).toContain('<div><ConsoleTooltip :text="label"><button>?</button></ConsoleTooltip></div>')
    expect(output).toContain('<section><ConsoleEmpty><template #description>Try again</template></ConsoleEmpty></section>')
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})
