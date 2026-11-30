import { agentPrompt } from "@vite-hub/ui"

export const consoleLinkDocs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"
export const consoleAuthEventsDocs = "https://vitehub.dev/docs/auth/console#enable-events"

export function consoleKeyPrompt(keyVariable: string | null): string {
  const variable = keyVariable ?? "VITEHUB_CONSOLE_KEY_<NAME>"
  return agentPrompt({
    task: `Set \`console: true\` only if off and keep existing options including \`authorize\`; ask me for the Console public key for \`${variable}\`, set it on the host, configure the linked origin on Node, and redeploy the app.`,
    docs: consoleLinkDocs,
  })
}

export function consoleHostedCommentsPrompt(): string {
  return agentPrompt({
    task: "Ask me for the Hosted Comments script tag from the ViteHub Console, then add it to the registered page and to each page I want to review.",
    docs: "https://vitehub.dev/docs/comments/configure#add-hosted-comments",
  })
}

export function consoleAuthEventsPrompt(): string {
  return agentPrompt({
    task: "Add `events.store` with `createDatabaseAuthEventStore()` to `defineAuth()` in this app, so the ViteHub Console shows sign-ins and activity.",
    docs: consoleAuthEventsDocs,
  })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleKeyPrompt: [["VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC"], [null]] satisfies Parameters<typeof consoleKeyPrompt>[],
  consoleHostedCommentsPrompt: [[]] satisfies Parameters<typeof consoleHostedCommentsPrompt>[],
  consoleAuthEventsPrompt: [[]] satisfies Parameters<typeof consoleAuthEventsPrompt>[],
}
