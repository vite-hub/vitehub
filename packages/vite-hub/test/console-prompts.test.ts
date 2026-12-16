import { existsSync, readdirSync, readFileSync } from "node:fs"

import { describe, expect, it, vi } from "vitest"

import { agentPromptProblems } from "../../ui/src/agent-prompt.ts"
import { consoleEnvPullCommand, consoleEnvPullPrompt, consoleEnvPushPrompt } from "../src/console/runtime/client/prompts/empty.ts"
import { consoleLinkPrompt } from "../src/console/runtime/client/prompts/link.ts"
import { consoleGuide, consolePrimitives } from "../src/console/runtime/sections.ts"

vi.mock("@vite-hub/ui", () => import("../../ui/src/agent-prompt.ts"))

it("leaves registration to the Console team that opened the prompt", () => {
  const prompt = consoleLinkPrompt()
  expect(prompt).toContain("show me how to deploy through my host")
  expect(prompt).toContain("I can link the URL to this team myself")
  expect(prompt).toContain("do not deploy or link the app yourself")
  expect(prompt).toContain("without `vitehub deploy`")
  expect(prompt).toContain("#link-from-the-console")
})

it("pins Env pull to the selected project, stage and Console", () => {
  expect(consoleEnvPullCommand("project-one", "production", "https://console.vitehub.dev")).toBe("vitehub env pull --from console --project=project-one --stage=production --console=https://console.vitehub.dev")
  expect(consoleEnvPullCommand("project-two", "preview", "http://[::1]:3000")).toBe("vitehub env pull --from console --project=project-two --stage=preview --console='http://[::1]:3000'")
  expect(consoleEnvPullPrompt()).toContain("Ask me for the project ID, stage and Console URL")
})

it("asks for the deployment stage without prescribing a redeploy", () => {
  const prompt = consoleEnvPushPrompt("vitehub env push --host vercel --stage <stage> --only APP_KEY")
  expect(prompt).toContain("Confirm the deployment stage")
  expect(prompt).toContain("--only APP_KEY")
  expect(prompt).not.toContain("vitehub deploy")
})

const promptsDir = new URL("../src/console/runtime/client/prompts/", import.meta.url)
const docsRoot = new URL("../../../docs/content/docs/", import.meta.url)
const redirects = readFileSync(new URL("../../../docs/modules/vitehub-docs/redirects.ts", import.meta.url), "utf8").split("export const docsLegacyFragmentRedirects")[0]!

function docsFile(pathname: string): URL | undefined {
  const page = pathname.replace(/^\/docs\/?/, "").replace(/\/$/, "")
  return [`${page}.md`, `${page ? `${page}/` : ""}index.md`].map(file => new URL(file, docsRoot)).find(file => existsSync(file))
}

function headingSlugs(file: URL): Set<string> {
  const slugs = new Set<string>()
  let fenced = false
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (/^\s*(?:```|~~~)/.test(line)) fenced = !fenced
    const heading = fenced ? undefined : /^#{2,4}\s+(.+)$/.exec(line)?.[1]
    if (!heading) continue
    const id = /\{#([\w-]+)\}\s*$/.exec(heading)?.[1]
    slugs.add(id ?? heading.toLowerCase().replace(/[`'"]/g, "").replace(/[^a-z0-9_]+/g, "-").replace(/^-|-$/g, ""))
  }
  return slugs
}

interface PromptModule {
  promptSamples: Record<string, readonly (readonly unknown[])[]>
  [name: string]: unknown
}

const files = readdirSync(promptsDir).filter(file => file.endsWith(".ts")).sort()
const prompts = await Promise.all(files.map(async (file) => {
  const module = await import(new URL(file, promptsDir).href) as PromptModule
  return Object.entries(module.promptSamples).flatMap(([name, samples]) => {
    const build = module[name]
    if (typeof build !== "function") throw new TypeError(`${file} has samples for ${name}, which it does not export as a function.`)
    return samples.map((input, index) => ({ label: `${file} ${name} #${index + 1}`, prompt: String(build(...input)) }))
  })
})).then(groups => groups.flat())

describe("Console prompts", () => {
  it("preserves Console options when linking an app and asks for the Node origin", () => {
    const linkPrompts = prompts.filter(({ label }) => label.startsWith("connect.ts consoleKeyPrompt"))
    expect(linkPrompts).toHaveLength(2)
    for (const { prompt } of linkPrompts) {
      expect(prompt).toContain("only if off")
      expect(prompt).toContain("keep existing options")
      expect(prompt).toContain("linked origin on Node")
    }
  })

  it("leaves setup examples in the linked guide", () => {
    for (const { prompt } of prompts.filter(({ label }) => label.startsWith("empty.ts consoleDefinitionsPrompt") || label.startsWith("empty.ts consoleEmptyPrompt"))) {
      expect(prompt.split(". Follow ")[0]!.length).toBeLessThan(80)
      expect(prompt).not.toContain("<name>")
    }
  })

  it("has a prompt file for each group, and each file has samples", () => {
    expect(files).toContain("add.ts")
    expect(prompts.length).toBeGreaterThanOrEqual(files.length)
  })

  it.each(prompts)("$label follows the prompt rule", ({ prompt }) => {
    expect(agentPromptProblems(prompt), prompt).toEqual([])
  })

  it.each(prompts)("$label links a docs page and heading that exist", ({ prompt }) => {
    const url = new URL(prompt.split(" ").at(-1)!)
    expect(redirects, `${url.pathname} redirects`).not.toContain(`"${url.pathname.replace(/\/$/, "")}":`)
    const file = docsFile(url.pathname)
    expect(file, `${url.pathname} is not a file in docs/content/docs`).toBeDefined()
    if (url.hash) expect(headingSlugs(file!), prompt).toContain(url.hash.slice(1))
  })
})

describe("docs paths", () => {
  it("resolves a page and an index page, and rejects a missing page", () => {
    expect(docsFile("/docs/kv/get-started")?.pathname).toMatch(/docs\/content\/docs\/kv\/get-started\.md$/)
    expect(docsFile("/docs/kv")?.pathname).toMatch(/docs\/content\/docs\/kv\/index\.md$/)
    expect(docsFile("/docs/development/console")).toBeUndefined()
    expect(redirects).toContain(`"/docs/development/console":`)
  })
})

describe("Console docs links", () => {
  const links = [consoleGuide.href, ...consolePrimitives.flatMap(primitive => [primitive.docs, primitive.setup])]

  it.each(links)("%s is a docs page, not a redirect", (link) => {
    const url = new URL(link)
    expect(redirects, `${url.pathname} redirects`).not.toContain(`"${url.pathname.replace(/\/$/, "")}":`)
    expect(docsFile(url.pathname), `${url.pathname} is not a file in docs/content/docs`).toBeDefined()
  })
})
