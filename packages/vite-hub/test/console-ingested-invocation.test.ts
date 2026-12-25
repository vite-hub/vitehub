import { readFileSync } from "node:fs"
import { expect, it } from "vitest"

import { ingestOtlpTraces } from "@vite-hub/agent"
import { createMemoryAgentInvocationStore, defineAgentInvocations } from "@vite-hub/agent/server"
import { cancelConsoleInvocation, deleteConsoleInvocation, getConsoleInvocationDetail } from "../src/agent/console/invocation.get.ts"
import { installConsoleInvocations } from "../src/console/runtime/server/invocations.ts"
import { consoleEvent } from "./console-event.ts"

const lines = readFileSync(new URL("./fixtures/otlp/claude-code.jsonl", import.meta.url), "utf8").split("\n").filter(Boolean)

async function ingestedRun() {
  const store = createMemoryAgentInvocationStore()
  const invocations = defineAgentInvocations({ store })
  installConsoleInvocations(process.cwd(), invocations)
  const first = await ingestOtlpTraces(invocations, lines[0]!)
  if (!first.ok) throw new Error("The fixture was not ingested.")
  return first.runIds[0]!
}

const detailEvent = (id: string, body?: unknown) =>
  consoleEvent({ body, method: body === undefined ? "GET" : "POST", remoteAddress: "127.0.0.1", url: `http://localhost/_vitehub/api/invocations/${id}` })

it("offers only delete for an ingested run", async () => {
  const id = await ingestedRun()
  const detail = await getConsoleInvocationDetail(detailEvent(id))
  expect(detail.invocation).toMatchObject({
    actions: {
      cancel: { available: false },
      delete: { available: true },
      rerun: { available: false, reason: "invocation-ingested" },
    },
    annotations: { "otlp.harness": "claude-code" },
    origin: "otlp",
  })
})

it("refuses to cancel an ingested run and deletes it when it is terminal", async () => {
  const id = await ingestedRun()
  await expect(cancelConsoleInvocation(detailEvent(id, { action: "cancel" }))).rejects.toMatchObject({ statusCode: 409 })
  await expect(deleteConsoleInvocation(detailEvent(id, { action: "delete" }))).resolves.toEqual({ id, outcome: "deleted" })
  await expect(getConsoleInvocationDetail(detailEvent(id))).rejects.toMatchObject({ statusCode: 404 })
})
