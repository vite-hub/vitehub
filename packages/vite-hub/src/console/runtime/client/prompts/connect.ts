import { agentPrompt } from "@vite-hub/ui"

export function consoleLinkPrompt(keyVariable: string | null): string {
  const variable = keyVariable ?? "VITEHUB_CONSOLE_KEY_<NAME>"
  return agentPrompt({
    task: `Set \`console: true\` in this app, ask me for the value of \`${variable}\` from the ViteHub Console, set it on the host, and redeploy.`,
    docs: "https://vitehub.dev/docs/console/get-started#link-a-deployed-app",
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
    docs: "https://vitehub.dev/docs/auth/console#enable-events",
  })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleLinkPrompt: [["VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC"], [null]] satisfies Parameters<typeof consoleLinkPrompt>[],
  consoleHostedCommentsPrompt: [[]] satisfies Parameters<typeof consoleHostedCommentsPrompt>[],
  consoleAuthEventsPrompt: [[]] satisfies Parameters<typeof consoleAuthEventsPrompt>[],
}
