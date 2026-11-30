import { agentPrompt, agentPromptDocsBase, agentPromptProblems } from "@vite-hub/ui"

import type { ConsoleDocumentHint } from "../../definitions"
import type { ConsoleDiagnosticCode } from "../../diagnostics"
import { consoleDiagnostic } from "../../diagnostics"
import type { ConsoleProblem } from "../problem"
import type { ConsoleProjectProblem } from "../project-link"

const linkDocs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"
const loopbackDocs = "https://vitehub.dev/docs/console/development#share-a-development-server"
const keyTask = (code: string, operation: "set" | "replace") => `Fix \`${code}\` in this app: ${operation} the \`VITEHUB_CONSOLE_KEY_<NAME>\` value on its host with the public key shown in its Console link, then restart or redeploy the app.`

const appTasks: Partial<Record<ConsoleDiagnosticCode, string>> = {
  CONSOLE_DEVELOPMENT_ONLY: "Fix `CONSOLE_DEVELOPMENT_ONLY` in this app: set `console: true` in its ViteHub config and redeploy it.",
  CONSOLE_ACCESS_NOT_CONFIGURED: "Fix `CONSOLE_ACCESS_NOT_CONFIGURED` in this app: build it with the ViteHub plugin, so its Console output installs the access policy, and deploy it.",
  CONSOLE_SIGNATURE_ORIGIN: "Fix `CONSOLE_SIGNATURE_ORIGIN` in this app: make it trust signed Console requests for the URL that serves it, with `publicUrl` in `vitehub()` on Node, and deploy it.",
  CONSOLE_SIGNATURE_INVALID: keyTask("CONSOLE_SIGNATURE_INVALID", "replace"),
  CONSOLE_KEY_UNKNOWN: keyTask("CONSOLE_KEY_UNKNOWN", "set"),
  CONSOLE_KEY_NOT_CONFIGURED: keyTask("CONSOLE_KEY_NOT_CONFIGURED", "set"),
  CONSOLE_KEY_MALFORMED: keyTask("CONSOLE_KEY_MALFORMED", "replace"),
  CONSOLE_LOOPBACK_ONLY: "Fix `CONSOLE_LOOPBACK_ONLY`: use the ViteHub CLI on the dev server's machine or, for remote access, remove `console.auth` if set, configure a `VITEHUB_CONSOLE_KEY_<NAME>` public key, and use signed calls.",
  CONSOLE_FEATURE_DISABLED: "Fix `CONSOLE_FEATURE_DISABLED` in this app: turn on the ViteHub feature of this Console section in its config, then deploy it again.",
}

const linkCodes = new Set<string>(["CONSOLE_DEVELOPMENT_ONLY", "CONSOLE_SIGNATURE_INVALID", "CONSOLE_KEY_UNKNOWN", "CONSOLE_KEY_NOT_CONFIGURED", "CONSOLE_KEY_MALFORMED"])

export const consolePromptCodes = Object.keys(appTasks) as ConsoleDiagnosticCode[]

function checked(prompt: string): string | undefined {
  return agentPromptProblems(prompt).length ? undefined : prompt
}

export function consoleProblemPrompt(problem: Pick<ConsoleProblem, "code" | "docs">): string | undefined {
  const task = (appTasks as Partial<Record<string, string>>)[problem.code]
  const docs = linkCodes.has(problem.code) ? linkDocs : problem.code === "CONSOLE_LOOPBACK_ONLY" ? loopbackDocs : problem.docs
  if (!task || !docs?.startsWith(agentPromptDocsBase)) return undefined
  return checked(agentPrompt({ task, docs }))
}

export function consoleProjectProblemPrompt(problem: Pick<ConsoleProjectProblem, "code" | "docs" | "kind">, linked = false): string | undefined {
  if (problem.kind === "missing") return agentPrompt({ task: linked
    ? "Set `console: true` in this app's ViteHub config and set `VITEHUB_CONSOLE_KEY_<NAME>` on its host to the public key shown in its Console link, then redeploy the app."
    : "Set `console: true` in the ViteHub config of this app and redeploy it.", docs: problem.docs })
  if (problem.kind === "protocol") return agentPrompt({ task: "Update the ViteHub packages of this app with `vitehub update`, then deploy it.", docs: problem.docs })
  if ((problem.kind === "signed" || problem.kind === "failed") && problem.code) return consoleProblemPrompt({ code: problem.code, docs: problem.docs })
  return undefined
}

export function consoleHintPrompt(hint: ConsoleDocumentHint): string | undefined {
  if (!hint.docs?.startsWith(agentPromptDocsBase)) return undefined
  return checked(agentPrompt({ task: hint.message.trim(), docs: hint.docs }))
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleProblemPrompt: consolePromptCodes.map(code => [{ code, docs: consoleDiagnostic(code).docs }]) satisfies Parameters<typeof consoleProblemPrompt>[],
  consoleProjectProblemPrompt: [
    [{ kind: "signed", code: "CONSOLE_KEY_UNKNOWN", docs: linkDocs }],
    [{ kind: "missing", docs: linkDocs }],
    [{ kind: "missing", docs: linkDocs }, true],
    [{ kind: "protocol", docs: "https://vitehub.dev/docs/cli/project#update-vitehub-packages" }],
    [{ kind: "failed", code: "CONSOLE_KEY_NOT_CONFIGURED", docs: "https://vitehub.dev/docs/console/signed-requests" }],
  ] satisfies Parameters<typeof consoleProjectProblemPrompt>[],
  consoleHintPrompt: [
    [{ message: "Add `authorize` to `defineContent()` to decide who may read, edit, and publish documents.", docs: "https://vitehub.dev/docs/content/configure#access" }],
  ] satisfies Parameters<typeof consoleHintPrompt>[],
}
