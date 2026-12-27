import { describe, expect, it, onTestFinished, vi } from "vitest"

import { isProcessRunning, signalProcess } from "../src/internal/drain-process.ts"

function stubKillError(code: string, message: string): Error {
  const error = Object.assign(new Error(message), { code })
  const spy = vi.spyOn(process, "kill").mockImplementation(() => { throw error })
  onTestFinished(() => { spy.mockRestore() })
  return error
}

describe("isProcessRunning", () => {
  it("treats EPERM from kill(pid, 0) as a live process", () => {
    stubKillError("EPERM", "operation not permitted")
    expect(isProcessRunning(4242)).toBe(true)
  })

  it("treats ESRCH from kill(pid, 0) as an exited process", () => {
    stubKillError("ESRCH", "no such process")
    expect(isProcessRunning(4242)).toBe(false)
  })

  it("continues status polling when signal delivery is denied", () => {
    stubKillError("EPERM", "operation not permitted")
    expect(signalProcess(4242)).toBe("permission-denied")
  })

  it("rethrows signal failures other than EPERM", () => {
    const error = stubKillError("ESRCH", "no such process")
    expect(() => signalProcess(4242)).toThrow(error)
  })
})
