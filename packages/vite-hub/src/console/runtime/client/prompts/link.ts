import { agentPrompt } from "@vite-hub/ui"

export const consoleLinkDocs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"

export function consoleLinkPrompt(): string {
  return agentPrompt({
    task: "Add ViteHub to this app with `console: true` and deploy it.",
    docs: consoleLinkDocs,
  })
}

export function consoleUnlinkPrompt(variable: string): string {
  return agentPrompt({
    task: `Remove the \`${variable}\` variable from the host of this app and deploy it.`,
    docs: "https://vitehub.dev/docs/console/get-started#unlink-an-app",
  })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleLinkPrompt: [[]] satisfies Parameters<typeof consoleLinkPrompt>[],
  consoleUnlinkPrompt: [["VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC"]] satisfies Parameters<typeof consoleUnlinkPrompt>[],
}
