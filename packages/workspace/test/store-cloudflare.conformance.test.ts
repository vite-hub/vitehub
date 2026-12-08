import { afterEach, vi } from "vitest"

import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { cloudflareStoreCapabilities } from "../src/core/capabilities.ts"
import { createCloudflareArtifactsWorkspaceStore } from "../src/providers/cloudflare/artifacts-store.ts"
import { defineStoreConformance } from "./store-conformance.ts"

const gitMock = vi.hoisted(() => ({
  add: vi.fn(async () => {}),
  clone: vi.fn(async (_options?: unknown): Promise<void> => {
    throw new Error("empty remote")
  }),
  commit: vi.fn(async () => "commit-1"),
  init: vi.fn(async () => {}),
  listServerRefs: vi.fn(async () => [] as Array<{ oid: string, ref: string }>),
  push: vi.fn(async (_options?: unknown) => ({ refs: { main: "commit-1" } })),
  remove: vi.fn(async () => {}),
  resolveRef: vi.fn(async () => "remote-sha"),
  statusMatrix: vi.fn(async ({ fs }: { fs: { entries: Map<string, { kind: "file" | "dir" }> } }) => [...fs.entries]
    .filter(([path, entry]) => path.startsWith("/workspace/") && entry.kind === "file")
    .map(([path]) => [path.slice("/workspace/".length), 0, 2, 0])),
}))

vi.doMock("isomorphic-git", () => gitMock)
vi.doMock("isomorphic-git/http/web", () => ({}))

const remote = "https://account.artifacts.cloudflare.net/git/vitehub/vitehub-workspace-conformance.git"

function disposable<T extends object>(value: T) {
  return Object.assign(value, { [Symbol.dispose]: vi.fn(), dispose: vi.fn() })
}

function artifactsRepo() {
  return disposable({
    createToken: vi.fn(async () => disposable({ expiresAt: new Date(Date.now() + 3_600_000).toISOString(), plaintext: "art_v1_fresh?expires=999" })),
    info: vi.fn(async () => disposable({ defaultBranch: "main", remote })),
  })
}

afterEach(() => {
  clearActiveCloudflareEnv()
})

defineStoreConformance({
  title: "cloudflare Workspace Store conformance",
  capabilities: cloudflareStoreCapabilities,
  create: () => {
    setActiveCloudflareEnv({ WORKSPACE_ARTIFACTS: { create: vi.fn(), get: vi.fn(async () => artifactsRepo()) } })
    return createCloudflareArtifactsWorkspaceStore({ binding: "WORKSPACE_ARTIFACTS", namespace: "vitehub", driver: "cloudflare" }, "conformance")
  },
})
