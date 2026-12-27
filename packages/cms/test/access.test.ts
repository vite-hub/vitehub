import { describe, expect, it } from "vitest"
import { z } from "zod"

import { defineContent } from "@vite-hub/content"
import { documents } from "@vite-hub/content/collections"

import { cmsAccess, cmsCan, cmsCommentsAuthorize, cmsConsoleAuthorize, cmsContentAuthorize, cmsRoles, cmsTenantAuthorize } from "../src/access.ts"
import { runCmsRoles } from "../src/cli.ts"

import type { CmsRoleName } from "../src/access.ts"

const contentActions = ["read", "read-draft", "write", "publish"] as const
const commentActions = ["read", "write", "resolve"] as const

const allowed: Record<CmsRoleName, { content: readonly string[], comments: readonly string[] }> = {
  user: { content: [], comments: [] },
  viewer: { content: ["read", "read-draft"], comments: [] },
  commenter: { content: ["read", "read-draft"], comments: ["read", "write", "resolve"] },
  editor: { content: ["read", "read-draft", "write"], comments: ["read", "write", "resolve"] },
  publisher: { content: ["read", "read-draft", "write", "publish"], comments: ["read", "write", "resolve"] },
  admin: { content: ["read", "read-draft", "write", "publish"], comments: ["read", "write", "resolve"] },
}

const contentCases = Object.entries(allowed).flatMap(([role, { content }]) =>
  contentActions.map(action => ({ role, action, expected: content.includes(action) })))
const commentCases = Object.entries(allowed).flatMap(([role, { comments }]) =>
  commentActions.map(action => ({ role, action, expected: comments.includes(action) })))

describe("CMS roles", () => {
  it.each(contentCases)("$role may $action content: $expected", ({ role, action, expected }) => {
    const user = { id: "u1", role }
    expect(cmsContentAuthorize(action === "read" ? { user, action, tenant: null } : { user, collection: "posts", action, tenant: null })).toBe(expected)
    expect(cmsCan({ role }, { content: [action] })).toBe(expected)
  })

  it.each(commentCases)("$role may $action comments: $expected", ({ role, action, expected }) => {
    expect(cmsCommentsAuthorize({ user: { id: "u1", role }, action })).toBe(expected)
  })

  it("maps the actions of Operations Comments", () => {
    expect(cmsCommentsAuthorize({ user: { id: "u1", role: "commenter" }, action: "write" })).toBe(true)
    expect(cmsCommentsAuthorize({ user: { id: "u1", role: "commenter" }, action: "delete" })).toBe(false)
    expect(cmsCommentsAuthorize({ user: { id: "u1", role: "publisher" }, action: "delete" })).toBe(true)
    expect(cmsCommentsAuthorize({ user: { id: "u1", role: "viewer" }, action: "write" })).toBe(false)
  })

  it("denies a missing user, a user without a role, and unknown roles", () => {
    expect(cmsCan(null, { content: ["read"] })).toBe(false)
    expect(cmsCan(undefined, { content: ["read"] })).toBe(false)
    expect(cmsCan({ email: "a@vitehub.dev" }, { content: ["read"] })).toBe(false)
    expect(cmsCan({ role: null }, { content: ["read"] })).toBe(false)
    expect(cmsCan({ role: ["editor"] }, { content: ["read"] })).toBe(false)
    expect(cmsCan({ role: "owner" }, { content: ["read"] })).toBe(false)
    expect(cmsCan({ role: "constructor" }, { content: ["read"] })).toBe(false)
    expect(cmsCan({ role: "" }, { content: ["read"] })).toBe(false)
    expect(cmsCommentsAuthorize({ user: null, action: "read" })).toBe(false)
  })

  it("allows an action when any of several comma-separated roles has it", () => {
    expect(cmsCan({ role: "user,publisher" }, { content: ["publish"] })).toBe(true)
    expect(cmsCan({ role: "viewer, editor" }, { content: ["write"] })).toBe(true)
    expect(cmsCan({ role: "owner,viewer" }, { content: ["read"] })).toBe(true)
    expect(cmsCan({ role: "viewer,commenter" }, { content: ["write"] })).toBe(false)
  })

  it("needs every action of one request from one role", () => {
    expect(cmsCan({ role: "editor" }, { content: ["read", "write"] })).toBe(true)
    expect(cmsCan({ role: "editor" }, { content: ["write", "publish"] })).toBe(false)
    expect(cmsCan({ role: "editor" }, {})).toBe(false)
  })

  it("keeps the Better Auth admin permissions on admin and none on user", () => {
    expect(cmsCan({ role: "admin" }, { user: ["set-role", "ban"], session: ["revoke"] })).toBe(true)
    expect(cmsCan({ role: "publisher" }, { user: ["set-role"] })).toBe(false)
    expect(cmsCan({ role: "user" }, { user: ["list"] })).toBe(false)
    expect(cmsAccess).toMatchObject({ ac: { statements: { content: ["read", "read-draft", "write", "publish"], comment: ["read", "create", "resolve", "delete"] } }, defaultRole: "user", adminRoles: ["admin"] })
    expect(cmsAccess.roles).toBe(cmsRoles)
  })

  it("gives the Console sections of each role", () => {
    expect(cmsConsoleAuthorize({ user: { role: "admin" } })).toBe(true)
    expect(cmsConsoleAuthorize({ user: { role: "publisher" } })).toEqual({ sections: ["content", "comments"] })
    expect(cmsConsoleAuthorize({ user: { role: "commenter" } })).toEqual({ sections: ["content", "comments"] })
    expect(cmsConsoleAuthorize({ user: { role: "viewer" } })).toEqual({ sections: ["content"] })
    expect(cmsConsoleAuthorize({ user: { role: "user" } })).toEqual({ sections: [] })
    expect(cmsConsoleAuthorize({})).toEqual({ sections: [] })
  })
})

describe("the CMS role policy of defineContent({ authorize })", () => {
  const collections = { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }

  it("does not grant access from an unrelated application role without an authorize", async () => {
    const content = defineContent({ collections, logger: false })
    try {
      expect(content.hasPolicy).toBe(false)
      for (const role of ["editor", "publisher", "admin"]) {
        expect(await content.can({ user: { id: "u1", role }, collection: "posts", action: "read-draft" })).toBe(false)
      }
    }
    finally {
      content.dispose()
    }
  })

  it("applies the CMS roles when the app passes cmsContentAuthorize", async () => {
    const content = defineContent({ authorize: cmsContentAuthorize, collections, logger: false })
    try {
      expect(content.hasPolicy).toBe(true)
      expect(await content.can({ user: { id: "u1", role: "editor" }, collection: "posts", action: "write" })).toBe(true)
      expect(await content.can({ user: { id: "u1", role: "editor" }, collection: "posts", action: "publish" })).toBe(false)
      expect(await content.can({ user: { id: "u1", role: "publisher,viewer" }, collection: "posts", action: "publish" })).toBe(true)
      expect(await content.can({ user: { id: "u1" }, collection: "posts", action: "read-draft" })).toBe(false)
      expect(await content.can({ user: { id: "u1", role: "user" }, collection: "posts", action: "read-draft" })).toBe(false)
      expect(await content.can({ collection: "posts", action: "read-draft" })).toBe(false)
    }
    finally {
      content.dispose()
    }
  })

  it("keeps the roles for writes when visitors read publicly", async () => {
    const content = defineContent({ authorize: cmsContentAuthorize, access: "public", collections, logger: false })
    try {
      expect(content.access).toBe("public")
      expect(await content.can({ collection: "posts", action: "write" })).toBe(false)
      expect(await content.can({ user: { id: "u1", role: "viewer" }, collection: "posts", action: "publish" })).toBe(false)
      expect(await content.can({ user: { id: "u1", role: "editor" }, collection: "posts", action: "write" })).toBe(true)
    }
    finally {
      content.dispose()
    }
  })

  it("uses the app's own authorize instead", async () => {
    const content = defineContent({ store: { workspace: "site" }, collections, logger: false, authorize: ({ user }) => user?.id === "owner" })
    try {
      expect(await content.can({ user: { id: "owner" }, collection: "posts", action: "publish" })).toBe(true)
      expect(await content.can({ user: { id: "u1", role: "admin" }, collection: "posts", action: "read-draft" })).toBe(false)
    }
    finally {
      content.dispose()
    }
  })
})

describe("cmsTenantAuthorize", () => {
  const members: Record<string, Record<string, CmsRoleName>> = { ana: { a: "editor" }, ben: { a: "viewer", b: "publisher" } }
  const authorize = cmsTenantAuthorize({ role: async ({ user, tenant }) => members[String(user.id)]?.[tenant] ?? null })

  it("gives a user the role of each tenant in that tenant only", async () => {
    const ana = { id: "ana" }
    expect(await authorize({ user: ana, collection: "posts", action: "write", tenant: "a" })).toBe(true)
    expect(await authorize({ user: ana, collection: "posts", action: "publish", tenant: "a" })).toBe(false)
    expect(await authorize({ user: ana, collection: "posts", action: "read-draft", tenant: "b" })).toBe(false)
    expect(await authorize({ user: ana, collection: "posts", action: "write", tenant: "b" })).toBe(false)
    expect(await authorize({ user: { id: "ben" }, collection: "posts", action: "write", tenant: "a" })).toBe(false)
    expect(await authorize({ user: { id: "ben" }, collection: "posts", action: "publish", tenant: "b" })).toBe(true)
  })

  it("keeps a role on the base for the base, and denies a missing user", async () => {
    const admin = { id: "root", role: "admin" }
    expect(await authorize({ user: admin, collection: "posts", action: "publish", tenant: null })).toBe(true)
    expect(await authorize({ user: admin, collection: "posts", action: "read-draft", tenant: "a" })).toBe(false)
    expect(await authorize({ user: { id: "ana" }, collection: "posts", action: "read-draft", tenant: null })).toBe(false)
    expect(await authorize({ user: null, action: "read", tenant: "a" })).toBe(false)
  })

  it("decides content.tenant(id).can() with the role in that tenant", async () => {
    const content = defineContent({ store: { workspace: "site" }, tenants: true, authorize, collections: { posts: documents({ path: "posts/*.md", fields: { title: z.string() } }) }, logger: false })
    try {
      expect(await content.tenant("a").can({ user: { id: "ana" }, collection: "posts", action: "write" })).toBe(true)
      expect(await content.tenant("b").can({ user: { id: "ana" }, collection: "posts", action: "write" })).toBe(false)
    }
    finally {
      content.dispose()
    }
  })
})

describe("vitehub cms roles", () => {
  function streams() {
    const output = { stdout: "", stderr: "" }
    return {
      output,
      streams: {
        stdout: { write: (chunk: string | Uint8Array) => { output.stdout += String(chunk) } },
        stderr: { write: (chunk: string | Uint8Array) => { output.stderr += String(chunk) } },
      },
    }
  }

  it("prints each role with its permissions", async () => {
    const { output, streams: io } = streams()
    expect(await runCmsRoles([], io)).toBe(0)
    expect(output.stdout.split("\n").slice(0, 7)).toEqual([
      "Role       Content                           Comments",
      "user       -                                 -",
      "viewer     read, read-draft                  -",
      "commenter  read, read-draft                  read, create, resolve",
      "editor     read, read-draft, write           read, create, resolve",
      "publisher  read, read-draft, write, publish  read, create, resolve, delete",
      "admin      read, read-draft, write, publish  read, create, resolve, delete",
    ])
    expect(output.stdout).toContain("admin(cmsAccess)")
  })

  it("prints JSON and rejects unknown arguments", async () => {
    const json = streams()
    expect(await runCmsRoles(["--json"], json.streams)).toBe(0)
    expect(JSON.parse(json.output.stdout).roles[2]).toEqual({ name: "commenter", content: ["read", "read-draft"], comment: ["read", "create", "resolve"] })
    const unknown = streams()
    expect(await runCmsRoles(["--all"], unknown.streams)).toBe(1)
    expect(unknown.output.stderr).toContain("Usage: vitehub cms roles [--json]")
  })
})
