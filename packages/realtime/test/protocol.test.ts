import { expect, it } from "vitest"
import { decodeWorkspaceChange, encodeWorkspaceChange } from "../src/protocol.ts"

it.each([
  "git~1/config",
  "docs/git~1/config",
  "vitehu~1/config",
  "docs/.. /secret",
  "docs/.git./config",
  ".git/HEAD",
  ".vitehub/state.json",
  "",
  "/docs/a.md",
  "docs/a.md/",
  "docs//a.md",
  "docs\\a.md",
  "C:/secret.md",
  "docs/./a.md",
  "docs/../a.md",
  "docs/a\0b.md",
])("rejects unsafe or protected workspace path %s", (path) => {
  expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "create", path }))).toBeUndefined()
  expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "move", from: path, to: "docs/safe.md" }))).toBeUndefined()
  expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "move", from: "docs/safe.md", to: path }))).toBeUndefined()
})

it.each(["docs/safe.md", "docs/.vitehub/note.md", "a/b/c.txt"])("accepts safe workspace path %s", (path) => {
  expect(decodeWorkspaceChange(encodeWorkspaceChange({ operation: "update", path }))).toEqual({ operation: "update", path })
})


