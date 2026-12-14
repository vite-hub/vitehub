import { afterEach, expect, it } from "vitest"

import { commentOnSiteUrl, commentsPageVisitUrl } from "../src/console/runtime/client/comment-on-site.ts"
import { consoleProject, setConsoleProject } from "../src/console/runtime/client/project.ts"
import { consoleCommentsSiteUrl, consoleSiteAccessUrl } from "../src/console/runtime/client/project-link.ts"

const pageProject = consoleProject()

afterEach(() => {
  setConsoleProject(pageProject)
})

it("opens the app's home page in comment mode on the Console's own origin", () => {
  expect(commentOnSiteUrl()).toBe("/?vitehub=comments")
  expect(commentOnSiteUrl("/pricing")).toBe("/pricing?vitehub=comments")
})

it("opens the app of an account Console, not the Console server that forwards its requests", () => {
  setConsoleProject({ origin: "", base: "/p/acme", app: { origin: "https://acme.example", base: "/portal" }, remote: true })
  expect(commentOnSiteUrl()).toBe("https://acme.example/portal/?vitehub=comments")
  expect(commentOnSiteUrl("/portal/pricing")).toBe("https://acme.example/portal/pricing?vitehub=comments")
})

it.each(["pricing", "//evil.example/x", "/\\evil.example", "/a b", "/pricing?plan=pro", "/pricing#faq"])("gives no link for %j, which is not an app path", (page) => {
  expect(commentOnSiteUrl(page)).toBeUndefined()
})

it("keeps the target page or thread below the app mount when signing in", () => {
  const origin = "https://acme.example"
  const project = { id: "project-a", url: `${origin}/portal` }
  setConsoleProject({ origin: "", base: "/p/acme", app: { origin, base: "/portal" }, remote: true })
  const visit = (path: string) => `${project.url}/_vitehub/site?${new URLSearchParams({ return: path, project: project.id })}`
  expect(consoleSiteAccessUrl(project)).toBe(visit("/"))
  expect(consoleCommentsSiteUrl(`${project.url}/`, project)).toBe(visit("/?vitehub=comments"))
  expect(commentOnSiteUrl(undefined, project)).toBe(visit("/?vitehub=comments"))
  expect(commentOnSiteUrl("/portal/pricing", project)).toBe(visit("/pricing?vitehub=comments"))
  expect(commentsPageVisitUrl(`${project.url}/pricing?comment=7`, project)).toBe(visit("/pricing?comment=7"))
  expect(commentsPageVisitUrl(`${origin}/portal-other/pricing?comment=7`, project)).toBe(`${origin}/portal-other/pricing?comment=7`)
})
