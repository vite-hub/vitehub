import { describe, expect, it } from "vitest"

import { contentOperations } from "../src/operations.ts"

describe("content.publish description", () => {
  const description = contentOperations.find(operation => operation.name === "content.publish")?.description ?? ""

  it("says that publishing takes two steps, a dry run and then the confirmed digests", () => {
    expect(description).toContain("two steps")
    expect(description).toContain("dryRun")
    expect(description).toContain("expect")
  })

  it("says which inputs go with which step", () => {
    expect(description).toContain("ids, which need collection")
    expect(description).toContain("collection and ids are not allowed")
  })

  it("keeps the rule that a draft saved after the dry run fails the publish", () => {
    expect(description).toContain("a draft saved after the dry run fails the publish")
  })
})
