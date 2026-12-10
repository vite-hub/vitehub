import { describe, expect, it } from "vitest"

import { installedVersions, readLockfile } from "./utils/lockfile"

describe("Better Auth packages", () => {
  it("installs one version of better-auth, its core and its Drizzle adapter next to @vite-hub/auth in a workspace app", async () => {
    const versions = installedVersions(await readLockfile(), "playground/content")
    for (const name of ["better-auth", "@better-auth/core", "@better-auth/drizzle-adapter"]) {
      expect([...versions.get(name) ?? []], name).toHaveLength(1)
    }
  })
})
