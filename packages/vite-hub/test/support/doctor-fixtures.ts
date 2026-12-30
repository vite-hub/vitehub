import { relative } from "node:path"

import { runProjectFixture, runRuleFixture } from "vite-doctor/testkit"
import type { DoctorRule } from "vite-doctor/extension"

import vitehubDoctorExtension from "../../src/doctor.ts"

export { codes, doctorTestTimeout, lines, nuxtAutoImportCodes, nuxtServerAutoImportsConfig, projectCodes } from "../doctor-helpers.ts"

type Framework = "nuxt" | "vite"

export function packageManifest(fields: Record<string, unknown> = {}) {
  return JSON.stringify({ type: "module", ...fields })
}

export function viteManifest(dependencies: Record<string, string> = {}) {
  return packageManifest({ dependencies: { vite: "^8.0.0", ...dependencies } })
}

export function viteHubManifest(fields: { dependencies?: Record<string, string>, scripts?: Record<string, string> } = {}) {
  return JSON.stringify({
    type: "module",
    ...fields,
    dependencies: { "vite": "^8.0.0", "vite-hub": "*", ...fields.dependencies },
  }, null, 2)
}

export async function reportRule(rule: DoctorRule, files: Record<string, string>, framework: Framework = "vite") {
  const result = await runRuleFixture({ rule, framework, files })
  return result.diagnostics.map(diagnostic => ({
    code: diagnostic.code,
    file: relative(result.root, diagnostic.file),
    fix: diagnostic.suggestion,
    line: diagnostic.range?.line,
    message: diagnostic.message,
    ruleId: diagnostic.ruleId,
  }))
}

export async function reportProject(rule: DoctorRule, files: Record<string, string>, framework: Framework = "vite") {
  const result = await runProjectFixture({
    dependencies: { "vite-hub": "*" },
    extensions: [vitehubDoctorExtension],
    files,
    framework,
    run: { rules: rule.meta.id },
  })
  return result.diagnostics.filter(diagnostic => diagnostic.code.startsWith("VHUB"))
}
