import { afterEach, vi } from "vitest"

import { githubStoreCapabilities } from "../src/core/capabilities.ts"
import { createGitHubWorkspaceStore } from "../src/providers/github/store.ts"
import { createFakeGitHub } from "./fake-github.ts"
import { defineStoreConformance } from "./store-conformance.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

defineStoreConformance({
  title: "github Workspace Store conformance",
  capabilities: githubStoreCapabilities,
  create: () => {
    const fake = createFakeGitHub()
    vi.stubGlobal("fetch", vi.fn(fake.fetch))
    return createGitHubWorkspaceStore({ driver: "github", repo: "onmax/repo", token: "token", root: "docs" }, "conformance")
  },
})
