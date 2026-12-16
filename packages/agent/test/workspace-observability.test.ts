import { describe, expect, it, vi } from "vitest"
import { createTraceEventLog } from "@vite-hub/runtime"

import { createWorkspaceSetupObservers } from "../src/internal/workspace-observability.ts"

describe("Workspace setup observability", () => {
  it("turns source materialization progress into one timed preparation step", async () => {
    const traceLog = createTraceEventLog({ content: "content" })
    const observer = createWorkspaceSetupObservers({
      invocationId: "invocation-1",
      runId: "run-1",
      trace: { id: "trace-1" },
      traceLog,
      workspace: "docs",
    }).materialization
    const base = {
      cacheStatus: "miss" as const,
      mountPath: "skills",
      path: "skills/review",
      provider: "github",
      revision: { id: "commit-123", immutable: true, ref: "main" },
      source: "review-skill",
    }

    await observer({ ...base, status: "started" })
    await observer({
      ...base,
      bytes: 4096,
      counts: { added: 2, removed: 1, unchanged: 4, updated: 1 },
      durationMs: 42,
      files: 7,
      status: "completed",
    })

    expect(traceLog.entries().map(event => event.name)).toEqual([
      "vitehub.workspace.materialization.start",
      "vitehub.workspace.materialization.completed",
    ])
    expect(traceLog.entries()[1]).toMatchObject({
      attributes: {
        "agent.invocation.id": "invocation-1",
        "agent.run.id": "run-1",
        "step.id": "vitehub.workspace.materialization:[\"review-skill\",\"skills/review\"]",
        "vitehub.activity.detail": "review-skill · github · 7 files · 4.0 KB · cache miss · commit-123",
        "vitehub.activity.kind": "preparation",
        "vitehub.inspect.target": "workspace",
        "workspace.materialization.count.added": 2,
        "workspace.materialization.count.removed": 1,
        "workspace.materialization.durationMs": 42,
        "workspace.name": "docs",
        "workspace.source.revision.id": "commit-123",
      },
      trace: { id: "trace-1" },
      type: "lifecycle",
    })
  })

  it("keeps source and path boundaries distinct in materialization step IDs", async () => {
    const traceLog = createTraceEventLog({ content: "content" })
    const observer = createWorkspaceSetupObservers({ traceLog }).materialization

    await observer({ mountPath: "", path: "c", source: "a:b", status: "started" })
    await observer({ mountPath: "", path: "b:c", source: "a", status: "started" })

    expect(traceLog.entries().map(event => event.attributes?.["step.id"])).toEqual([
      "vitehub.workspace.materialization:[\"a:b\",\"c\"]",
      "vitehub.workspace.materialization:[\"a\",\"b:c\"]",
    ])
  })

  it("records sandbox preparation failures without letting trace storage break setup", async () => {
    const traceLog = createTraceEventLog({ content: "content" })
    const observer = createWorkspaceSetupObservers({ traceLog, workspace: "docs" }).preparation

    await observer({ id: "workspace.prepare.entries", label: "Resolving workspace entries", status: "started" })
    await observer({
      data: { bytes: 128, files: 2, revision: "revision-1" },
      durationMs: 12,
      error: "Store unavailable",
      id: "workspace.prepare.entries",
      label: "Resolving workspace entries",
      status: "failed",
    })

    expect(traceLog.entries()[1]).toMatchObject({
      attributes: {
        "error.message": "Store unavailable",
        "step.id": "vitehub.workspace.prepare.entries",
        "vitehub.activity.detail": "2 files · 128 B · revision-1",
      },
      name: "vitehub.workspace.prepare.entries.error",
      type: "error",
    })

    const unavailable = createWorkspaceSetupObservers({
      traceLog: { append: vi.fn(async () => { throw new Error("trace unavailable") }), entries: () => [] },
    })
    await expect(unavailable.preparation({
      id: "workspace.prepare.reset-sandbox",
      label: "Resetting sandbox workspace",
      status: "started",
    })).resolves.toBeUndefined()
  })

  it("records live directory, entry, and listing time metrics during workspace entry resolution", async () => {
    const traceLog = createTraceEventLog({ content: "content" })
    const observer = createWorkspaceSetupObservers({ traceLog, workspace: "docs" }).preparation

    await observer({
      data: { paths: null },
      id: "workspace.prepare.entries",
      label: "Resolving workspace entries",
      status: "started",
    })
    await observer({
      data: { directories: 0, entries: 0, listingMs: 5_000, paths: null },
      durationMs: 5_000,
      id: "workspace.prepare.entries",
      label: "Resolving workspace entries",
      status: "updating",
    })
    await observer({
      data: { directories: 1, entries: 1, listingMs: 420, paths: null },
      durationMs: 420,
      id: "workspace.prepare.entries",
      label: "Resolving workspace entries",
      status: "updating",
    })
    await observer({
      data: { directories: 12, entries: 92, listingMs: 157_700, paths: null },
      durationMs: 157_800,
      id: "workspace.prepare.entries",
      label: "Resolving workspace entries",
      status: "completed",
    })

    expect(traceLog.entries().map(event => event.name)).toEqual([
      "vitehub.workspace.prepare.entries.start",
      "vitehub.workspace.prepare.entries.progress",
      "vitehub.workspace.prepare.entries.progress",
      "vitehub.workspace.prepare.entries.finish",
    ])
    expect(traceLog.entries()[1]).toMatchObject({
      attributes: {
        "step.id": "vitehub.workspace.prepare.entries",
        "vitehub.activity.detail": "0 directories · 0 entries · 5.0s listing",
        "workspace.preparation.directories": 0,
        "workspace.preparation.durationMs": 5_000,
        "workspace.preparation.entries": 0,
        "workspace.preparation.listingMs": 5_000,
        "workspace.preparation.status": "updating",
      },
      type: "lifecycle",
    })
    expect(traceLog.entries()[2]?.attributes?.["vitehub.activity.detail"]).toBe("1 directory · 1 entry · 420ms listing")
    expect(traceLog.entries()[3]).toMatchObject({
      attributes: {
        "step.id": "vitehub.workspace.prepare.entries",
        "vitehub.activity.detail": "12 directories · 92 entries · 2m 38s listing",
        "workspace.preparation.directories": 12,
        "workspace.preparation.durationMs": 157_800,
        "workspace.preparation.entries": 92,
        "workspace.preparation.listingMs": 157_700,
        "workspace.preparation.status": "completed",
      },
      type: "lifecycle",
    })
  })
})
