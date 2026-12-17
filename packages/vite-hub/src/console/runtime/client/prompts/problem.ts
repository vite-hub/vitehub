import { agentPrompt, agentPromptDocsBase, agentPromptProblems } from "@vite-hub/ui"

import type { ConsoleDocumentHint } from "../../definitions"
import type { ConsoleDiagnosticCode } from "../../diagnostics"
import { consoleDiagnostic, isConsoleDiagnosticCode } from "../../diagnostics"
import type { ConsoleProblem } from "../problem"
import type { ConsoleProjectProblem } from "../project-link"
import { consoleKeyPrompt, consoleLinkDocs } from "./connect"

const loopbackDocs = "https://vitehub.dev/docs/console/development#share-a-development-server"
const keyTask = (code: string, operation: "set" | "replace") => `Fix \`${code}\` in this app: ${operation} the \`VITEHUB_CONSOLE_KEY_<NAME>\` value on its host with the public key shown in its Console link, then restart or redeploy the app.`

const appTasks: Partial<Record<ConsoleDiagnosticCode, string>> = {
  CONSOLE_DEVELOPMENT_ONLY: "Fix `CONSOLE_DEVELOPMENT_ONLY` by enabling `console: true` and redeploying.",
  CONSOLE_ACCESS_NOT_CONFIGURED: "Fix `CONSOLE_ACCESS_NOT_CONFIGURED` by rebuilding with the ViteHub plugin and redeploying.",
  CONSOLE_SIGNATURE_ORIGIN: "Fix `CONSOLE_SIGNATURE_ORIGIN` by setting the correct public origin (`publicUrl` on Node) and redeploying.",
  CONSOLE_SIGNATURE_INVALID: keyTask("CONSOLE_SIGNATURE_INVALID", "replace"),
  CONSOLE_KEY_UNKNOWN: keyTask("CONSOLE_KEY_UNKNOWN", "set"),
  CONSOLE_KEY_NOT_CONFIGURED: keyTask("CONSOLE_KEY_NOT_CONFIGURED", "set"),
  CONSOLE_KEY_MALFORMED: keyTask("CONSOLE_KEY_MALFORMED", "replace"),
  CONSOLE_LOOPBACK_ONLY: "Fix `CONSOLE_LOOPBACK_ONLY`: use the ViteHub CLI on the dev server's machine or, for remote access, remove `console.auth` if set, configure a `VITEHUB_CONSOLE_KEY_<NAME>` public key, and use signed calls.",
}

const unknownOperationTask = "Fix `WHOCALLS_UNKNOWN_OPERATION` by turning on the ViteHub feature that serves this operation and redeploying."

const linkCodes = new Set<string>(["CONSOLE_DEVELOPMENT_ONLY", "CONSOLE_SIGNATURE_INVALID", "CONSOLE_KEY_UNKNOWN", "CONSOLE_KEY_NOT_CONFIGURED", "CONSOLE_KEY_MALFORMED"])

export const consolePromptCodes = Object.keys(appTasks) as ConsoleDiagnosticCode[]

function checked(prompt: string): string | undefined {
  return agentPromptProblems(prompt).length ? undefined : prompt
}

export interface ConsoleFix {
  code?: unknown
  fix?: unknown
  docs?: unknown
}

const text = (value: unknown): string | undefined => typeof value === "string" && value.trim() ? value.trim() : undefined

export function consoleFixPrompt(diagnostic: ConsoleFix): string | undefined {
  const code = text(diagnostic.code)
  const fix = text(diagnostic.fix)
  const docs = text(diagnostic.docs)
  if (!code || !fix || !docs?.startsWith(agentPromptDocsBase)) return undefined
  return checked(agentPrompt({ task: `Fix \`${code}\` in this app: ${/[.!?]$/.test(fix) ? fix : `${fix}.`}`, docs }))
}

export function consoleProblemPrompt(problem: Pick<ConsoleProblem, "code" | "docs"> & ConsoleFix): string | undefined {
  const task = problem.code === "WHOCALLS_UNKNOWN_OPERATION" ? unknownOperationTask : (appTasks as Partial<Record<string, string>>)[problem.code]
  if (!task) return isConsoleDiagnosticCode(problem.code) ? undefined : consoleFixPrompt(problem)
  const docs = linkCodes.has(problem.code) ? consoleLinkDocs : problem.code === "CONSOLE_LOOPBACK_ONLY" ? loopbackDocs : problem.docs
  if (!docs?.startsWith(agentPromptDocsBase)) return undefined
  return checked(agentPrompt({ task, docs }))
}

export function consoleProjectProblemPrompt(problem: Pick<ConsoleProjectProblem, "code" | "docs" | "fix" | "kind">, keyVariable?: string | null): string | undefined {
  if (problem.kind === "missing") return keyVariable !== undefined ? consoleKeyPrompt(keyVariable)
    : agentPrompt({ task: "Set `console: true` in the ViteHub config of this app and redeploy it.", docs: problem.docs })
  if (problem.kind === "protocol") return agentPrompt({ task: "Run `vitehub update` and deploy this app.", docs: problem.docs })
  if ((problem.kind === "signed" || problem.kind === "failed") && problem.code) return consoleProblemPrompt({ code: problem.code, docs: problem.docs, fix: problem.fix })
  return undefined
}

export function consoleHintPrompt(hint: ConsoleDocumentHint): string | undefined {
  if (!hint.docs?.startsWith(agentPromptDocsBase)) return undefined
  return checked(agentPrompt({ task: hint.message.trim(), docs: hint.docs }))
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleProjectProblemPrompt: [
    [{ kind: "signed", code: "CONSOLE_KEY_UNKNOWN", docs: consoleLinkDocs }],
    [{ kind: "missing", docs: consoleLinkDocs }],
    [{ kind: "missing", docs: consoleLinkDocs }, "VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC"],
    [{ kind: "protocol", docs: "https://vitehub.dev/docs/cli/project#update-vitehub-packages" }],
    [{ kind: "failed", code: "CONSOLE_KEY_NOT_CONFIGURED", docs: "https://vitehub.dev/docs/console/signed-requests" }],
  ] satisfies Parameters<typeof consoleProjectProblemPrompt>[],
  consoleFixPrompt: [
    [{ code: "CONTENT_R0020", fix: "Set `VITEHUB_GITHUB_TOKEN` in the Server Env, or pass `github({ auth })`.", docs: "https://vitehub.dev/docs/content/cli#github-source-heads" }],
    [{ code: "QUEUE_PROVIDER_FAILED", fix: "Check the credentials of the Queue provider", docs: "https://vitehub.dev/docs/queue/limits-and-errors#queue_provider_failed" }],
  ] satisfies Parameters<typeof consoleFixPrompt>[],
  consoleProblemPrompt: [
    ...consolePromptCodes.map((code): Parameters<typeof consoleProblemPrompt> => [{ code, docs: consoleDiagnostic(code).docs }]),
    [{ code: "SETUP_CONFIG_MANUAL", fix: "Add `schedule: true` to the `vitehub()` options.", docs: "https://vitehub.dev/docs/cli/project#setup_config_manual" }],
  ] satisfies Parameters<typeof consoleProblemPrompt>[],
  consoleHintPrompt: [
    [{ message: "Add `authorize` to `defineContent()` to decide who may read, edit, and publish documents.", docs: "https://vitehub.dev/docs/content/configure#access" }],
  ] satisfies Parameters<typeof consoleHintPrompt>[],
}
