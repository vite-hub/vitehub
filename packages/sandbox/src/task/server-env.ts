import type { PackageServerEnvFields } from '@vite-hub/internal/build/vite'

import type { AgentSandboxTaskConfig } from './module-types'
import { vercelCredentialEnv } from './vercel-credentials'

const vercelDescriptions = {
  token: 'The Vercel token that creates Vercel Sandboxes outside Vercel.',
  teamId: 'The Vercel team that owns the Vercel Sandboxes.',
  projectId: 'The Vercel project that runs the Vercel Sandboxes.',
} as const

/**
 * The Server Env fields of the variables that `sandboxDeploymentEnv()` lists, so Setup pages show them. On Vercel the
 * Sandbox SDK uses the OIDC token of the deployment, so the Vercel credentials stay out: `vitehub deploy` copies a
 * declared value from the shell, and the shell token is an account token.
 */
export function sandboxServerEnv(
  config: AgentSandboxTaskConfig | false | undefined,
  driver: 'cloudflare' | 'container' | 'vercel' | undefined,
  host: string | undefined,
): PackageServerEnvFields {
  if (config === false) return {}
  if (driver === 'container')
    return { dockerHost: { names: ['DOCKER_HOST'], secret: false, description: 'The address of the Docker daemon that runs container Sandboxes.' } }
  if (driver !== 'vercel' || host === 'vercel') return {}
  const configured = config?.driver === 'vercel' ? config : undefined
  return Object.fromEntries((['token', 'teamId', 'projectId'] as const).flatMap(option => configured?.[option]?.trim()
    ? []
    : [[option, { names: vercelCredentialEnv[option].names, secret: vercelCredentialEnv[option].secret, description: vercelDescriptions[option] }]]))
}
