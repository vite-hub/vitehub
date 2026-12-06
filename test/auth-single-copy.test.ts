import { describe, expect, it } from "vitest"

import { installedVersions, readLockfile } from "./utils/lockfile"

describe("Better Auth packages", () => {
  it("installs one version of better-auth, its core and its Drizzle adapter with @vite-hub/auth", async () => {
    const versions = installedVersions(await readLockfile(), "packages/auth")
    for (const name of ["better-auth", "@better-auth/core", "@better-auth/drizzle-adapter"]) {
      expect([...versions.get(name) ?? []], name).toHaveLength(1)
    }
  })
})
