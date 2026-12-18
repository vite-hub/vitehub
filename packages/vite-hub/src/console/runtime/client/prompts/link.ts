import { agentPrompt } from "@vite-hub/ui"

export const consoleLinkDocs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"
export const consoleUnlinkDocs = "https://vitehub.dev/docs/console/get-started#move-an-app-to-trash"

export function consoleLinkPrompt(): string {
  return agentPrompt({
    task: "Enable ViteHub Console and show me how to deploy through my host without `vitehub deploy`; do not deploy or link the app yourself, so I can link the URL to this team myself.",
    docs: "https://vitehub.dev/docs/console/get-started#link-from-the-console",
  })
}

export function consoleUnlinkPrompt(variable: string): string {
  return agentPrompt({
    task: `Remove \`${variable}\` from the host after unlinking, set \`console: false\` if no Console key remains, then run \`vitehub deploy --no-console\`.`,
    docs: consoleUnlinkDocs,
  })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleLinkPrompt: [[]] satisfies Parameters<typeof consoleLinkPrompt>[],
  consoleUnlinkPrompt: [["VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC"]] satisfies Parameters<typeof consoleUnlinkPrompt>[],
}
