import { createRule } from "vite-doctor/extension"
import type { DoctorRule } from "vite-doctor/extension"

import { callArguments, defaultExport, enclosingFunction, isExport, isIdentifier, isNodeType, isTestFile, objectProperties, objectValue, propertyName, resolver, semanticParent, stringValue, unwrap, walkScript } from "../ast.ts"
import type { AstNode, Resolver, ViteHubReference } from "../ast.ts"
import { diagnostics } from "../diagnostics.ts"
import { discoveredDefinition, viteHubInventory } from "../inventory.ts"
import type { DefinitionKind } from "../inventory.ts"

type NamedCall = { modules: readonly string[], names: readonly string[], kind: DefinitionKind, label: string }

const namedCalls: readonly NamedCall[] = [
  { modules: ["queue"], names: ["useQueue"], kind: "queue", label: "Queue" },
  { modules: ["workflow"], names: ["useWorkflow"], kind: "workflow", label: "Workflow" },
  { modules: ["database"], names: ["useDatabase"], kind: "database", label: "Database" },
  { modules: ["channels", "channels/server"], names: ["useChannel"], kind: "channel", label: "Channel" },
  { modules: ["browser"], names: ["runBrowser"], kind: "browser", label: "Browser" },
  { modules: ["sandbox/task"], names: ["runSandboxTask"], kind: "sandboxTask", label: "Sandbox Task" },
  { modules: ["schedule"], names: ["runSchedule"], kind: "schedule", label: "Schedule" },
  { modules: ["connections", "connections/server"], names: ["useConnection"], kind: "connection", label: "Connection" },
  { modules: ["agent/vue"], names: ["useAgent"], kind: "agent", label: "Agent" },
]

function namedCall(reference: ViteHubReference | undefined): NamedCall | undefined {
  return namedCalls.find(entry => isExport(reference, entry.modules, entry.names))
}

function quoteList(names: readonly string[]): string {
  const shown = names.slice(0, 8).map(name => `\`${name}\``).join(", ")
  return names.length > 8 ? `${shown}, and ${names.length - 8} more` : shown
}

export const knownDefinitionNames: DoctorRule = createRule({
  meta: {
    id: "vitehub/known-definition-names",
    title: "Use the name of a discovered Definition",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    const { definitions } = viteHubInventory(ctx)
    const localWorkflows = new Set<string>()
    walkScript(ctx.file.scriptAst, (node) => {
      if (!isNodeType(node, "CallExpression")) return
      const callee = r.callee(node)
      if (!isExport(callee, ["agent"], "agentWorkflow")) return
      const first = callArguments(node)[0]
      const name = stringValue(first) ?? stringValue(objectValue(first, "name"))
      if (name) localWorkflows.add(name)
    })
    return {
      CallExpression(node) {
        const reference = r.callee(node)
        const entry = namedCall(reference)
        if (!reference || !entry) return
        const discovered = definitions[entry.kind]
        if (!discovered?.length) return
        const known = [...discovered.map(definition => definition.name), ...entry.kind === "workflow" ? localWorkflows : []]
        const argument = callArguments(node)[0]
        const name = stringValue(argument)
        if (name === undefined) return
        const base = entry.kind === "connection" ? name.split(":")[0] ?? name : name
        if (known.includes(base) || entry.kind === "database" && name === "default") return
        ctx.report(diagnostics.VHUB0013({
          why: `\`${reference.name}("${name}")\` names a ${entry.label} that ViteHub does not discover. The call fails when it runs. Known ${entry.label} names: ${quoteList(known)}.`,
          fix: `Use the name of a discovered ${entry.label}, or add the ${entry.label} Definition file for \`${name}\`.`,
        }), { range: ctx.range(argument) })
      },
    }
  },
})

const defaultExportKinds = new Set<DefinitionKind>(["agent", "browser", "connection", "queue", "realtime", "sandboxTask", "schedule", "workflow"])

export const definitionDefaultExport: DoctorRule = createRule({
  meta: {
    id: "vitehub/definition-default-export",
    title: "Default-export each discovered Definition",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    if (ctx.file.relativePath.endsWith(".d.ts")) return
    const discovered = discoveredDefinition(ctx)
    if (!(discovered && defaultExportKinds.has(discovered.kind))) return
    return {
      Program() {
        if (defaultExport(ctx)) return
        ctx.report(diagnostics.VHUB0014({
          why: `ViteHub discovers \`${ctx.file.relativePath}\` as the \`${discovered?.name}\` ${discovered?.kind} Definition, but the file has no default export. The Definition fails when it is used.`,
          fix: "Default-export the Definition, for example `export default defineQueue(...)`. Move helper modules out of the discovered directory, for example to `server/utils/`.",
        }))
      },
    }
  },
})

type Factory = { module: string, name: string, kind: DefinitionKind }

const definitionFactories: readonly Factory[] = [
  { module: "queue", name: "defineQueue", kind: "queue" },
  { module: "workflow", name: "defineWorkflow", kind: "workflow" },
  { module: "schedule", name: "defineSchedule", kind: "schedule" },
  { module: "browser", name: "defineBrowser", kind: "browser" },
  { module: "realtime", name: "defineRealtime", kind: "realtime" },
  { module: "channels", name: "defineChannel", kind: "channel" },
  { module: "agent", name: "defineAgent", kind: "agent" },
  { module: "connections", name: "defineConnection", kind: "connection" },
  { module: "sandbox/task", name: "defineSandboxTask", kind: "sandboxTask" },
]

const agentDefinitionPath = /(?:^|\/)agents\/|\.agent\.[cm]?[jt]s$/

export const definitionLocation: DoctorRule = createRule({
  meta: {
    id: "vitehub/definition-location",
    title: "Put each Definition where ViteHub discovers it",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    if (isTestFile(ctx.file.relativePath)) return
    const r = resolver(ctx)
    const { definitions } = viteHubInventory(ctx)
    return {
      Program() {
        const exported = defaultExport(ctx)
        const value = unwrap(exported?.value)
        if (!exported || !isNodeType(value, "CallExpression")) return
        const reference = r.callee(value)
        const factory = definitionFactories.find(entry => isExport(reference, [entry.module], entry.name))
        if (!factory) return
        const files = definitions[factory.kind]
        if (!files || files.some(definition => definition.file === ctx.file.relativePath)) return
        const module = ctx.file.relativePath.replace(/\.(?:c|m)?[jt]sx?$/, "")
        if (files.some(definition => definition.imports?.some(target => target === module || target === module.replace(/\/index$/, "")))) return
        if (factory.kind === "agent" && !agentDefinitionPath.test(ctx.file.relativePath)) return
        ctx.report(diagnostics.VHUB0015({
          why: `\`${ctx.file.relativePath}\` default-exports \`${factory.name}()\`, but ViteHub does not discover this file. The Definition is never registered, so calls to it fail and it never runs.`,
          fix: `Move the file to the directory or file suffix that ViteHub scans for ${factory.kind} Definitions. The Definitions and discovery reference lists each convention.`,
        }), { range: ctx.range(exported.node) })
      },
    }
  },
})

const queueOptionKeys = new Set(["contentType", "delay", "idempotencyKey", "retention"])

function isQueueHandle(r: Resolver, node: unknown): boolean {
  const target = unwrap(node)
  if (isNodeType(target, "CallExpression")) return isExport(r.callee(target), ["queue"], "useQueue")
  const binding = r.binding(target)
  return Boolean(binding && !binding.origin && isNodeType(binding.declaration, "VariableDeclarator") && isIdentifier(binding.declaration.id) && isQueueHandle(r, binding.init))
}

function queueHandleMethod(r: Resolver, node: { callee: unknown }, methods: ReadonlySet<string>): string | undefined {
  const callee = unwrap(node.callee)
  if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property) || !methods.has(callee.property.name)) return
  return isQueueHandle(r, callee.object) ? callee.property.name : undefined
}

const queueEnqueueMethods: ReadonlySet<string> = new Set(["defer", "send"])

export const queuePayloadOptions: DoctorRule = createRule({
  meta: {
    id: "vitehub/queue-payload-options",
    title: "Pass Queue options as the second argument",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (!queueHandleMethod(r, node, queueEnqueueMethods)) return
        const args = callArguments(node)
        if (args.length !== 1 || !objectValue(args[0], "payload")) return
        const options = objectProperties(args[0]).map(property => propertyName(property)).filter(key => key !== undefined && queueOptionKeys.has(key))
        if (!options.length) return
        ctx.report(diagnostics.VHUB0016({
          why: `This call sends \`{ payload, ${options.join(", ")} }\` as the job payload. ViteHub does not read enqueue options from the payload, so \`${options.join("`, `")}\` has no effect.`,
          fix: "Pass the payload and the options as separate arguments: `useQueue(name).send(payload, { delay })`.",
        }), { range: ctx.range(args[0]) })
      },
    }
  },
})

const workflowDispatchMethods = new Set(["defer", "start", "startBatch"])

const queueDispatchMethods: ReadonlySet<string> = new Set(["defer", "send", "sendBatch"])

const dispatchCalls: readonly { modules: readonly string[], names: readonly string[] }[] = [
  { modules: ["sandbox/task"], names: ["runSandboxTask"] },
  { modules: ["browser"], names: ["runBrowser"] },
]

export const noModuleScopeDispatch: DoctorRule = createRule({
  meta: {
    id: "vitehub/no-module-scope-dispatch",
    title: "Dispatch jobs inside a request",
    category: "correctness",
    severity: "warn",
    requires: { script: true },
  },
  create(ctx) {
    if (isTestFile(ctx.file.relativePath)) return
    const r = resolver(ctx)
    const report = (node: unknown, name: string) => ctx.report(diagnostics.VHUB0017({
      why: `\`${name}()\` runs once when the module loads, outside a request. ViteHub reads the host binding and \`waitUntil\` from the active request, so the call can fail or be dropped on Cloudflare and Vercel.`,
      fix: `Call \`${name}()\` inside a route handler, Queue, Workflow, or Schedule handler.`,
    }), { range: ctx.range(node) })
    return {
      CallExpression(node) {
        if (enclosingFunction(node)) return
        const reference = r.callee(node)
        if (reference && dispatchCalls.some(entry => isExport(reference, entry.modules, entry.names))) return report(node, reference.name)
        const queueMethod = queueHandleMethod(r, node, queueDispatchMethods)
        if (queueMethod) return report(node, `useQueue().${queueMethod}`)
        const callee = unwrap(node.callee)
        if (!isNodeType(callee, "MemberExpression") || callee.computed === true || !isIdentifier(callee.property) || !workflowDispatchMethods.has(callee.property.name)) return
        const client = unwrap(callee.object)
        if (isNodeType(client, "CallExpression") && isExport(r.callee(client), ["workflow"], "useWorkflow")) report(node, `useWorkflow().${callee.property.name}`)
      },
    }
  },
})

function nonTupleResult(r: Resolver, call: unknown): { why: string, fix: string } | undefined {
  const reference = r.callee(call)
  if (!reference) return
  if (isExport(reference, ["workflow"], "useWorkflow")) {
    return {
      why: "`useWorkflow()` returns a Workflow client, not an `[error, value]` tuple, so this destructuring throws.",
      fix: "Assign the client: `const workflow = useWorkflow(...)`. Then destructure the result of `workflow.start()`.",
    }
  }
  if (isExport(reference, ["queue"], "useQueue")) {
    return {
      why: "`useQueue()` returns a Queue handle, not an `[error, value]` tuple, so this destructuring throws.",
      fix: "Assign the handle: `const queue = useQueue(...)`. Then destructure the result of `queue.send()`.",
    }
  }
}

function arrayPatternTarget(value: unknown): AstNode | undefined {
  const { parent, child } = semanticParent(value)
  if (isNodeType(parent, "VariableDeclarator") && parent.init === child && isNodeType(parent.id, "ArrayPattern")) return parent.id
  if (isNodeType(parent, "AssignmentExpression") && parent.right === child && isNodeType(parent.left, "ArrayPattern")) return parent.left
}

export const noDestructureNonTuples: DoctorRule = createRule({
  meta: {
    id: "vitehub/no-destructure-non-tuples",
    title: "Do not destructure results that are not tuples",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    function check(call: unknown, value: unknown): void {
      const result = nonTupleResult(r, unwrap(call))
      const pattern = result && arrayPatternTarget(value)
      if (!result || !pattern) return
      ctx.report(diagnostics.VHUB0018(result), { range: ctx.range(pattern) })
    }
    return {
      AwaitExpression(node) {
        check(node.argument, node)
      },
      CallExpression(node) {
        check(node, node)
      },
    }
  },
})

export const workflowStepFiles: DoctorRule = createRule({
  meta: {
    id: "vitehub/workflow-step-files",
    title: "Replace numbered Workflow step files with step.do()",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const folder = viteHubInventory(ctx).workflowStepFiles?.find(entry => entry.files.includes(ctx.file.relativePath))
    if (!folder) return
    return {
      Program() {
        ctx.report(diagnostics.VHUB0020({
          why: `\`${ctx.file.relativePath}\` is a numbered step file of the \`${folder.name}\` Workflow. ViteHub no longer runs step files, and discovery stops with \`WORKFLOW_STEP_FILES_REMOVED\`.`,
          fix: `Move the code into \`step.do("name", fn)\` in the \`run(event, step)\` function of \`server/workflows/${folder.name}/index.ts\`, then delete the file. For example, \`await step.do("create user", async () => createUser(event.payload))\`.`,
        }))
      },
    }
  },
})

const cronFields = [
  { label: "minute", min: 0, max: 59 },
  { label: "hour", min: 0, max: 23 },
  { label: "day of month", min: 1, max: 31 },
  { label: "month", min: 1, max: 12 },
  { label: "day of week", min: 0, max: 7 },
] as const

function cronProblems(cron: string): string[] {
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) return []
  const problems: string[] = []
  fields.forEach((field, index) => {
    const spec = cronFields[index]
    if (!spec) return
    if (!/^[*,/\-0-9]+$/.test(field)) return
    for (const part of field.split(",")) {
      const [range, step] = part.split("/")
      if (step !== undefined && !(/^\d+$/.test(step) && Number(step) > 0)) problems.push(`the ${spec.label} step \`/${step}\` is not a positive number`)
      if (range === undefined || range === "*") continue
      const bounds = range.split("-")
      const numbers = bounds.map(Number)
      if (bounds.length > 2 || bounds.some(bound => !/^\d+$/.test(bound))) {
        problems.push(`the ${spec.label} field \`${field}\` is not valid`)
        continue
      }
      for (const value of numbers) {
        if (value < spec.min || value > spec.max) problems.push(`${value} is outside the ${spec.label} range ${spec.min}-${spec.max}`)
      }
      if (numbers.length === 2 && (numbers[0] ?? 0) > (numbers[1] ?? 0)) problems.push(`the ${spec.label} range \`${range}\` runs backwards`)
    }
  })
  return problems
}

export const validScheduleCron: DoctorRule = createRule({
  meta: {
    id: "vitehub/valid-schedule-cron",
    title: "Use a valid portable cron expression",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (!isExport(r.callee(node), ["schedule"], "defineSchedule")) return
        const [first] = callArguments(node)
        const cronNode = objectValue(first, "cron")
        const cron = stringValue(cronNode)
        if (cron === undefined) return
        const problems = cronProblems(cron)
        if (!problems.length) return
        ctx.report(diagnostics.VHUB0021({
          why: `The cron \`${cron}\` is not portable: ${problems.join("; ")}.`,
          fix: "Use five numeric fields in UTC, such as `0 8 * * 1` for 08:00 every Monday. Set only one of the day of month and the day of week.",
        }), { range: ctx.range(cronNode) })
      },
    }
  },
})

export const manualScheduleRun: DoctorRule = createRule({
  meta: {
    id: "vitehub/manual-schedule-run",
    title: "Run by name only Schedules that allow manual runs",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    const schedules = viteHubInventory(ctx).definitions.schedule
    if (!schedules?.length) return
    return {
      CallExpression(node) {
        if (!isExport(r.callee(node), ["schedule"], "runSchedule")) return
        const argument = callArguments(node)[0]
        const name = stringValue(argument)
        const schedule = schedules.find(definition => definition.name === name)
        if (!schedule || schedule.manual !== false) return
        ctx.report(diagnostics.VHUB0022({
          why: `\`runSchedule("${schedule.name}")\` runs a Schedule that sets \`manual: false\`. It throws \`SCHEDULE_MANUAL_RUN_DISABLED\` when it runs.`,
          fix: `Remove \`manual: false\` from \`defineSchedule()\` in \`${schedule.file}\`, or do not call \`runSchedule("${schedule.name}")\`.`,
        }), { range: ctx.range(argument) })
      },
    }
  },
})

const chatAdapterNames = ["channelAdapter", "discord", "forgejo", "github", "gitlab", "gmail", "slack", "teams", "telegram", "webChat"]

export const validChannel: DoctorRule = createRule({
  meta: {
    id: "vitehub/valid-channel",
    title: "Give each Channel an adapter that fits its targets",
    category: "correctness",
    severity: "error",
    requires: { script: true },
  },
  create(ctx) {
    const r = resolver(ctx)
    return {
      CallExpression(node) {
        if (!isExport(r.callee(node), ["channels"], "defineChannel")) return
        const definition = unwrap(callArguments(node)[0])
        if (!isNodeType(definition, "ObjectExpression") || objectProperties(definition).some(property => property.type === "SpreadElement")) return
        const fail = (target: unknown, why: string, fix: string) => ctx.report(diagnostics.VHUB0023({ why, fix }), { range: ctx.range(target) })
        const adapter = unwrap(objectValue(definition, "adapter"))
        if (!adapter) {
          fail(definition, "`defineChannel()` has no `adapter`. It throws `CHANNELS_C0007` when it loads, and `send()` returns that error.", "Add an adapter, such as `stripe()`, `webhook()`, or `slack()` from `vite-hub/channels/adapters`, or `{ kind, send }`.")
          return
        }
        if (isNodeType(adapter, "ObjectExpression") && !objectValue(adapter, "kind") && !objectProperties(adapter).some(property => property.type === "SpreadElement")) {
          fail(adapter, "The adapter has no `kind`. `defineChannel()` throws `CHANNELS_C0007` when it loads.", "Add `kind`, the name of the platform, such as `kind: 'alerts'`.")
        }
        const chatAdapter = isNodeType(adapter, "CallExpression") && chatAdapterNames.some(name => isExport(r.callee(adapter), ["channels/adapters", "agent/channels"], name))
        if (!chatAdapter && !isNodeType(adapter, "ObjectExpression")) return
        const on = unwrap(objectValue(definition, "on"))
        if (!isNodeType(on, "ObjectExpression")) return
        for (const property of objectProperties(on)) {
          if (property.type === "SpreadElement") continue
          const value = unwrap(property.value)
          if (!isNodeType(value, "ArrowFunctionExpression") && !isNodeType(value, "FunctionExpression")) continue
          fail(property, `The \`on\` handler \`${propertyName(property) ?? "?"}\` needs an adapter that receives webhooks. \`defineChannel()\` throws \`CHANNELS_C0010\` when it loads.`, "Use `webhook()` or `stripe()` as the adapter, or `defineChannelTrigger()` for a chat Channel. Chat messages go to the Agent that lists the Channel.")
        }
      },
    }
  },
})

export const rules: DoctorRule[] = [
  knownDefinitionNames,
  definitionDefaultExport,
  definitionLocation,
  queuePayloadOptions,
  noModuleScopeDispatch,
  noDestructureNonTuples,
  workflowStepFiles,
  validScheduleCron,
  manualScheduleRun,
  validChannel,
]
