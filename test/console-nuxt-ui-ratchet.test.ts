import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"

import { expect, it } from "vitest"
import { camelize, capitalize } from "vue"
import { parse } from "vue/compiler-sfc"

const repoRoot = resolve(import.meta.dirname, "..")
const consoleSources = [join(repoRoot, "packages/vite-hub/src/console/runtime")]
// Every place that builds or runs the Console. None of them may name Nuxt UI as a module, so the Console builds without it.
const consoleRoots = [
  "packages/vite-hub/src/console",
  "packages/vite-hub/console.account.vite.config.ts",
  "playground/console",
]
const consoleManifests = ["packages/vite-hub/package.json", "playground/console/package.json"]
const baselineFile = join(import.meta.dirname, "fixtures/console-nuxt-ui-ratchet.json")

function countNuxtUITags(sfc: string, filename: string): number {
  const { descriptor, errors } = parse(sfc, { filename })
  if (errors.length) throw new Error(`Cannot parse ${filename}: ${errors.join("; ")}`)

  const nodes = [...(descriptor.template?.ast?.children ?? [])]
  let count = 0
  for (const node of nodes) {
    if (!("tag" in node)) continue
    if (/^U[A-Z]/.test(capitalize(camelize(node.tag)))) count++
    nodes.push(...node.children)
  }
  return count
}

function countConsoleFiles(): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const dir of consoleSources) {
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".vue")) continue
      const file = join(entry.parentPath, entry.name)
      const count = countNuxtUITags(readFileSync(file, "utf8"), file)
      if (count) counts[relative(repoRoot, file)] = count
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)))
}

const current = countConsoleFiles()
const baseline: Record<string, number> = JSON.parse(readFileSync(baselineFile, "utf8"))

it("counts Vue component elements in the template only", () => {
  expect(countNuxtUITags([
    `<script setup lang="ts">const columns = ref<UTableColumn[]>([])</script>`,
    `<template>`,
    `<UButton /><div><UTooltip text="x"><u-button label="y" /></UTooltip></div><Uploader />`,
    `<div title="<UButton>" />`,
    `<!-- <u-button /> <UButton /> -->`,
    `</template>`,
    `<style>.a { --x: "<UButton>" }</style>`,
  ].join("\n"), "example.vue")).toBe(3)
})

it("keeps the Console free of Nuxt UI tags", () => {
  expect(baseline, "test/fixtures/console-nuxt-ui-ratchet.json must stay empty: the Console has no Nuxt UI tags.").toEqual({})
  expect(current, [
    "These Console files have Nuxt UI tags (<U*>).",
    "The Console moved off Nuxt UI (vite-hub/vitehub#5258).",
    "Build Console UI with ui-sdk components (@ui-sdk/vue) and @vite-hub/kit parts instead of <U*> components.",
  ].join(" ")).toEqual({})
})

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : sourceFiles(path)
    return entry.isFile() && /\.(?:[cm]?[jt]s|vue|css|html)$/.test(entry.name) ? [path] : []
  })
}

function nuxtUIImports(): string[] {
  const found: string[] = []
  const files = consoleRoots.flatMap((root) => {
    const path = join(repoRoot, root)
    if (/\.\w+$/.test(root)) return [path]
    return sourceFiles(path)
  })
  for (const file of files) {
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
      if (line.includes("@nuxt/ui")) found.push(`${relative(repoRoot, file)}:${index + 1}`)
    })
  }
  return found
}

it("keeps Nuxt UI out of the Console build", () => {
  expect(nuxtUIImports(), "The Console builds without Nuxt UI. Use @ui-sdk/vue and @vite-hub/kit (vite-hub/vitehub#5258).").toEqual([])
  for (const manifest of consoleManifests) {
    const { dependencies = {}, devDependencies = {}, peerDependencies = {} } = JSON.parse(readFileSync(join(repoRoot, manifest), "utf8")) as Record<string, Record<string, string> | undefined>
    expect(Object.keys({ ...dependencies, ...devDependencies, ...peerDependencies }), manifest).not.toContain("@nuxt/ui")
  }
})
