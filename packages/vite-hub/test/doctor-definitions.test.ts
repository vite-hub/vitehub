import { describe, expect, it, vi } from "vitest"

import {
  definitionDefaultExport,
  definitionLocation,
  knownDefinitionNames,
  manualScheduleRun,
  noDestructureNonTuples,
  noModuleScopeDispatch,
  queuePayloadOptions,
  validChannel,
  validScheduleCron,
  workflowStepNames,
} from "../src/doctor/rules/definitions.ts"
import { codes, doctorTestTimeout, projectCodes } from "./doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

const queue = 'import { defineQueue } from "vite-hub/queue"\nexport default defineQueue({ handler: async () => {} })\n'
const workflow = 'import { defineWorkflow } from "vite-hub/workflow"\nexport default defineWorkflow({ handler: async () => {} })\n'

describe("vitehub/known-definition-names", () => {
  const definitions = {
    "server/queues/welcome-email.ts": queue,
    "server/workflows/onboard.ts": workflow,
    "server/databases/analytics/index.ts": 'import { defineDatabase } from "vite-hub/database"\nexport default defineDatabase({ dialect: "sqlite" })\n',
  }

  it("reports names that match no discovered Definition", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      ...definitions,
      "server/api/send.post.ts": [
        'import { sendQueue, deferQueue } from "vite-hub/queue"',
        'import { startWorkflow } from "@vite-hub/workflow"',
        "export default async () => {",
        '  await sendQueue("welcom-email", {})',
        '  deferQueue("digest", {})',
        '  await startWorkflow("onbaord", {})',
        "}",
      ].join("\n"),
    })).toEqual(["VHUB0013", "VHUB0013", "VHUB0013"])
  })

  it("accepts discovered names, dynamic names, and kinds without files", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      ...definitions,
      "server/api/send.post.ts": [
        'import { sendQueue } from "vite-hub/queue"',
        'import { startWorkflow } from "vite-hub/workflow"',
        'import { useChannel } from "vite-hub/channels/server"',
        "export default async (name: string) => {",
        '  await sendQueue("welcome-email", {})',
        "  await sendQueue(name, {})",
        '  await startWorkflow("onboard", {})',
        '  await useChannel("alerts").send("hi", {})',
        "}",
      ].join("\n"),
    })).toEqual([])
  })

  it("accepts the Workflow name of an Agent defined in the same file", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      ...definitions,
      "scripts/smoke.ts": [
        'import { agentWorkflow, defineAgent } from "vite-hub/agent"',
        'import { getWorkflowRun } from "vite-hub/workflow"',
        'export const agent = defineAgent({ runtime: agentWorkflow("inline-agent") })',
        'export const run = await getWorkflowRun("inline-agent", "run-1")',
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/definition-default-export", () => {
  it("reports discovered files and workflow steps without a default export", async () => {
    expect(await projectCodes(definitionDefaultExport, {
      "server/queues/welcome-email.ts": queue,
      "server/queues/utils.ts": "export function format() {}\n",
      "server/workflows/onboard/index.ts": workflow,
      "server/workflows/onboard/01.create-user.ts": "export async function createUser() {}\n",
    })).toEqual(["VHUB0014", "VHUB0014"])
  })

  it("accepts default exports and re-exports", async () => {
    expect(await projectCodes(definitionDefaultExport, {
      "server/queues/welcome-email.ts": queue,
      "server/queues/digest.ts": 'export { default } from "../utils/digest-queue"\n',
      "server/utils/digest-queue.ts": queue,
      "server/workflows/onboard/index.ts": workflow,
      "server/workflows/onboard/01.create-user.ts": "export default async function createUser() {}\n",
    })).toEqual([])
  })
})

describe("vitehub/definition-location", () => {
  it("reports Definitions outside the discovered locations", async () => {
    expect(await projectCodes(definitionLocation, {
      "server/queues/welcome-email.ts": queue,
      "server/utils/report.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", handler: async () => {} })\n',
      "server/utils/digest.ts": queue,
      "server/lib/triage.agent.ts": 'import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({})\n',
    })).toEqual(["VHUB0015", "VHUB0015", "VHUB0015"])
  })

  it("accepts discovered Definitions and shared base Agents", async () => {
    expect(await projectCodes(definitionLocation, {
      "server/queues/welcome-email.ts": queue,
      "server/schedules/report.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", handler: async () => {} })\n',
      "server/agents/support.ts": 'import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({})\n',
      "server/utils/base-agent.ts": 'import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({})\n',
      "server/utils/email-queue.ts": queue,
      "server/queues/email.ts": 'export { default } from "../utils/email-queue"\n',
    })).toEqual([])
  })
})

describe("vitehub/queue-payload-options", () => {
  it("reports enqueue options inside the payload", async () => {
    expect(await codes(queuePayloadOptions, {
      "server/api/a.ts": [
        'import { sendQueue, dynamicQueue } from "vite-hub/queue"',
        "export async function send(email: string) {",
        '  await sendQueue("welcome-email", { payload: { email }, delay: "1m" })',
        '  dynamicQueue.defer("welcome-email", { payload: { email }, idempotencyKey: email })',
        "}",
      ].join("\n"),
    })).toEqual(["VHUB0016", "VHUB0016"])
  })

  it("accepts options as the third argument and a payload field named payload", async () => {
    expect(await codes(queuePayloadOptions, {
      "server/api/a.ts": [
        'import { sendQueue } from "vite-hub/queue"',
        "export async function send(email: string) {",
        '  await sendQueue("welcome-email", { email }, { delay: "1m" })',
        '  await sendQueue("audit", { payload: { email }, region: "eu" })',
        '  await sendQueue("audit", { payload: { email } }, { delay: "1s" })',
        "}",
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/no-module-scope-dispatch", () => {
  it("reports dispatch calls at module scope", async () => {
    expect(await codes(noModuleScopeDispatch, {
      "server/plugins/warmup.ts": [
        'import { sendQueue } from "vite-hub/queue"',
        'import { deferWorkflow } from "vite-hub/workflow"',
        'await sendQueue("warmup", {})',
        'deferWorkflow("sync", {})',
      ].join("\n"),
    })).toEqual(["VHUB0017", "VHUB0017"])
  })

  it("accepts dispatch calls in handlers and test files, and a useQueue() client at module scope", async () => {
    expect(await codes(noModuleScopeDispatch, {
      "server/api/a.ts": 'import { sendQueue } from "vite-hub/queue"\nexport default defineEventHandler(async () => { await sendQueue("warmup", {}) })\n',
      "server/queues/a.test.ts": 'import { sendQueue } from "vite-hub/queue"\nawait sendQueue("warmup", {})\n',
      "server/utils/welcome.ts": 'import { useQueue } from "vite-hub/queue"\nexport const welcome = useQueue("welcome")\n',
    })).toEqual([])
  })
})

describe("vitehub/no-destructure-non-tuples", () => {
  it("reports tuple destructuring of values", async () => {
    expect(await codes(noDestructureNonTuples, {
      "server/api/a.ts": [
        'import { deferWorkflow } from "vite-hub/workflow"',
        'import { dynamicQueue, useQueue } from "vite-hub/queue"',
        "export async function run() {",
        '  const [deferred] = await deferWorkflow("onboard", {})',
        '  const [error, queue] = useQueue("welcome-email")',
        '  const [awaitedError, awaited] = await useQueue("welcome-email")',
        '  const [dynamicError, dynamic] = dynamicQueue.use("welcome-email")',
        "  return { deferred, error, queue, awaitedError, awaited, dynamicError, dynamic }",
        "}",
      ].join("\n"),
    })).toEqual(Array(4).fill("VHUB0018"))
  })

  it("accepts the tuple form of the calls that returned their value before", async () => {
    expect(await codes(noDestructureNonTuples, {
      "server/api/a.ts": [
        'import { listAuthEvents } from "vite-hub/auth/server"',
        'import { runBrowser, runBrowserContent } from "vite-hub/browser"',
        'import { typesafe } from "vite-hub/gateways"',
        "export async function run() {",
        "  const [eventsError, events] = await listAuthEvents({})",
        '  const [browserError, page] = await runBrowser("page-html", {})',
        '  const [contentError, html] = await runBrowserContent("https://example.com")',
        '  const [askError, answers] = await typesafe().ask("text", {})',
        "  return { eventsError, events, browserError, page, contentError, html, askError, answers }",
        "}",
      ].join("\n"),
    })).toEqual([])
  })

  it("accepts the tuple form of startWorkflow, runSandboxTask, and runAgent", async () => {
    expect(await codes(noDestructureNonTuples, {
      "server/api/a.ts": [
        'import { startWorkflow } from "vite-hub/workflow"',
        'import { runSandboxTask } from "vite-hub/sandbox/task"',
        'import { runAgent } from "vite-hub/agent"',
        "export async function run(agent, options) {",
        '  const [startError, run] = await startWorkflow("onboard", {})',
        '  const [taskError, output] = await runSandboxTask("resize", {})',
        '  const [error, answer] = await runAgent(agent, { prompt: "hi" })',
        '  const [failure, result] = await runAgent(agent, { prompt: "hi" }, { runtimeContext: options.runtimeContext })',
        '  const [unknown, value] = await runAgent(agent, { prompt: "hi" }, options)',
        "  return { startError, run, taskError, output, error, answer, failure, result, unknown, value }",
        "}",
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/workflow-step-names", () => {
  const steps = {
    "server/workflows/onboard/01.create-user.ts": "export default async function () {}\n",
    "server/workflows/onboard/02-send-welcome.ts": "export default async function () {}\n",
  }

  it("reports unknown steps and colliding step files", async () => {
    expect(await projectCodes(workflowStepNames, {
      ...steps,
      "server/workflows/onboard/index.ts": 'import { defineWorkflow } from "vite-hub/workflow"\nexport default defineWorkflow({ handler: async ({ payload, steps }) => { const user = await steps.createUser(payload); return await steps.sendWelcomeEmail(user) } })\n',
    })).toEqual(["VHUB0020"])
    expect(await projectCodes(workflowStepNames, {
      ...steps,
      "server/workflows/onboard/03.create-user.ts": "export default async function () {}\n",
      "server/workflows/onboard/index.ts": 'import { defineWorkflow } from "vite-hub/workflow"\nexport default defineWorkflow({ handler: async ({ payload, steps }) => steps.createUser(payload) })\n',
    })).toEqual(["VHUB0020"])
  })

  it("accepts steps that match their files", async () => {
    expect(await projectCodes(workflowStepNames, {
      ...steps,
      "server/workflows/onboard/index.ts": [
        'import { defineWorkflow, getWorkflowRun } from "vite-hub/workflow"',
        "export default defineWorkflow({ handler: async ({ payload, steps }) => { const user = await steps.createUser(payload); return await steps.sendWelcome(user) } })",
        'export async function stepCount(id) { const run = await getWorkflowRun("onboard", id); return run.steps.length }',
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/valid-schedule-cron", () => {
  it("reports out-of-range values, bad steps, and backwards ranges", async () => {
    expect(await codes(validScheduleCron, {
      "server/schedules/a.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "60 8 * * *", handler: async () => {} })\n',
      "server/schedules/d.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "*/0 5-2 * 13 *", handler: async () => {} })\n',
    })).toEqual(["VHUB0021", "VHUB0021"])
  })

  it("accepts portable cron expressions", async () => {
    expect(await codes(validScheduleCron, {
      "server/schedules/a.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "*/15 0-23 * 1,6 *", handler: async () => {} })\n',
      "server/schedules/b.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * 1-5", handler: async () => {} })\n',
      "server/schedules/c.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * MON", handler: async () => {} })\n',
      "server/schedules/e.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 0 1 * 1", handler: async () => {} })\n',
    })).toEqual([])
  })
})

describe("vitehub/manual-schedule-run", () => {
  const schedules = {
    "server/schedules/report.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", handler: async () => {} })\n',
    "server/schedules/backfill.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", manual: false, handler: async () => {} })\n',
  }

  it("reports a manual run of a Schedule with manual: false", async () => {
    expect(await projectCodes(manualScheduleRun, {
      ...schedules,
      "server/api/run.post.ts": 'import { runSchedule } from "vite-hub/schedule"\nexport default defineEventHandler(() => runSchedule("backfill"))\n',
    })).toEqual(["VHUB0022"])
  })

  it("accepts a manual run of a Schedule with cron that does not set manual", async () => {
    expect(await projectCodes(manualScheduleRun, {
      ...schedules,
      "server/api/run.post.ts": 'import { runSchedule } from "vite-hub/schedule"\nexport default defineEventHandler(() => runSchedule("report"))\n',
    })).toEqual([])
  })
})

describe("vitehub/valid-channel", () => {
  it("reports a missing adapter and an adapter without kind", async () => {
    expect(await codes(validChannel, {
      "server/channels/a.ts": 'import { defineChannel } from "vite-hub/channels"\nexport default defineChannel({ on: {} })\n',
      "server/channels/b.ts": 'import { defineChannel } from "vite-hub/channels"\nexport default defineChannel({ adapter: { send: async () => ({}) }, on: { webhook: event => event } })\n',
    })).toEqual(["VHUB0023", "VHUB0023"])
  })

  it("accepts webhook, receive, and chat handlers and chat triggers", async () => {
    expect(await codes(validChannel, {
      "server/channels/a.ts": 'import { defineChannel } from "vite-hub/channels"\nimport { stripe } from "vite-hub/channels/adapters"\nexport default defineChannel({ adapter: stripe(), on: { "invoice.paid": event => event } })\n',
      "server/channels/b.ts": 'import { defineChannel } from "vite-hub/channels"\nimport { teams } from "vite-hub/channels/adapters"\nimport { defineChannelTrigger } from "vite-hub/channels"\nexport default defineChannel({ adapter: teams(), on: { digest: defineChannelTrigger({ invoke: () => new Response(null) }) } })\n',
      "server/channels/slack.ts": 'import { defineChannel } from "vite-hub/channels"\nimport { slack } from "vite-hub/channels/adapters"\nexport default defineChannel({ adapter: slack(), on: { message: () => undefined } })\n',
      "server/channels/c.ts": 'import { defineChannel } from "vite-hub/channels"\nexport default defineChannel({ adapter: { kind: "log", send: async () => ({}) } })\n',
      "server/channels/d.ts": 'import { defineChannel } from "vite-hub/channels"\nexport default defineChannel({ adapter: { kind: "firehose", receive: post => ({ name: "mention", id: post.uri, data: post }) }, on: { mention: event => event } })\n',
      "server/channels/e.ts": 'import { defineChannel } from "vite-hub/channels"\nimport { discord } from "vite-hub/channels/adapters"\nexport default defineChannel({ adapter: discord(), on: { mention: event => event } })\n',
    })).toEqual([])
  })
})

describe("second review regressions", () => {
  it("accepts locally registered Workflows", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      "server/workflows/onboard.ts": workflow,
      "server/api/inline.post.ts": [
        'import { createWorkflow, startWorkflow } from "vite-hub/workflow"',
        'import { runSchedule } from "vite-hub/schedule"',
        'createWorkflow("inline", async () => {})',
        "export default defineEventHandler(async () => {",
        '  await startWorkflow("inline", {})',
        '  await runSchedule("custom")',
        "})",
      ].join("\n"),
    })).toEqual([])
  })

  it("discovers Definitions in a configured Nuxt server directory", async () => {
    expect(await projectCodes(definitionLocation, {
      "nuxt.config.ts": 'export default defineNuxtConfig({ serverDir: "backend" })\n',
      "backend/queues/welcome.ts": queue,
    }, "nuxt")).toEqual([])
  })

  it("does not read a destructured Workflow Run as the steps argument", async () => {
    expect(await projectCodes(workflowStepNames, {
      "server/workflows/onboard/01.create-user.ts": "export default async function () {}\n",
      "server/workflows/onboard/index.ts": [
        'import { defineWorkflow, getWorkflowRun } from "vite-hub/workflow"',
        'export default defineWorkflow({ handler: async ({ payload, steps }) => steps.createUser(payload) })',
        'export async function stepNames(id) { const { steps } = await getWorkflowRun("onboard", id); return steps?.map(step => step.name) }',
      ].join("\n"),
    })).toEqual([])
  })

  it("reads static template literals as names", async () => {
    expect(await codes(validScheduleCron, {
      "server/schedules/a.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: `90 * * * *`, handler: async () => {} })\n',
    })).toEqual(["VHUB0021"])
  })

  it("accepts the tuple form of runSchedule()", async () => {
    const result = await codes(noDestructureNonTuples, {
      "server/api/run.post.ts": 'import { runSchedule } from "vite-hub/schedule"\nexport default defineEventHandler(async () => { const [error, run] = await runSchedule("digest") })\n',
    })
    expect(result).toEqual([])
  })
})

describe("pullfrog review regressions", () => {
  it("accepts the destructured runAgent tuple with a Runtime Context", async () => {
    expect(await codes(noDestructureNonTuples, {
      "server/api/ask.post.ts": 'import { runAgent } from "vite-hub/agent"\nexport default defineEventHandler(async (event) => { const [error, result] = await runAgent(agent, { prompt: "hi" }, { runtimeContext: ctx }); return { error, result } })\n',
    })).toEqual([])
  })

  it("reports colliding and empty step names in a folder Workflow without index.ts", async () => {
    expect(await projectCodes(workflowStepNames, {
      "server/workflows/import/01.read.ts": "export default async function () {}\n",
      "server/workflows/import/02-read.ts": "export default async function () {}\n",
      "server/workflows/import/03-.ts": "export default async function () {}\n",
      "server/workflows/import/04.write.ts": "export default async function () {}\n",
    })).toEqual(["VHUB0020", "VHUB0020", "VHUB0020"])
  })
})

describe("third review regressions", () => {
  it("accepts a Workflow registered with the createWorkflow() object form", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      "server/workflows/onboard.ts": workflow,
      "server/api/inline.post.ts": [
        'import { createWorkflow, startWorkflow } from "vite-hub/workflow"',
        'createWorkflow({ name: "inline", handler: async () => {} })',
        'export default defineEventHandler(async () => { await startWorkflow("inline", {}) })',
      ].join("\n"),
    })).toEqual([])
  })
})

describe("TypeScript parameter properties", () => {
  it("binds a constructor parameter property that shadows a ViteHub import", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      "server/queues/welcome.ts": queue,
      "server/utils/mailer.ts": [
        'import { sendQueue } from "vite-hub/queue"',
        "export class Mailer {",
        '  constructor(private sendQueue: (name: string) => void) { sendQueue("local") }',
        "}",
        'export const send = () => sendQueue("welcome", {})',
      ].join("\n"),
    })).toEqual([])
  })
})

describe("folder Workflow handler steps", () => {
  it("checks only the steps argument of the Workflow handler", async () => {
    expect(await projectCodes(workflowStepNames, {
      "server/workflows/onboard/01.create-user.ts": "export default async function () {}\n",
      "server/workflows/onboard/index.ts": [
        'import { defineWorkflow } from "vite-hub/workflow"',
        "export function stepNames(run) { return run.steps?.map(step => step.name) }",
        "export function count(steps) { return steps.length }",
        "export default defineWorkflow({ handler: async ({ payload, ...ctx }) => { await ctx.steps.createUser(payload); return ctx.steps.sendWelcome() } })",
      ].join("\n"),
    })).toEqual(["VHUB0020"])
  })
})

describe("Workflow payload data named steps", () => {
  it("does not read payload.steps as the step runner", async () => {
    expect(await projectCodes(workflowStepNames, {
      "server/workflows/onboard/01.create-user.ts": "export default async function () {}\n",
      "server/workflows/onboard/index.ts": [
        'import { defineWorkflow } from "vite-hub/workflow"',
        "export default defineWorkflow({ handler: async ({ payload, steps: run }) => { payload.steps.map(x => x); return run.createUser(payload) } })",
      ].join("\n"),
    })).toEqual([])
    expect(await projectCodes(workflowStepNames, {
      "server/workflows/onboard/01.create-user.ts": "export default async function () {}\n",
      "server/workflows/onboard/index.ts": [
        'import { defineWorkflow } from "vite-hub/workflow"',
        "export default defineWorkflow({ handler: async ({ payload, steps: run }) => run.sendWelcome(payload) })",
      ].join("\n"),
    })).toEqual(["VHUB0020"])
  })
})

describe("named Workflow handlers", () => {
  it("checks the steps of a handler passed to defineWorkflow() by name", async () => {
    for (const handler of ["async function onboard(ctx) { await ctx.steps.unknown() }", "const onboard = async ({ steps }) => steps.unknown()"]) {
      expect(await projectCodes(workflowStepNames, {
        "server/workflows/onboard/01.create-user.ts": "export default async function () {}\n",
        "server/workflows/onboard/index.ts": ['import { defineWorkflow } from "vite-hub/workflow"', handler, "export default defineWorkflow({ handler: onboard })"].join("\n"),
      })).toEqual(["VHUB0020"])
    }
  })
})
