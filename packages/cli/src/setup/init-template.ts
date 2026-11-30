import { existsSync, readFileSync } from "node:fs"

import type { SetupPackageManager } from "./project.ts"

/** The templates in `templates/nuxt/` that `vitehub init --template` starts from. */
export const initTemplates = ["dashboard", "agent", "jobs"] as const
export type InitTemplate = typeof initTemplates[number]

/** The title and description of each template, as its `template.json` gives them. A test keeps both in sync. */
export const initTemplateInfo: Readonly<Record<InitTemplate, { title: string, description: string }>> = {
  agent: { description: "A chat assistant with tools, memory, and channels.", title: "Agent" },
  dashboard: { description: "A SaaS app with a public landing page, a blog, and a signed-in dashboard.", title: "Dashboard" },
  jobs: { description: "A nightly repository reviewer that runs on a schedule.", title: "Jobs" },
}

/** The pinned giget that downloads a template folder from GitHub. */
export const gigetPackage = "giget@3.3.1"

/** The files that every complete template has. A release that has only the skeleton of a template has no README.md. */
export const templateRequiredFiles = ["README.md", "package.json"] as const

/** The version of this CLI. A template comes from the release tag of the same version, so the app matches the CLI. */
export function templateVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(new URL(import.meta.resolve("@vite-hub/cli/package.json")), "utf8"))
  const version = manifest && typeof manifest === "object" ? Reflect.get(manifest, "version") : undefined
  if (typeof version !== "string") throw new TypeError("[vitehub] The installed @vite-hub/cli package manifest has no version.")
  return version
}

/** The giget source of a template at a release tag. */
export function templateSource(template: InitTemplate, version: string): string {
  return `gh:vite-hub/vitehub/templates/nuxt/${template}#v${version}`
}

/** Whether a downloaded template folder is complete. */
export function isCompleteTemplate(dir: string): boolean {
  return templateRequiredFiles.every(file => existsSync(`${dir}/${file}`))
}

export interface SetupInitTemplatePlan {
  /** `planned` for a dry run or a plan that waits for `--yes`, `applied` when done. */
  status: "planned" | "applied"
  root: string
  mode: "create"
  framework: "nuxt"
  template: InitTemplate
  /** The giget source, pinned to the release tag of this CLI. */
  source: string
  packageManager: SetupPackageManager
  /** The command that downloads the template by hand. */
  download: { command: string }
  install: { command: string }
  nextSteps: readonly string[]
}
