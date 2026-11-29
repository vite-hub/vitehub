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

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleAddPrompt: consolePrimitives.map(primitive => [primitive]) satisfies Parameters<typeof consoleAddPrompt>[],
}
