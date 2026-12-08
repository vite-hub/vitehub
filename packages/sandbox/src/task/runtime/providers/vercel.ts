import type { ResolvedSandboxTaskOptions, VercelSandboxTaskDriverOptions } from '../../module-types'
import { vercelTaskCapabilities } from '../../capabilities.ts'
import { resolveVercelSandbox } from '../../../internal/vercel.ts'
import { loadVercelSandbox, type VercelSandboxCreateOptions, type VercelSandboxInstance } from '../../../vercel.ts'
import { resolveVercelSandboxTaskVcpus } from '../../size.ts'
import { readEnv } from '@vite-hub/internal/env'
import { getVercelOidcToken } from '@vercel/oidc'
import { sandboxTaskErrorDiagnostics } from '../../error-diagnostics.ts'
import { DEFAULT_SANDBOX_TASK_TIMEOUT_MS } from '../provider-resolution'
import { SANDBOX_TASK_PREPARATION_TIMEOUT_MS } from '../definition-preparation'
import { vercelCredentialEnv } from '../../vercel-credentials.ts'

const VERCEL_TASK_SANDBOX_HEADROOM_MS = 30_000

type SandboxTaskOptions = {
  local: ResolvedSandboxTaskOptions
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
    timeout: (options.local.timeout ?? DEFAULT_SANDBOX_TASK_TIMEOUT_MS) + VERCEL_TASK_SANDBOX_HEADROOM_MS,
    cpu: resolveVercelSandboxTaskVcpus(options.provider),
    ports: options.provider.ports,
    networkPolicy: options.provider.networkPolicy,
    ...credentials,
  }
  return {
    capabilities: vercelTaskCapabilities,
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
    async resolveSandbox(requirements: readonly string[], snapshot?: string) {
      const source = snapshot === undefined ? options.provider.source : { type: 'snapshot' as const, snapshotId: snapshot }
      return await resolveVercelSandbox({
        ...sandboxOptions,
        runtime: source?.type === 'snapshot' ? undefined : options.provider.runtime,
        source,
        create: withVercelTaskErrors(await loadVercelSandbox(), requirements.some(requirement => requirement !== 'node')),
      }, requirements)
    },
  }
}

function withVercelTaskErrors(create: (options: VercelSandboxCreateOptions) => Promise<VercelSandboxInstance>, installsPackages: boolean) {
  return async (createOptions: VercelSandboxCreateOptions) => {
    try {
      return await createWithInstallHeadroom(create, createOptions, installsPackages)
    }
    catch (error) {
      if (Reflect.get(Object(error), 'code') === 'SANDBOX_VERCEL_CREDENTIALS_MISSING')
        throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING({ cause: error })
      const limit = error instanceof Error ? vercelTimeoutLimit(error.message) : undefined
      if (limit && createOptions.timeout !== undefined)
        throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_VERCEL_TIMEOUT_LIMIT({ cause: error, limit, timeout: createOptions.timeout })
      throw error
    }
  }
}

async function createWithInstallHeadroom(create: (options: VercelSandboxCreateOptions) => Promise<VercelSandboxInstance>, options: VercelSandboxCreateOptions, installsPackages: boolean) {
  if (!installsPackages || options.timeout === undefined) return await create(options)
  try {
    return await create({ ...options, timeout: options.timeout + SANDBOX_TASK_PREPARATION_TIMEOUT_MS })
  }
  catch (error) {
    const limit = error instanceof Error ? vercelTimeoutLimit(error.message) : undefined
    if (!limit) throw error
    const duration = /^`timeout` restricted to <= (\d+)(m|h)\b/.exec(limit)
    const maximum = duration ? Number(duration[1]) * (duration[2] === 'h' ? 3_600_000 : 60_000) : options.timeout
    if (maximum < options.timeout) throw error
    options.signal?.throwIfAborted()
    return await create({ ...options, timeout: maximum })
  }
}

function vercelTimeoutLimit(message: string) {
  // provider-message-match: the Vercel API answers a timeout above the plan maximum with a plain 400 and no error code.
  return /`timeout` restricted to [^\n]+/.exec(message)?.[0]
}
