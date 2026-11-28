import { useServerEnv } from "vite-hub/env"
import { useForge, type Forge } from "vite-hub/forge"

export const isGitHubSource = (source: string) => /^[\w.-]+\/[\w.-]+$/.test(source)

export function configuredForge(): Forge<"github"> | undefined {
  const github = useServerEnv().github
  if (!github.token && !(github.appId && github.privateKey)) return undefined
  return useForge({ baseUrl: github.apiUrl })
}
