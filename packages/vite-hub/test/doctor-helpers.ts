import { runProjectFixture, runRuleFixture } from "vite-doctor/testkit"
import type { DoctorRule } from "vite-doctor/extension"

import vitehubDoctorExtension from "../src/doctor.ts"

type Framework = "nuxt" | "vite"

export const doctorTestTimeout = 60_000

export async function codes(rule: DoctorRule, files: Record<string, string>, framework: Framework = "vite") {
  const result = await runRuleFixture({ rule, framework, files })
  return result.diagnostics.map(diagnostic => diagnostic.code)
}

export async function projectCodes(rule: DoctorRule, files: Record<string, string>, framework: Framework = "vite") {
  const result = await runProjectFixture({
    framework,
    files,
    dependencies: { "vite-hub": "*" },
    extensions: [vitehubDoctorExtension],
    run: { rules: rule.meta.id },
  })
  return result.diagnostics.filter(diagnostic => diagnostic.code.startsWith("VHUB")).map(diagnostic => diagnostic.code)
}

export const nuxtServerAutoImportsConfig = "export default defineNuxtConfig({ experimental: { nitroAutoImports: true } })\n"

export async function nuxtAutoImportCodes(rule: DoctorRule, files: Record<string, string>) {
  return projectCodes(rule, { "nuxt.config.ts": nuxtServerAutoImportsConfig, ...files }, "nuxt")
}

export const lines = (...source: string[]) => `${source.join("\n")}\n`
