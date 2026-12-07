import { describe, expect, it } from "vitest"
import { z } from "zod"

import { documents } from "../src/collections.ts"
import { defineContent } from "../src/index.ts"
import { contentStoreDefaults, contentStoreOptionProblem, contentStoreOptionsProblem, contentStoreTypeOf } from "../src/store-options.ts"

const collections = { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }

describe("store options", () => {
  it("selects the GitHub store with repo, or with type", () => {
    expect(contentStoreTypeOf({})).toBe("blob-database")
    expect(contentStoreTypeOf({ repo: "acme/site" })).toBe("github")
    expect(contentStoreTypeOf({ type: "github" })).toBe("github")
    expect(contentStoreTypeOf({ type: "blob-database", repo: "acme/site" })).toBe("blob-database")
  })

  it("checks each value", () => {
    expect(contentStoreOptionProblem("workspace", "Bad name!")).toMatch(/must be a name/)
    expect(contentStoreOptionProblem("type", "git")).toBe(`must be "blob-database" or "github".`)
    expect(contentStoreOptionProblem("repo", "acme")).toMatch(/owner\/name/)
    expect(contentStoreOptionProblem("root", "../x")).toMatch(/folder inside/)
    expect(contentStoreOptionProblem("publish", "pr")).toBeUndefined()
    expect(contentStoreOptionProblem("roles", true)).toBe("is not a store option.")
  })

  it("checks the combination", () => {
    expect(contentStoreOptionsProblem({ branch: "main" })).toContain("only applies to the GitHub store")
    expect(contentStoreOptionsProblem({ repo: "acme/site", blob: "media" })).toContain("does not apply to the GitHub store")
    expect(contentStoreOptionsProblem({ repo: "acme/site", draftBranch: "main" })).toContain("must differ")
    expect(contentStoreOptionsProblem({ repo: "acme/site", draftBranch: "drafts" })).toBeUndefined()
  })

  it("derives the Workspace, publish mode, and private branches from the store", () => {
    expect(contentStoreDefaults(undefined)).toEqual({ workspace: "content", privateBranches: [] })
    expect(contentStoreDefaults({ database: "content", blob: "media", workspace: "site" })).toEqual({ workspace: "site", privateBranches: [] })
    expect(contentStoreDefaults({ repo: "acme/site" })).toEqual({ workspace: "content", privateBranches: ["vitehub/content"] })
    expect(contentStoreDefaults({ repo: "acme/site", publish: "pr", draftBranch: "drafts" })).toEqual({ workspace: "content", publish: "pr", privateBranches: ["drafts"] })
    expect(contentStoreDefaults({ type: "github", publish: "commit" })).not.toHaveProperty("publish")
  })

  it("throws CONTENT_STORE_OPTION_INVALID from defineContent()", () => {
    expect(() => defineContent({ collections, store: { workspace: "Bad name!" } })).toThrow(expect.objectContaining({ code: "CONTENT_STORE_OPTION_INVALID", message: expect.stringContaining("option \"workspace\" must be a name") }))
    expect(() => defineContent({ collections, store: { speed: "x" } as never })).toThrow(expect.objectContaining({ code: "CONTENT_STORE_OPTION_INVALID", message: expect.stringContaining("option \"speed\" is not a store option.") }))
    expect(() => defineContent({ collections, store: { branch: "main" } })).toThrow(expect.objectContaining({ code: "CONTENT_STORE_OPTION_INVALID" }))
    expect(() => defineContent({ collections, store: "github" as never })).toThrow(expect.objectContaining({ code: "CONTENT_STORE_OPTION_INVALID" }))
  })

  it("does not accept store with workspace", () => {
    expect(() => defineContent({ collections, store: { repo: "acme/site" }, workspace: "site" })).toThrow(expect.objectContaining({ code: "CONTENT_STORE_WORKSPACE_CONFLICT" }))
  })

  it("names the removed extends option", () => {
    const options: object = { collections, extends: {} }
    expect(() => defineContent(options)).toThrow(expect.objectContaining({ code: "CONTENT_EXTENDS_REMOVED", fix: expect.stringContaining("authorize: cmsContentAuthorize") }))
  })
})
