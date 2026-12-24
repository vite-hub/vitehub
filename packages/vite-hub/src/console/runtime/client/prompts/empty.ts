import { agentPrompt, agentPromptProblems } from "@vite-hub/ui"

import { consoleDocsBase } from "../../sections"

interface ConsoleAsk {
  docs: string
  task: string
}

const ask = (task: string, page: string): ConsoleAsk => ({ docs: `${consoleDocsBase}/${page}`, task })

export const consoleEmptyAsks = {
  agents: ask("Add a local greeting Agent to this app without a model key.", "getting-started/first-agent#enable-agents"),
  logs: ask("Enable ViteHub Logs in this app.", "logs/configure#turn-on-logs"),
  analytics: ask("Record a custom event with ViteHub Analytics in this app.", "analytics/get-started"),
  webhooks: ask("Add a webhook to this app.", "webhooks/get-started#define-the-webhook"),
  skills: ask("Bundle a skill with one of this app’s agents.", "agents/capabilities/skills#bundle-skills-with-one-agent"),
  channels: ask("Connect a channel to an agent in this app.", "channels/agent-channels#add-a-channel"),
  singletons: ask("Add a Content singleton to this app.", "content/configure#singletons-and-data-files"),
  env: ask("Declare a server environment variable in this app.", "env/get-started#declare-the-value"),
} satisfies Record<string, ConsoleAsk>

export type ConsoleEmptyState = keyof typeof consoleEmptyAsks

const definitionAsks: Partial<Record<string, ConsoleAsk>> = {
  queues: ask("Add a ViteHub Queue to this app.", "queue/get-started#define-the-job"),
  "rate-limits": ask("Protect a route with ViteHub Rate Limit.", "rate-limit/get-started#protect-one-route"),
  workflows: ask("Add a durable ViteHub Workflow to this app.", "workflow/get-started#define-the-workflow"),
  workspaces: ask("Add a ViteHub Workspace to this app.", "workspace/get-started#define-the-workspace"),
  schedules: ask("Schedule a job in this app with ViteHub.", "schedule/get-started#write-the-schedule"),
  "sandbox-tasks": ask("Add a ViteHub Sandbox Task to this app.", "sandbox/tasks#define-a-task"),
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
      ? "Run `vitehub login` and show me the approval code."
      : "Ask for my Console URL, run `vitehub login --console <url>` and show me the approval code.",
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
  return agentPrompt({ task: "Ask me for the project ID, stage and Console URL from the manual command, then pull the values into this app’s `.env.<stage>`.", docs: pullDocs })
}

export function consoleEnvPushPrompt(command: string): string {
  const prompt = agentPrompt({ task: `Confirm the deployment stage with me, then run \`${command}\` for that stage.`, docs: pushDocs })
  if (!agentPromptProblems(prompt).length) return prompt
  return agentPrompt({ task: "Ask for the Env push command and confirm the stage before setting only the listed names.", docs: pushDocs })
}

export function consoleUpdatePrompt(): string {
  return agentPrompt({ task: "Run `vitehub update` and deploy this app.", docs: updateDocs })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleEmptyPrompt: (Object.keys(consoleEmptyAsks) as ConsoleEmptyState[]).map(state => [state]) satisfies Parameters<typeof consoleEmptyPrompt>[],
  consoleDefinitionsPrompt: consoleDefinitionSections.map(section => [section]) satisfies Parameters<typeof consoleDefinitionsPrompt>[],
  consoleLoginPrompt: [[hostedConsoleOrigin], ["https://console.example.com"]] satisfies Parameters<typeof consoleLoginPrompt>[],
  consoleEnvPullPrompt: [[]] satisfies Parameters<typeof consoleEnvPullPrompt>[],
  consoleEnvPushPrompt: [["vitehub env push --host cloudflare --stage <stage> --only APP_KEY"], [`vitehub env push --host vercel --stage <stage> ${"--only APP_KEY ".repeat(20)}`]] satisfies Parameters<typeof consoleEnvPushPrompt>[],
  consoleUpdatePrompt: [[]] satisfies Parameters<typeof consoleUpdatePrompt>[],
}
