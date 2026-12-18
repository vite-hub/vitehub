import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { describe, expect, it } from "vitest"

import { consoleEditorEmbedFrameAncestor } from "../src/editor-embed.ts"
import { consolePageHeaders } from "../src/page.ts"

const table = "CREATE TABLE `console_projects` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `url` text NOT NULL, `label` text, `key_sealed` text NOT NULL, `public_key` text NOT NULL, `created_by` text NOT NULL, `created_at` integer NOT NULL, `archived_at` integer, `archived_by` text, UNIQUE (`team_id`, `url`))"

async function database() {
  const client = createClient({ url: ":memory:" })
  await client.execute(table)
  await client.execute({ sql: "INSERT INTO console_projects VALUES ('p-1', 'team', 'https://app.example.com/portal', NULL, 'sealed', 'key', 'user', 0, NULL, NULL)", args: [] })
  await client.execute({ sql: "INSERT INTO console_projects VALUES ('p-2', 'team', 'https://old.example.com/portal', NULL, 'sealed', 'key', 'user', 0, 1, 'user')", args: [] })
  return drizzle({ client })
}

const open = (search: string, path = "/open") => new Request(`https://console.example.com${path}?${search}`)
const embed = "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fcontent%2Fposts%2Fhello&embed=editor"

describe("the editor embed framing rule", () => {
  it("names the origin of the registered project URL as the only frame ancestor", async () => {
    const ancestor = await consoleEditorEmbedFrameAncestor(open(embed), await database())
    expect(ancestor).toBe("https://app.example.com")
    const headers = consolePageHeaders(ancestor)
    expect(headers["content-security-policy"]).toContain("frame-ancestors https://app.example.com")
    expect(headers["content-security-policy"]).not.toContain("frame-ancestors 'none'")
    expect(headers["x-frame-options"]).toBeUndefined()
  })

  it.each([
    ["a project in Trash", "project=https%3A%2F%2Fold.example.com%2Fportal&path=%2Fcontent%2Fposts%2Fhello&embed=editor", "/open"],
    ["a project that no team linked", "project=https%3A%2F%2Fother.example.com&path=%2Fcontent%2Fa&embed=editor", "/open"],
    ["another mount of the same origin", "project=https%3A%2F%2Fapp.example.com&path=%2Fcontent%2Fa&embed=editor", "/open"],
    ["a project URL that is not valid", "project=javascript%3Aalert(1)&embed=editor", "/open"],
    ["no project", "embed=editor", "/open"],
    ["the link without the embed query", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fcontent%2Fa", "/open"],
    ["another embed value", "project=https%3A%2F%2Fapp.example.com%2Fportal&embed=full", "/open"],
    ["another Console page", embed, "/content/posts/hello"],
    ["a path to another section", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fenv&embed=editor", "/open"],
    ["the project overview", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2F&embed=editor", "/open"],
    ["no path", "project=https%3A%2F%2Fapp.example.com%2Fportal&embed=editor", "/open"],
    ["the document list", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fcontent&embed=editor", "/open"],
    ["a section page", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fcontent%2F-%2Fsettings&embed=editor", "/open"],
    ["a dot segment out of the documents", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fcontent%2F..%2Fenv&embed=editor", "/open"],
    ["an encoded dot segment", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fcontent%2F%252e%252e%2Fenv&embed=editor", "/open"],
    ["a path with a query", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2Fcontent%2Fposts%2Fhello%3Ftab%3Dhistory&embed=editor", "/open"],
    ["the Console mount prefix", "project=https%3A%2F%2Fapp.example.com%2Fportal&path=%2F_vitehub%2Fcontent%2Fposts%2Fhello&embed=editor", "/open"],
    ["a site sign-in link", `${embed}&site=%2F&state=${"a".repeat(43)}`, "/open"],
    ["an app id", `${embed}&app=p-1`, "/open"],
    ["a second path", `${embed}&path=%2Fenv`, "/open"],
  ])("keeps every other page unframable: %s", async (_name, search, path) => {
    expect(await consoleEditorEmbedFrameAncestor(open(search, path), await database())).toBeUndefined()
  })

  it("frames no page without an ancestor", () => {
    const headers = consolePageHeaders()
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'")
    expect(headers["x-frame-options"]).toBe("DENY")
  })
})
