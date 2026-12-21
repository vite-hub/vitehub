import { existsSync, readFileSync } from "node:fs"

import { invariant } from "@vite-hub/internal/invariant"
import { isRecord } from "@vite-hub/internal/object"

import agent from "../../../../templates/nuxt/agent/template.json" with { type: "json" }
import cms from "../../../../templates/nuxt/cms/template.json" with { type: "json" }
import dashboard from "../../../../templates/nuxt/dashboard/template.json" with { type: "json" }
import jobs from "../../../../templates/nuxt/jobs/template.json" with { type: "json" }
import starter from "../../../../templates/vite/starter/template.json" with { type: "json" }

import type { SetupPackageManager } from "./project.ts"

/** The templates in `templates/vite/` and `templates/nuxt/` of this repository. `init` downloads them from the release tag of this CLI. */
export const bundledTemplates = ["starter", "cms", "dashboard", "agent", "jobs"] as const
export type BundledTemplate = typeof bundledTemplates[number]

/** The templates that have their own repository, `vite-hub/<name>`. `init` downloads the default branch and keeps the ViteHub versions that the repository pins. */
export const repositoryTemplates = ["calories", "email-labeller", "my-pull-requests"] as const
export type RepositoryTemplate = typeof repositoryTemplates[number]

/** Every template that `vitehub init --template` starts from. The templates page of the docs lists the same set. */
export const initTemplates = [...bundledTemplates, ...repositoryTemplates] as const
export type InitTemplate = typeof initTemplates[number]
export type InitTemplateFramework = "vite" | "nuxt"

export function isRepositoryTemplate(template: InitTemplate): template is RepositoryTemplate {
  return repositoryTemplates.some(name => name === template)
}

/** The title, description, and framework of each template. A bundled template gives them in its `template.json`, and a test keeps both in sync. */
export const initTemplateInfo: Readonly<Record<InitTemplate, { adminPath?: string, description: string, framework: InitTemplateFramework, title: string }>> = {
  agent: { description: agent.description, framework: "nuxt", title: agent.title },
  calories: { description: "A meal journal that logs meals from Telegram messages, photos, or voice notes.", framework: "nuxt", title: "Calories" },
  cms: { adminPath: cms.adminPath, description: cms.description, framework: "nuxt", title: cms.title },
  dashboard: { description: dashboard.description, framework: "nuxt", title: dashboard.title },
  "email-labeller": { description: "A Gmail labeller that applies your rules first and asks an Agent for the rest.", framework: "vite", title: "Email labeller" },
  jobs: { description: jobs.description, framework: "nuxt", title: jobs.title },
  "my-pull-requests": { description: "A page of your public GitHub pull requests and issues, with a monthly recap by email.", framework: "nuxt", title: "My Pull Requests" },
  starter: { description: starter.description, framework: "vite", title: starter.title },
}

/** The pnpm build approvals of a bundled template. A repository template has its own `pnpm-workspace.yaml`. */
export const templatePnpmWorkspace: Readonly<Record<BundledTemplate, string>> = {
  agent: 'allowBuilds:\n  esbuild: false\n  "@mongodb-js/zstd": false\n  node-liblzma: false\n',
  cms: "allowBuilds:\n  esbuild: false\n",
  dashboard: "allowBuilds:\n  esbuild: false\n",
  jobs: 'allowBuilds:\n  esbuild: false\n  "@swc/core": false\n  cbor-extract: false\n',
  starter: "allowBuilds:\n  esbuild: false\n",
}

/** The pinned giget that downloads a template folder from GitHub. */
export const gigetPackage = "giget@3.3.1"

/** The files that every complete template has. A release that has only the skeleton of a template has no README.md. */
export const templateRequiredFiles = ["README.md", "package.json"] as const

/** The version of this CLI. A template comes from the release tag of the same version, so the app matches the CLI. */
export function templateVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(new URL(import.meta.resolve("@vite-hub/cli/package.json")), "utf8"))
  const version = manifest && typeof manifest === "object" ? Reflect.get(manifest, "version") : undefined
  invariant(typeof version === "string", "the installed @vite-hub/cli package manifest has a version")
  return version
}

/** The giget source of a template: its folder at the release tag of this CLI, or the default branch of its own repository. */
export function templateSource(template: InitTemplate, version: string): string {
  if (isRepositoryTemplate(template)) return `gh:vite-hub/${template}`
  return `gh:vite-hub/vitehub/templates/${initTemplateInfo[template].framework}/${template}#v${version}`
}

/** Whether a downloaded template folder is complete. */
export function isCompleteTemplate(dir: string): boolean {
  return templateRequiredFiles.every(file => existsSync(`${dir}/${file}`))
}

/** The `package.json` of the new app: named after the folder, and with the ViteHub packages at `version` when one is given. */
export function templateManifest(source: string, name: string, version?: string): string {
  const manifest: unknown = JSON.parse(source)
  if (!isRecord(manifest)) return source
  manifest.name = name
  if (version === undefined) return `${JSON.stringify(manifest, null, 2)}\n`
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const dependencies = manifest[field]
    if (!isRecord(dependencies)) continue
    for (const id of Object.keys(dependencies)) {
      if (id === "vite-hub" || id.startsWith("@vite-hub/")) dependencies[id] = version
    }
  }
  return `${JSON.stringify(manifest, null, 2)}\n`
}

export interface SetupInitTemplatePlan {
  /** `planned` for a dry run or a plan that waits for `--yes`, `applied` when done. */
  status: "planned" | "applied"
  root: string
  mode: "create"
  framework: InitTemplateFramework
  template: InitTemplate
  /** The giget source: a folder at the release tag of this CLI, or the repository of the template. */
  source: string
  packageManager: SetupPackageManager
  /** The command that downloads the template by hand. */
  download: { command: string }
  install: { command: string }
  nextSteps: readonly string[]
}
