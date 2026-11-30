import type { DeploymentEnvContext, DeploymentEnvEntry } from '@vite-hub/internal/build/deployment-plan-output'

import type { AgentSandboxTaskConfig } from './module-types'
import { vercelCredentialEnv } from './vercel-credentials.ts'

const owners = ['sandbox']

export function sandboxDeploymentEnv(
  config: AgentSandboxTaskConfig | false | undefined,
  driver: 'cloudflare' | 'container' | 'vercel' | undefined,
  context: DeploymentEnvContext,
): DeploymentEnvEntry[] {
  if (config === false) return []
  if (driver === 'container')
    return [{ names: ['DOCKER_HOST'], required: false, secret: false, hasDefault: true, owners }]
  if (driver !== 'vercel') return []
  const configured = config?.driver === 'vercel' ? config : undefined
  const onVercel = context.host === 'vercel'
  return (['token', 'teamId', 'projectId'] as const).flatMap((option) => {
    if (configured?.[option]?.trim()) return []
    const { names, secret } = vercelCredentialEnv[option]
    return [{ names: onVercel ? [names[0]] : names, required: !onVercel, secret, hasDefault: false, owners }]
  })
}
