import { describe, expect, it, onTestFinished, vi } from "vitest"

import { nodeRuntimeResources } from "../src/internal/node.ts"

const errno = (code: string, message = "unavailable") => Object.assign(new Error(message), { code })

const readFromFiles = (files: Record<string, string>) => async (path: string) => {
  if (path in files) return files[path]!
  throw errno("ENOENT", "missing")
}

describe("Node Runtime diagnostics", () => {
  it("reports process, host, and cgroup observations with honest scopes", async () => {
    const files: Record<string, string> = {
      "/proc/self/cgroup": "0::/user.slice/babysitter.service\n",
      "/proc/self/mountinfo": "29 23 0:26 / /sys/fs/cgroup rw,nosuid,nodev,noexec,relatime - cgroup2 cgroup rw\n",
      "/proc/meminfo": "MemAvailable:       4194304 kB\nSwapFree:            2097152 kB\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/memory.current": "1048576\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/memory.peak": "2097152\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/memory.high": "max\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/memory.max": "6291456\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/memory.swap.current": "524288\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/memory.swap.peak": "1048576\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/memory.events": "high 2\nmax 1\noom 0\noom_kill 0\n",
      "/sys/fs/cgroup/user.slice/babysitter.service/cpu.stat": "usage_usec 123\n",
    }
    const inspector = nodeRuntimeResources({
      now: () => new Date("2026-08-22T10:00:00.000Z"),
      readText: readFromFiles(files),
    })

    const snapshot = await inspector.inspect()

    expect(snapshot.observedAt).toBe("2026-08-22T10:00:00.000Z")
    expect(snapshot.support).toContainEqual({ scope: "service", source: "linux-cgroup-v2", supported: true })
    expect(snapshot.observations).toEqual(expect.arrayContaining([
      { name: "memory.current", scope: "service", source: "linux-cgroup-v2", unit: "bytes", value: 1_048_576 },
      { name: "memory.peak", scope: "service", source: "linux-cgroup-v2", unit: "bytes", value: 2_097_152 },
      { name: "memory.rss", scope: "process", source: "node", unit: "bytes", value: expect.any(Number) },
      { name: "memory.available", scope: "host", source: "linux-proc", unit: "bytes", value: 4_294_967_296 },
    ]))
    expect(snapshot.observations.some(item => item.name === "memory.high")).toBe(false)
  })

  it("maps cgroup membership through a mounted subtree", async () => {
    const files: Record<string, string> = {
      "/proc/self/cgroup": "0::/tenant.slice/service\n",
      "/proc/self/mountinfo": "29 23 0:26 /tenant.slice/service /run/cgroup\\040view rw - cgroup2 cgroup rw\n",
      "/proc/meminfo": "",
      "/run/cgroup view/memory.current": "2048\n",
      "/run/cgroup view/memory.events": "oom 0\n",
      "/run/cgroup view/cpu.stat": "usage_usec 7\n",
    }
    const inspector = nodeRuntimeResources({ readText: readFromFiles(files) })

    const snapshot = await inspector.inspect()

    expect(snapshot.support).toContainEqual({ scope: "service", source: "linux-cgroup-v2", supported: true })
    expect(snapshot.observations).toContainEqual({ name: "memory.current", scope: "service", source: "linux-cgroup-v2", unit: "bytes", value: 2_048 })
  })

  it.each([
    ["ENOENT", "interfaces-unavailable"],
    ["EACCES", "permission-denied"],
  ])("reports %s cgroup reads honestly", async (code, reason) => {
    const inspector = nodeRuntimeResources({
      readText: async (path) => {
        if (path === "/proc/self/cgroup") return "0::/service\n"
        if (path === "/proc/self/mountinfo") return "29 23 0:26 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n"
        if (path === "/proc/meminfo") return ""
        throw errno(code)
      },
    })

    const snapshot = await inspector.inspect()

    expect(snapshot.support).toContainEqual({ reason, scope: "service", source: "linux-cgroup-v2", supported: false })
  })

  it.each([
    ["EACCES", "permission-denied"],
    ["EPERM", "permission-denied"],
    ["ENOENT", "unsupported-runtime"],
    ["EIO", "collection-failed"],
  ])("reports %s /proc/meminfo reads honestly", async (code, reason) => {
    const inspector = nodeRuntimeResources({
      readText: async (path) => {
        if (path === "/proc/meminfo") throw errno(code)
        throw errno("ENOENT", "missing")
      },
    })

    const snapshot = await inspector.inspect()

    expect(snapshot.support).toContainEqual({
      reason,
      scope: "host",
      source: "linux-proc",
      supported: false,
    })
  })

  it("reports Linux-only sources as unsupported on other platforms", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin")
    onTestFinished(() => { platform.mockRestore() })
    const inspector = nodeRuntimeResources()

    const snapshot = await inspector.inspect()

    expect(snapshot.support).toEqual(expect.arrayContaining([
      { reason: "unsupported-runtime", scope: "host", source: "linux-proc", supported: false },
      { reason: "unsupported-runtime", scope: "service", source: "linux-cgroup-v2", supported: false },
    ]))
  })

  it("passes inspection cancellation to every Linux resource read", async () => {
    const controller = new AbortController()
    const signals: Array<AbortSignal | undefined> = []
    const inspector = nodeRuntimeResources({
      readText: async (path, options) => {
        signals.push(options?.signal)
        if (path === "/proc/self/cgroup") return "0::/service\n"
        if (path === "/proc/self/mountinfo") return "29 23 0:26 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n"
        return ""
      },
    })

    await inspector.inspect({ signal: controller.signal })

    expect(signals.length).toBeGreaterThan(2)
    expect(signals.every(signal => signal === controller.signal)).toBe(true)
  })
})
