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
  workflows: ask("Add a ViteHub Workflow to this app: create `server/workflows/<name>/index.ts` and one numbered file for each step.", "workflows/get-started#define-the-workflow-steps"),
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

export function consoleEnvPullCommand(stage: string): string {
  return stage === "production" ? "vitehub env pull --from console" : `vitehub env pull --from console --stage ${stage}`
}

export function consoleEnvPullPrompt(stage: string): string {
  const prompt = agentPrompt({ task: `Write the ${stage} env values of this app from my ViteHub Console to \`.env.${stage}\` with \`${consoleEnvPullCommand(stage)}\`.`, docs: pullDocs })
  if (!agentPromptProblems(prompt).length) return prompt
  return agentPrompt({ task: "Write the env values of this app from my ViteHub Console to `.env.<stage>` with `vitehub env pull --from console --stage <stage>`.", docs: pullDocs })
}

export function consoleEnvPushPrompt(command: string): string {
  return agentPrompt({ task: `Set the missing env values of this app on its host with \`${command}\`, then deploy it again with \`vitehub deploy\`.`, docs: pushDocs })
}

export function consoleUpdatePrompt(): string {
  return agentPrompt({ task: "Update the ViteHub packages of this app with `vitehub update`, then deploy it.", docs: updateDocs })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleEmptyPrompt: (Object.keys(consoleEmptyAsks) as ConsoleEmptyState[]).map(state => [state]) satisfies Parameters<typeof consoleEmptyPrompt>[],
  consoleDefinitionsPrompt: consoleDefinitionSections.map(section => [section]) satisfies Parameters<typeof consoleDefinitionsPrompt>[],
  consoleLoginPrompt: [[hostedConsoleOrigin], ["https://console.example.com"]] satisfies Parameters<typeof consoleLoginPrompt>[],
  consoleEnvPullPrompt: [["production"], ["preview"], ["a stage name that is far too long to fit in one prompt ".repeat(6)]] satisfies Parameters<typeof consoleEnvPullPrompt>[],
  consoleEnvPushPrompt: [["vitehub env push --host cloudflare"], ["vitehub env push"]] satisfies Parameters<typeof consoleEnvPushPrompt>[],
  consoleUpdatePrompt: [[]] satisfies Parameters<typeof consoleUpdatePrompt>[],
}
