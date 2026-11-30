import { agentPrompt } from "@vite-hub/ui"

export const consoleLinkDocs = "https://vitehub.dev/docs/console/get-started#link-a-deployed-app"

export function consoleLinkPrompt(): string {
  return agentPrompt({
    task: "Add ViteHub to this app with `console: true` but do not deploy or link the app yourself; show me how to deploy through my host without `vitehub deploy`, then ask me to enter the deployed URL in this Console team.",
    docs: consoleLinkDocs,
  })
}

export const promptSamples: Record<string, readonly (readonly unknown[])[]> = {
  consoleLinkPrompt: [[]] satisfies Parameters<typeof consoleLinkPrompt>[],
}
