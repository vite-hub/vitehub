import { agentPrompt } from "@vite-hub/ui"

export const consoleLinkDocs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"

export function consoleLinkPrompt(): string {
  return agentPrompt({
    task: "Add ViteHub to this app with `console: true` and deploy it.",
    docs: consoleLinkDocs,
  })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleLinkPrompt: [[]] satisfies Parameters<typeof consoleLinkPrompt>[],
}
