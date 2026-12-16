import { agentPrompt } from "@vite-hub/ui"

export const consoleLinkDocs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"
export const consoleAuthEventsDocs = "https://vitehub.dev/docs/auth/console#enable-events"

export function consoleKeyPrompt(keyVariable: string | null): string {
  const variable = keyVariable ?? "VITEHUB_CONSOLE_KEY_<NAME>"
  return agentPrompt({
    task: `Set \`console: true\` only if off, keep existing options, ask for my public key to set on the host as \`${variable}\`, set the linked origin on Node and redeploy the app.`,
    docs: consoleLinkDocs,
  })
}

export function consoleHostedCommentsPrompt(): string {
  return agentPrompt({
    task: "Ask for my Hosted Comments tag and add it to the registered page and the pages I want reviewed.",
    docs: "https://vitehub.dev/docs/comments/configure#add-hosted-comments",
  })
}

export function consoleAuthEventsPrompt(): string {
  return agentPrompt({
    task: "Show sign-ins and activity in ViteHub Console by storing auth events in this app’s database.",
    docs: consoleAuthEventsDocs,
  })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleKeyPrompt: [["VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC"], [null]] satisfies Parameters<typeof consoleKeyPrompt>[],
  consoleHostedCommentsPrompt: [[]] satisfies Parameters<typeof consoleHostedCommentsPrompt>[],
  consoleAuthEventsPrompt: [[]] satisfies Parameters<typeof consoleAuthEventsPrompt>[],
}
