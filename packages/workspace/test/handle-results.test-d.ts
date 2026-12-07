import { describe, expectTypeOf, it } from "vitest"

import { useWorkspace } from "../src/index.ts"
import type { WorkspaceResult } from "../src/index.ts"
import type { WorkspaceDiff, WorkspaceEntry, WorkspaceRevision, WorkspaceSnapshot, WorkspaceSourceSyncResult } from "../src/core/types.ts"

describe("useWorkspace() result types", () => {
  it("types each async method as an [error, data] tuple", async () => {
    const readonly = useWorkspace("typed")
    const writable = useWorkspace("typed", { mode: "write" })

    expectTypeOf(await readonly.fs.readFile("README.md")).toEqualTypeOf<WorkspaceResult<string>>()
    expectTypeOf(await writable.fs.readFile("README.md", { encoding: "binary" })).toEqualTypeOf<WorkspaceResult<Uint8Array>>()
    expectTypeOf(await writable.fs.list("")).toEqualTypeOf<WorkspaceResult<WorkspaceEntry[]>>()
    expectTypeOf(await writable.fs.writeFile("notes.md", "a")).toEqualTypeOf<WorkspaceResult<string>>()
    expectTypeOf(await readonly.history.head()).toEqualTypeOf<WorkspaceResult<WorkspaceRevision | null>>()
    expectTypeOf(await writable.diff()).toEqualTypeOf<WorkspaceResult<WorkspaceDiff>>()
    expectTypeOf(await writable.snapshot()).toEqualTypeOf<WorkspaceResult<WorkspaceSnapshot>>()
    expectTypeOf(await writable.sync({ sources: "all" })).toEqualTypeOf<WorkspaceResult<WorkspaceSourceSyncResult>>()

    const [error, entries] = await writable.fs.list("")
    if (error) {
      expectTypeOf(error.code).toEqualTypeOf<`WORKSPACE_${string}`>()
      expectTypeOf(entries).toEqualTypeOf<undefined>()
    }
    else {
      expectTypeOf(entries).toEqualTypeOf<WorkspaceEntry[]>()
    }
  })
})
