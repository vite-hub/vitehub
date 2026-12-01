import { sandboxTaskErrorDiagnostics } from '../error-diagnostics'
import { sandboxTaskError } from '../sandbox-task/errors'
import { resolveSandboxTaskModulePath, writeSandboxTaskDefinitionBundle } from './execution-files'
import type { SandboxTaskDefinitionBundle } from '../module-types'
import type { TaskSandbox } from './task-sandbox'

const projectPreparations = new Map<string, Promise<void>>()

export const SANDBOX_TASK_PREPARATION_TIMEOUT_MS = 300_000

type PreparationOptions = {
  onCommandStart?: () => void
  signal?: AbortSignal
  outsideRunTimeout: <T>(work: () => Promise<T>) => Promise<T>
}

export async function prepareSandboxTaskDefinition(
  sandbox: TaskSandbox,
  bundle: SandboxTaskDefinitionBundle,
  baseDir: string,
  options: PreparationOptions,
) {
  if (!bundle.project) {
    await writeSandboxTaskDefinitionBundle(sandbox, baseDir, bundle, options.signal)
    return { directory: baseDir, cwd: baseDir }
  }
  return await prepareProject(sandbox, { ...bundle, project: bundle.project }, options)
}

async function installProjectPackages(sandbox: TaskSandbox, install: NonNullable<SandboxTaskDefinitionBundle['project']>['install'], cwd: string, options: PreparationOptions) {
  const timeout = SANDBOX_TASK_PREPARATION_TIMEOUT_MS
  const deadline = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal
  signal.throwIfAborted()
  options.onCommandStart?.()
  const timeoutId = setTimeout(() => deadline.abort(sandboxTaskErrorDiagnostics.SANDBOX_TASK_PREPARATION_TIMEOUT({ timeout })), timeout)
  try {
    const result = await sandbox.exec(install.command, install.args, { signal, timeout, cwd })
    signal.throwIfAborted()
    return result
  }
  catch (error) {
    if (deadline.signal.aborted && signal.reason === deadline.signal.reason && error !== signal.reason) {
      throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_PREPARATION_TIMEOUT({ timeout, cause: error })
    }
    throw error
  }
  finally {
    clearTimeout(timeoutId)
  }
}

async function prepareProject(
  sandbox: TaskSandbox,
  bundle: SandboxTaskDefinitionBundle & { project: NonNullable<SandboxTaskDefinitionBundle['project']> },
  options: PreparationOptions,
) {
  const project = bundle.project
  const projectDir = `${sandbox.tempDir}/vitehub-sandbox-task/projects/${project.digest}`
  const marker = `${projectDir}/.vitehub/prepared`
  const prepared = { directory: projectDir, cwd: resolveSandboxTaskModulePath(projectDir, project.packagePath) }
  await sandbox.mkdir(`${sandbox.tempDir}/vitehub-sandbox-task/projects`, { recursive: true, signal: options.signal })
  if (await sandbox.exists(marker, { signal: options.signal }))
    return prepared

  const preparationKey = `${sandbox.id}:${project.digest}`
  while (!await sandbox.exists(marker, { signal: options.signal })) {
    let preparation = projectPreparations.get(preparationKey)
    let owned = false
    if (!preparation) {
      owned = true
      preparation = prepareSandboxTaskProjectAtomically(sandbox, { ...bundle, project }, projectDir, marker, options)
      projectPreparations.set(preparationKey, preparation)
      void preparation.finally(() => {
        if (projectPreparations.get(preparationKey) === preparation)
          projectPreparations.delete(preparationKey)
      }).catch(() => {})
    }
    try {
      await preparation
    }
    catch (error) {
      if (projectPreparations.get(preparationKey) === preparation)
        projectPreparations.delete(preparationKey)
      if (owned || options.signal?.aborted) throw error
      continue
    }
    if (projectPreparations.get(preparationKey) === preparation)
      projectPreparations.delete(preparationKey)
  }
  return prepared
}

async function prepareSandboxTaskProjectAtomically(
  sandbox: TaskSandbox,
  bundle: SandboxTaskDefinitionBundle & { project: NonNullable<SandboxTaskDefinitionBundle['project']> },
  projectDir: string,
  marker: string,
  options: PreparationOptions,
) {
  if (await sandbox.exists(marker, { signal: options.signal })) return
  const staging = `${projectDir}.staging-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  try {
    await sandbox.mkdir(staging, { recursive: true, signal: options.signal })
    await writeSandboxTaskDefinitionBundle(sandbox, staging, bundle, options.signal)
    const install = bundle.project.install
    const cwd = resolveSandboxTaskModulePath(staging, install.cwd)
    const result = await options.outsideRunTimeout(() => installProjectPackages(sandbox, install, cwd, options))
    if (!result.ok) {
      throw sandboxTaskError('Sandbox package preparation failed.', {
        code: 'SANDBOX_TASK_EXECUTION_ERROR',
        details: {
          command: bundle.project.install.command,
          exitCode: result.code,
          stderr: result.stderr,
        },
      })
    }
    await sandbox.mkdir(`${staging}/.vitehub`, { recursive: true, signal: options.signal })
    await sandbox.writeFile(`${staging}/.vitehub/prepared`, bundle.project.digest, { signal: options.signal })
    options.onCommandStart?.()
    const published = await sandbox.exec('node', [
      '-e',
      'import("node:fs/promises").then(({ rename }) => rename(process.argv[1], process.argv[2]))',
      staging,
      projectDir,
    ], { signal: options.signal })
    if (!published.ok && !await sandbox.exists(marker, { signal: options.signal })) {
      throw sandboxTaskError('Sandbox package preparation could not publish its project.', {
        code: 'SANDBOX_TASK_EXECUTION_ERROR',
        details: { exitCode: published.code, stderr: published.stderr },
      })
    }
  }
  finally {
    await sandbox.exec('rm', ['-rf', '--', staging]).catch(() => {})
  }
}
