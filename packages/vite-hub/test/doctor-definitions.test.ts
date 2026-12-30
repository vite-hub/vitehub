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
  workflowStepFiles,
} from "../src/doctor/rules/definitions.ts"
import { codes, doctorTestTimeout, projectCodes } from "./doctor-helpers.ts"

vi.setConfig({ testTimeout: doctorTestTimeout })

const queue = 'import { defineQueue } from "vite-hub/queue"\nexport default defineQueue({ run: async () => {} })\n'
const workflow = 'import { defineWorkflow } from "vite-hub/workflow"\nexport default defineWorkflow({ run: async () => {} })\n'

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
        'import { useQueue } from "vite-hub/queue"',
        'import { useWorkflow } from "@vite-hub/workflow"',
        "export default async () => {",
        '  await useQueue("welcom-email").send({})',
        '  useQueue("digest").defer({})',
        '  await useWorkflow("onbaord").start({})',
        "}",
      ].join("\n"),
    })).toEqual(["VHUB0013", "VHUB0013", "VHUB0013"])
  })

  it.each(["vue", "react", "svelte"])("reports an Agent name that no Definition has in the %s client", async (framework) => {
    expect(await projectCodes(knownDefinitionNames, {
      "server/agents/support.ts": 'import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({})\n',
      "src/chat.ts": [
        `import { useAgent } from "vite-hub/agent/${framework}"`,
        'export const agents = [useAgent("support"), useAgent("suport")]',
      ].join("\n"),
    })).toEqual(["VHUB0013"])
  })

  it("accepts discovered names, dynamic names, and kinds without files", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      ...definitions,
      "server/api/send.post.ts": [
        'import { useQueue } from "vite-hub/queue"',
        'import { useWorkflow } from "vite-hub/workflow"',
        'import { useChannel } from "vite-hub/channels/server"',
        "export default async (name: string) => {",
        '  await useQueue("welcome-email").send({})',
        "  await useQueue(name).send({})",
        '  await useWorkflow("onboard").start({})',
        '  await useChannel("alerts").send("hi", {})',
        "}",
      ].join("\n"),
    })).toEqual([])
  })

  it("finds Schedules started by code alongside cron Definitions", async () => {
    const files = {
      "server/schedules/daily.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", run() {} })\n',
      "server/schedules/reminder.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ run() {} })\n',
      "server/api/remind.post.ts": 'import { useSchedule } from "vite-hub/schedule"\nexport default () => useSchedule("reminder").start({ at: new Date() })\n',
    }
    expect(await projectCodes(knownDefinitionNames, files)).toEqual([])
    expect(await projectCodes(definitionLocation, files)).toEqual([])
  })

  it("accepts the Workflow name of an Agent defined in the same file", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      ...definitions,
      "scripts/smoke.ts": [
        'import { agentWorkflow, defineAgent } from "vite-hub/agent"',
        'import { useWorkflow } from "vite-hub/workflow"',
        'export const agent = defineAgent({ runtime: agentWorkflow("inline-agent") })',
        'export const run = await useWorkflow("inline-agent").get("run-1")',
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/definition-default-export", () => {
  it("reports discovered files without a default export", async () => {
    expect(await projectCodes(definitionDefaultExport, {
      "server/queues/welcome-email.ts": queue,
      "server/queues/utils.ts": "export function format() {}\n",
      "server/workflows/onboard/index.ts": "export const onboard = 1\n",
    })).toEqual(["VHUB0014", "VHUB0014"])
  })

  it("accepts default exports and re-exports", async () => {
    expect(await projectCodes(definitionDefaultExport, {
      "server/queues/welcome-email.ts": queue,
      "server/queues/digest.ts": 'export { default } from "../utils/digest-queue"\n',
      "server/utils/digest-queue.ts": queue,
      "server/workflows/onboard/index.ts": workflow,
    })).toEqual([])
  })
})

describe("vitehub/definition-location", () => {
  it("reports Definitions outside the discovered locations", async () => {
    expect(await projectCodes(definitionLocation, {
      "server/queues/welcome-email.ts": queue,
      "server/utils/report.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", run: async () => {} })\n',
      "server/utils/digest.ts": queue,
      "server/lib/triage.agent.ts": 'import { defineAgent } from "vite-hub/agent"\nexport default defineAgent({})\n',
    })).toEqual(["VHUB0015", "VHUB0015", "VHUB0015"])
  })

  it("accepts discovered Definitions and shared base Agents", async () => {
    expect(await projectCodes(definitionLocation, {
      "server/queues/welcome-email.ts": queue,
      "server/schedules/report.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", run: async () => {} })\n',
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
        'import { useQueue } from "vite-hub/queue"',
        "export async function send(email: string) {",
        '  await useQueue("welcome-email").send({ payload: { email }, delay: "1m" })',
        '  const queue = useQueue("welcome-email")',
        "  queue.defer({ payload: { email }, idempotencyKey: email })",
        "}",
      ].join("\n"),
    })).toEqual(["VHUB0016", "VHUB0016"])
  })

  it("accepts options as the second argument and a payload field named payload", async () => {
    expect(await codes(queuePayloadOptions, {
      "server/api/a.ts": [
        'import { useQueue } from "vite-hub/queue"',
        "export async function send(email: string) {",
        '  await useQueue("welcome-email").send({ email }, { delay: "1m" })',
        '  await useQueue("audit").send({ payload: { email }, region: "eu" })',
        '  await useQueue("audit").send({ payload: { email } }, { delay: "1s" })',
        "}",
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/no-module-scope-dispatch", () => {
  it("reports dispatch calls at module scope", async () => {
    expect(await codes(noModuleScopeDispatch, {
      "server/plugins/warmup.ts": [
        'import { useQueue } from "vite-hub/queue"',
        'import { useWorkflow } from "vite-hub/workflow"',
        'import { useSandboxTask } from "vite-hub/sandbox/task"',
        'import { useBrowser } from "vite-hub/browser"',
        'await useQueue("warmup").send({})',
        'const queue = useQueue("warmup")',
        "queue.sendBatch([])",
        'useWorkflow("sync").defer({})',
        'await useSandboxTask("warmup").run({})',
        'await useBrowser("warmup").run({})',
      ].join("\n"),
    })).toEqual(["VHUB0017", "VHUB0017", "VHUB0017", "VHUB0017", "VHUB0017"])
  })

  it("accepts dispatch calls in handlers and test files, and a useQueue() client at module scope", async () => {
    expect(await codes(noModuleScopeDispatch, {
      "server/api/a.ts": 'import { useQueue } from "vite-hub/queue"\nexport default defineEventHandler(async () => { await useQueue("warmup").send({}) })\n',
      "server/queues/a.test.ts": 'import { useQueue } from "vite-hub/queue"\nawait useQueue("warmup").send({})\n',
      "server/utils/welcome.ts": 'import { useQueue } from "vite-hub/queue"\nexport const welcome = useQueue("welcome")\n',
      "server/utils/notes.ts": 'import { useSandboxTask } from "vite-hub/sandbox/task"\nexport const notes = useSandboxTask("release-notes")\n',
    })).toEqual([])
  })
})

describe("vitehub/no-destructure-non-tuples", () => {
  it("reports tuple destructuring of values", async () => {
    expect(await codes(noDestructureNonTuples, {
      "server/api/a.ts": [
        'import { useWorkflow } from "vite-hub/workflow"',
        'import { useQueue } from "vite-hub/queue"',
        'import { useSandboxTask } from "vite-hub/sandbox/task"',
        'import { useBrowser } from "vite-hub/browser"',
        "export async function run() {",
        '  const [workflowError, workflow] = useWorkflow("onboard")',
        '  const [error, queue] = useQueue("welcome-email")',
        '  const [awaitedError, awaited] = await useQueue("welcome-email")',
        '  const [taskError, task] = useSandboxTask("resize")',
        '  const [browserError, browser] = useBrowser("page")',
        "  return { workflowError, workflow, error, queue, awaitedError, awaited, taskError, task, browserError, browser }",
        "}",
      ].join("\n"),
    })).toEqual(Array(5).fill("VHUB0018"))
  })

  it("accepts the tuple form of the calls that returned their value before", async () => {
    expect(await codes(noDestructureNonTuples, {
      "server/api/a.ts": [
        'import { listAuthEvents } from "vite-hub/auth/server"',
        'import { useBrowser } from "vite-hub/browser"',
        'import { typesafe } from "vite-hub/gateways"',
        "export async function run() {",
        "  const [eventsError, events] = await listAuthEvents({})",
        '  const [browserError, page] = await useBrowser("page-html").run({})',
        '  const [contentError, html] = await useBrowser().content("https://example.com")',
        '  const [askError, answers] = await typesafe().ask("text", {})',
        "  return { eventsError, events, browserError, page, contentError, html, askError, answers }",
        "}",
      ].join("\n"),
    })).toEqual([])
  })

  it("accepts the tuple form of a Workflow client, a Sandbox Task handle, and runAgent", async () => {
    expect(await codes(noDestructureNonTuples, {
      "server/api/a.ts": [
        'import { useWorkflow } from "vite-hub/workflow"',
        'import { useSandboxTask } from "vite-hub/sandbox/task"',
        'import { runAgent } from "vite-hub/agent"',
        "export async function run(agent, options) {",
        '  const [startError, run] = await useWorkflow("onboard").start({})',
        '  const [taskError, output] = await useSandboxTask("resize").run({})',
        '  const [error, answer] = await runAgent(agent, { prompt: "hi" })',
        '  const [failure, result] = await runAgent(agent, { prompt: "hi" }, { runtimeContext: options.runtimeContext })',
        '  const [unknown, value] = await runAgent(agent, { prompt: "hi" }, options)',
        "  return { startError, run, taskError, output, error, answer, failure, result, unknown, value }",
        "}",
      ].join("\n"),
    })).toEqual([])
  })
})

describe("vitehub/workflow-step-files", () => {
  const index = 'import { defineWorkflow } from "vite-hub/workflow"\nexport default defineWorkflow({ run: async (event, step) => step.do("create user", async () => event.payload) })\n'

  it("reports each numbered step file", async () => {
    expect(await projectCodes(workflowStepFiles, {
      "server/workflows/onboard/01.create-user.ts": "export default async function () {}\n",
      "server/workflows/onboard/02-send-welcome.ts": "export default async function () {}\n",
      "server/workflows/onboard/index.ts": index,
    })).toEqual(["VHUB0020", "VHUB0020"])
  })

  it("accepts a folder Workflow with other files", async () => {
    expect(await projectCodes(workflowStepFiles, {
      "server/workflows/onboard/index.ts": index,
      "server/workflows/onboard/helpers.ts": "export const welcome = 1\n",
      "server/workflows/onboard.ts": index,
    })).toEqual([])
  })
})

describe("vitehub/valid-schedule-cron", () => {
  it("reports out-of-range values, bad steps, and backwards ranges", async () => {
    expect(await codes(validScheduleCron, {
      "server/schedules/a.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "60 8 * * *", run: async () => {} })\n',
      "server/schedules/d.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "*/0 5-2 * 13 *", run: async () => {} })\n',
    })).toEqual(["VHUB0021", "VHUB0021"])
  })

  it("accepts portable cron expressions", async () => {
    expect(await codes(validScheduleCron, {
      "server/schedules/a.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "*/15 0-23 * 1,6 *", run: async () => {} })\n',
      "server/schedules/b.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * 1-5", run: async () => {} })\n',
      "server/schedules/c.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * MON", run: async () => {} })\n',
      "server/schedules/e.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 0 1 * 1", run: async () => {} })\n',
    })).toEqual([])
  })
})

describe("vitehub/manual-schedule-run", () => {
  const schedules = {
    "server/schedules/report.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", run: async () => {} })\n',
    "server/schedules/backfill.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: "0 8 * * *", manual: false, run: async () => {} })\n',
  }

  it("reports a manual run of a Schedule with manual: false", async () => {
    expect(await projectCodes(manualScheduleRun, {
      ...schedules,
      "server/api/run.post.ts": 'import { useSchedule } from "vite-hub/schedule"\nexport default defineEventHandler(() => useSchedule("backfill").run())\n',
    })).toEqual(["VHUB0022"])
  })

  it("accepts a manual run of a Schedule with cron that does not set manual", async () => {
    expect(await projectCodes(manualScheduleRun, {
      ...schedules,
      "server/api/run.post.ts": 'import { useSchedule } from "vite-hub/schedule"\nexport default defineEventHandler(() => useSchedule("report").run())\n',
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
  it("accepts the Workflow name of an inline Agent", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      "server/workflows/onboard.ts": workflow,
      "server/api/inline.post.ts": [
        'import { agentWorkflow, defineAgent } from "vite-hub/agent"',
        'import { useWorkflow } from "vite-hub/workflow"',
        'import { useSchedule } from "vite-hub/schedule"',
        'defineAgent({ runtime: agentWorkflow("inline") })',
        "export default defineEventHandler(async () => {",
        '  await useWorkflow("inline").start({})',
        '  await useSchedule("custom").run()',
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

  it("reads static template literals as names", async () => {
    expect(await codes(validScheduleCron, {
      "server/schedules/a.ts": 'import { defineSchedule } from "vite-hub/schedule"\nexport default defineSchedule({ cron: `90 * * * *`, run: async () => {} })\n',
    })).toEqual(["VHUB0021"])
  })

  it("accepts the tuple form of useSchedule(name).run()", async () => {
    const result = await codes(noDestructureNonTuples, {
      "server/api/run.post.ts": 'import { useSchedule } from "vite-hub/schedule"\nexport default defineEventHandler(async () => { const [error, run] = await useSchedule("digest").run() })\n',
    })
    expect(result).toEqual([])
  })
})

describe("TypeScript parameter properties", () => {
  it("binds a constructor parameter property that shadows a ViteHub import", async () => {
    expect(await projectCodes(knownDefinitionNames, {
      "server/queues/welcome.ts": queue,
      "server/utils/mailer.ts": [
        'import { useQueue } from "vite-hub/queue"',
        "export class Mailer {",
        '  constructor(private useQueue: (name: string) => void) { useQueue("local") }',
        "}",
        'export const send = () => useQueue("welcome").send({})',
      ].join("\n"),
    })).toEqual([])
  })
})
