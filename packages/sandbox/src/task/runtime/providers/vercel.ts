import type { SandboxTaskDefinitionOptions, VercelSandboxTaskDriverOptions } from '../../module-types'
import { resolveVercelSandbox } from '../../../internal/vercel.ts'
import { loadVercelSandbox, type VercelSandboxCreateOptions, type VercelSandboxInstance } from '../../../vercel.ts'
import { resolveVercelSandboxTaskVcpus } from '../../size.ts'
import { readEnv } from '@vite-hub/internal/env'
import { getVercelOidcToken } from '@vercel/oidc'
import { sandboxTaskErrorDiagnostics } from '../../error-diagnostics.ts'
import { DEFAULT_SANDBOX_TASK_TIMEOUT_MS } from '../provider-resolution'
import { vercelCredentialEnv } from '../../vercel-credentials.ts'

const VERCEL_TASK_SANDBOX_HEADROOM_MS = 30_000

type SandboxTaskOptions = {
  local: SandboxTaskDefinitionOptions
  provider: VercelSandboxTaskDriverOptions
}

function readConfigCredential(value: string | undefined) {
  const trimmed = value?.trim()
  return trimmed || undefined
}

function resolveEnvCredentials() {
  const env = typeof process !== 'undefined' ? process.env : {}
  const token = readEnv(env, ...vercelCredentialEnv.token.names)
  const teamId = readEnv(env, ...vercelCredentialEnv.teamId.names)
  const projectId = readEnv(env, ...vercelCredentialEnv.projectId.names)

  return {
    token,
    teamId,
    projectId,
  }
}

function resolveCredentials(provider: VercelSandboxTaskDriverOptions) {
  const env = resolveEnvCredentials()
  const token = readConfigCredential(provider.token) || env.token
  const teamId = readConfigCredential(provider.teamId) || env.teamId
  const projectId = readConfigCredential(provider.projectId) || env.projectId

  if (!token || !teamId || !projectId)
    return undefined

  return {
    token,
    teamId,
    projectId,
  }
}

export async function resolveVercelTaskSandbox(options: SandboxTaskOptions) {
  const credentials = resolveCredentials(options.provider)
  const sandboxOptions = {
    runtime: options.provider.runtime,
    timeout: (options.local.timeout ?? DEFAULT_SANDBOX_TASK_TIMEOUT_MS) + VERCEL_TASK_SANDBOX_HEADROOM_MS,
    cpu: resolveVercelSandboxTaskVcpus(options.provider),
    ports: options.provider.ports,
    source: options.provider.source,
    networkPolicy: options.provider.networkPolicy,
    ...credentials,
  }
  return {
    check: async () => {
      await loadVercelSandbox()
      if (!credentials) {
        try {
          await getVercelOidcToken()
        }
        catch (cause) {
          throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING({ cause })
        }
      }
    },
    provider: 'vercel' as const,
    resolveSandbox: async (requirements: readonly string[]) => await resolveVercelSandbox(
      { ...sandboxOptions, create: withVercelTaskErrors(await loadVercelSandbox()) },
      requirements,
    ),
  }
}

function withVercelTaskErrors(create: (options: VercelSandboxCreateOptions) => Promise<VercelSandboxInstance>) {
  return async (createOptions: VercelSandboxCreateOptions) => {
    try {
      return await create(createOptions)
    }
    catch (error) {
      if (error instanceof Error && (error.name === 'LocalOidcContextError' || error.name === 'VercelOidcContextError'))
        throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING({ cause: error })
      const limit = error instanceof Error ? vercelTimeoutLimit(error.message) : undefined
      if (limit && createOptions.timeout !== undefined)
        throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_VERCEL_TIMEOUT_LIMIT({ cause: error, limit, timeout: createOptions.timeout })
      throw error
    }
  }
}

function vercelTimeoutLimit(message: string) {
  // provider-message-match: the Vercel API answers a timeout above the plan maximum with a plain 400 and no error code.
  return /`timeout` restricted to [^\n]+/.exec(message)?.[0]
}
