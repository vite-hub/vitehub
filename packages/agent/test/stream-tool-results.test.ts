import { expect, it } from "vitest"

import { AgentToolResults, agentToolResultStreamCollector, withStreamedResult } from "../src/invocation/stream-results.ts"

function result(id: string, output: number) {
  return { type: "tool-result", id, name: "read", output }
}

it("keeps the first successful result per call across collectors and isolates invocations", () => {
  const results = new AgentToolResults()
  const collect = agentToolResultStreamCollector(results)
  collect({ ...result("a", -1), error: "failed" })
  collect({ ...result("a", -2), preliminary: true })
  for (let i = 0; i < 1000; i++) collect(result(String(i), i))
  const resume = agentToolResultStreamCollector(results)
  resume(result("a", 1000))
  resume(result("0", -1))
  expect(results.snapshot().map(item => item.output)).toEqual(Array.from({ length: 1001 }, (_, i) => i))

  const next = new AgentToolResults()
  agentToolResultStreamCollector(next)(result("a", 1))
  expect(next.snapshot()).toEqual([{ toolCallId: "a", toolName: "read", output: 1 }])
})

it("observes changes to reported IDs and preserves results without IDs", () => {
  const results = new AgentToolResults()
  const collect = agentToolResultStreamCollector(results)
  collect(result("a", 1))
  results.report({ id: "a", output: -1 })
  const step = { id: "a", toolCallId: "b", output: 2 }
  results.report(step)
  step.toolCallId = "c"
  collect(result("b", 3))
  collect(result("c", -1))
  results.report({ output: 4 })
  results.report({ output: 5 })
  expect(results.snapshot().map(item => item.output)).toEqual([1, 2, 3, 4, 5])
})

it("observes edits from early hooks and keeps completed results after a dropped stream", async () => {
  const results = new AgentToolResults()
  const dropped = new Error("disconnected")
  async function* source() {
    yield result("a", 1)
    yield result("b", -1)
    yield result("a", 2)
    throw dropped
  }
  const { stream } = withStreamedResult(source(), {}, undefined, results)
  await stream.next()
  const snapshot = results.snapshot()
  snapshot[0]!.toolCallId = "b"
  snapshot.length = 0
  await stream.next()
  await stream.next()
  await expect(stream.next()).rejects.toBe(dropped)
  expect(results.snapshot().map(item => item.output)).toEqual([1, 2])
})
