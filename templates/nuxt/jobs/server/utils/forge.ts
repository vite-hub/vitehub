import { useServerEnv } from "vite-hub/env"
import { useForge, type Forge } from "vite-hub/forge"

/** `owner/name` sources go through GitHub. Any other source is a git URL. */
export const isGitHubSource = (source: string) => /^[\w.-]+\/[\w.-]+$/.test(source)

/** The GitHub Forge, or `undefined` when no token or GitHub App is set. */
export function configuredForge(): Forge<"github"> | undefined {
  const github = useServerEnv().github
  if (!github.token && !(github.appId && github.privateKey)) return undefined
  return useForge({ baseUrl: github.apiUrl })
}
