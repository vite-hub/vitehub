import { createSSRApp } from "vue"
import { renderToString } from "vue/server-renderer"
import { expect, it } from "vitest"

import WorkflowActions from "../src/console/runtime/components/console-workflow-actions.vue"

const props = { base: "/_vitehub/api/workflow", workflow: "release" }

it("renders nothing without Start, Send event, or runs, so the Definition page keeps its spacing", async () => {
  expect(await renderToString(createSSRApp(WorkflowActions, { ...props, operations: [] }))).toBe("<!---->")
})

it("renders the Start form when the access can start a run", async () => {
  expect(await renderToString(createSSRApp(WorkflowActions, { ...props, operations: ["workflow.start"] }))).toContain("Start a run")
})

it("renders the event form when the access can send an event", async () => {
  expect(await renderToString(createSSRApp(WorkflowActions, { ...props, operations: ["workflow.send-event"] }))).toContain("Send an event")
})
