import { agentPrompt, agentPromptProblems } from "@vite-hub/ui"

import { consoleDocsBase } from "../../sections"

interface ConsoleAsk {
  docs: string
  task: string
}

const ask = (task: string, page: string): ConsoleAsk => ({ docs: `${consoleDocsBase}/${page}`, task })

export const consoleEmptyAsks = {
  logs: ask("Turn on ViteHub Logs in this app: set `logs: true` to capture events in development, or set `logs.source` to a server module that reads its log backend.", "logs/configure#turn-on-logs"),
  webhooks: ask("Add a webhook to this app: create `server/webhooks/<name>.ts` that default-exports `defineWebhook({ url, secret })`.", "webhooks/get-started#define-the-webhook"),
  skills: ask("Bundle a Skill with an Agent of this app: make the Agent a folder with an `agent.ts` entry, and put `skills/<name>/SKILL.md` next to it.", "agents/capabilities/skills#bundle-skills-with-one-agent"),
  channels: ask("Add a Channel, such as Slack or Telegram, to an Agent of this app.", "agents/channels#add-a-channel"),
  singletons: ask("Add a singleton to the Content of this app, such as `settings: singleton({ path: 'settings.json', fields })` in `server/content.ts`.", "content/configure#singletons-and-data-files"),
  env: ask("Declare a Server Env value in this app under `env.server` in its ViteHub config.", "env/get-started#declare-the-value"),
} satisfies Record<string, ConsoleAsk>

export type ConsoleEmptyState = keyof typeof consoleEmptyAsks

const definitionAsks: Partial<Record<string, ConsoleAsk>> = {
  queues: ask("Add a ViteHub Queue to this app: create `server/queues/<name>.ts` that default-exports `defineQueue()`.", "queue/get-started#define-the-job"),
  "rate-limits": ask("Protect a route of this app with `requireRateLimit()` from ViteHub Rate Limit.", "rate-limit/get-started#protect-one-route"),
  workflows: ask("Add a ViteHub Workflow to this app: create `server/workflows/<name>.ts` that exports `defineWorkflow({ async run(event, step) { ... } })`, with each durable part in `step.do(name, fn)`.", "workflows/get-started#define-the-workflow"),
  workspaces: ask("Add a ViteHub Workspace to this app: create `server/workspaces/<name>.ts` that default-exports `defineWorkspace()`.", "workspace/get-started#define-the-workspace"),
  schedules: ask("Add a ViteHub Schedule to this app: create `server/schedules/<name>.ts` that default-exports `defineSchedule({ cron, handler })`.", "schedule/get-started#write-the-schedule"),
  "sandbox-tasks": ask("Add a ViteHub Sandbox Task to this app: create the package project `server/sandbox-tasks/<name>`.", "sandbox/get-started#create-the-package-project"),
}

export const consoleDefinitionSections = Object.keys(definitionAsks)

const hostedConsoleOrigin = "https://console.vitehub.dev"
const loginDocs = `${consoleDocsBase}/cli/project#sign-in-to-a-console`
const pullDocs = `${consoleDocsBase}/cli/project#pull-env-values-from-a-console`
const pushDocs = `${consoleDocsBase}/cli/primitives#check-and-push-host-env`
const updateDocs = `${consoleDocsBase}/cli/project#update-vitehub-packages`

export function consoleEmptyPrompt(state: ConsoleEmptyState): string {
  return agentPrompt(consoleEmptyAsks[state])
}

export function consoleEmptyDocs(state: ConsoleEmptyState): string {
  return consoleEmptyAsks[state].docs
}

export function consoleDefinitionsPrompt(section: string): string | undefined {
  const entry = definitionAsks[section]
  return entry && agentPrompt(entry)
}

export function consoleDefinitionsDocs(section: string): string | undefined {
  return definitionAsks[section]?.docs
}

export function consoleLoginCommand(origin: string): string {
  return origin === hostedConsoleOrigin ? "vitehub login" : `vitehub login --console ${origin}`
}

export function consoleLoginPrompt(origin: string): string {
  return agentPrompt({
    task: origin === hostedConsoleOrigin
      ? "Run `vitehub login` to sign the ViteHub CLI in to my ViteHub Console, and show me the code it prints so I can approve it."
      : "Ask me for the URL of my ViteHub Console, run `vitehub login --console <url>` with it, and show me the code it prints so I can approve it.",
    docs: loginDocs,
  })
}

function shellArgument(value: string): string {
  return /^[\w:/.-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
}

export function consoleEnvPullCommand(project: string, stage: string, origin: string): string {
  return `vitehub env pull --from console --project=${shellArgument(project)} --stage=${shellArgument(stage)} --console=${shellArgument(origin)}`
}

export function consoleEnvPullPrompt(): string {
  return agentPrompt({ task: "Ask me for the project ID, stage and Console URL from the manual command, then run `vitehub env pull --from console --project <id> --stage <stage> --console <url>` in the app folder to write `.env.<stage>`.", docs: pullDocs })
}

export function consoleEnvPushPrompt(command: string): string {
  const prompt = agentPrompt({ task: `Confirm the inspected app's deployment stage with me, then run \`${command}\` with that stage to set only the missing env values.`, docs: pushDocs })
  if (!agentPromptProblems(prompt).length) return prompt
  return agentPrompt({ task: "Ask me for the scoped Env push command and confirm the inspected app's deployment stage before running it with that stage and only the listed missing names.", docs: pushDocs })
}

export function consoleUpdatePrompt(): string {
  return agentPrompt({ task: "Update the ViteHub packages of this app with `vitehub update`, then deploy it.", docs: updateDocs })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleEmptyPrompt: (Object.keys(consoleEmptyAsks) as ConsoleEmptyState[]).map(state => [state]) satisfies Parameters<typeof consoleEmptyPrompt>[],
  consoleDefinitionsPrompt: consoleDefinitionSections.map(section => [section]) satisfies Parameters<typeof consoleDefinitionsPrompt>[],
  consoleLoginPrompt: [[hostedConsoleOrigin], ["https://console.example.com"]] satisfies Parameters<typeof consoleLoginPrompt>[],
  consoleEnvPullPrompt: [[]] satisfies Parameters<typeof consoleEnvPullPrompt>[],
  consoleEnvPushPrompt: [["vitehub env push --host cloudflare --stage <stage> --only APP_KEY"], [`vitehub env push --host vercel --stage <stage> ${"--only APP_KEY ".repeat(20)}`]] satisfies Parameters<typeof consoleEnvPushPrompt>[],
  consoleUpdatePrompt: [[]] satisfies Parameters<typeof consoleUpdatePrompt>[],
}
