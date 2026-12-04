import { agentPrompt } from "@vite-hub/ui"

import { consoleAddCommand } from "../add-primitive"
import type { ConsolePrimitive } from "../../sections"
import { consolePrimitives } from "../../sections"

export function consoleAddPrompt(primitive: Pick<ConsolePrimitive, "feature" | "label" | "setup">): string {
  const command = consoleAddCommand(primitive)
  return agentPrompt({
    task: `Add ViteHub ${primitive.label} to this app${command ? ` with \`${command} --yes\`` : ""} without changing its host or Console settings or deploying.`,
    docs: primitive.setup,
  })
}

export const consoleHostDocs = "https://vitehub.dev/docs/frameworks-hosts#choose-a-host"

export function consoleHostPrompt(feature: string): string {
  return agentPrompt({ task: `Set \`host\` in the ViteHub config of this app to a host that runs ${feature}.`, docs: consoleHostDocs })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleAddPrompt: consolePrimitives.map(primitive => [primitive]) satisfies Parameters<typeof consoleAddPrompt>[],
  consoleHostPrompt: [["Sandbox"], ["Browser"]] satisfies Parameters<typeof consoleHostPrompt>[],
}
