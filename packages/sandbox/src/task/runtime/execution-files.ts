import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { shellQuote } from "@vite-hub/internal/shell-quote"
import { dirname } from 'pathe'

import type { SandboxTaskDefinitionBundle } from '../module-types'
import { sandboxTaskError } from '../sandbox-task/errors'
import type { TaskSandbox } from './task-sandbox'
import { sandboxTaskErrorDiagnostics } from "../error-diagnostics.ts"

const DEFAULT_DEFINITION_ENTRY = 'definition.js'

export type SandboxTaskDefinitionSource = SandboxTaskDefinitionBundle | string

export function normalizeSandboxTaskDefinitionBundle(source: SandboxTaskDefinitionSource): SandboxTaskDefinitionBundle {
  if (typeof source === 'string') {
    return {
      entry: DEFAULT_DEFINITION_ENTRY,
      modules: {
        [DEFAULT_DEFINITION_ENTRY]: source,
      },
    }
  }

  return source
}

export function createExecutionFiles(definitionName: string, tempDir = '/tmp') {
  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const baseDir = `${tempDir}/vitehub-sandbox-task/${definitionName.replace(/[^a-z0-9/_-]/gi, '_')}-${nonce}`
  return {
    baseDir,
    entryPath: `${baseDir}/entry.mjs`,
    inputAssetsDir: `${baseDir}/input.json.files`,
    inputPath: `${baseDir}/input.json`,
    outputAssetsDir: `${baseDir}/output.json.files`,
    outputPath: `${baseDir}/output.json`,
  }
}

export function resolveSandboxTaskModulePath(baseDir: string, modulePath: string) {
  const normalizedPath = modulePath.replaceAll('\\', '/')
  if (normalizedPath === '.')
    return baseDir
  return `${baseDir}/${normalizedPath}`
}

function normalizeSandboxTaskBundlePath(path: string) {
  const slashPath = path.replace(/\\/g, '/')
  const normalized = slashPath.replace(/^\/+|\/+$/g, '')
  const parts = normalized.split('/').filter(Boolean)
  if (!normalized || slashPath.startsWith('/') || /^[A-Za-z]:\//.test(slashPath) || parts.some(part => part === '.' || part === '..'))
    throw sandboxTaskErrorDiagnostics.SANDBOX_TASK_R0067({ message: `[vitehub] Sandbox bundle path must stay inside the project: ${path}.` })
  return parts.join('/')
}

const fileStagingConcurrency = 16
const chmodBatchSize = 256
const maxQuotedChmodPathBytes = 64 * 1024

export async function writeSandboxTaskDefinitionBundle(sandbox: TaskSandbox, baseDir: string, bundle: SandboxTaskDefinitionBundle, signal?: AbortSignal) {
  const files = Object.entries({
    ...(bundle.project
      ? Object.fromEntries(Object.entries(bundle.project.files).map(([path, file]) => {
          const decoded = Buffer.from(file.contents, file.encoding)
          return [path, new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength)]
        }))
      : {}),
    ...bundle.modules,
  }).map(([path, source]) => ({ path: normalizeSandboxTaskBundlePath(path), source }))
  const modes = Object.entries(bundle.project?.files || {})
    .filter(([, file]) => Boolean(file.mode))
    .map(([path, file]) => ({ mode: file.mode!, path: normalizeSandboxTaskBundlePath(path) }))
  await sandbox.fs.rm(baseDir, { recursive: true, signal })
  await sandbox.fs.mkdir(baseDir, { recursive: true, signal })
  const parents = [...new Set(files.map(({ path }) => dirname(path)).filter(parent => parent !== '.'))]
  await mapWithLimit(parents, fileStagingConcurrency, async (parent) => {
    signal?.throwIfAborted()
    await sandbox.fs.mkdir(`${baseDir}/${parent}`, { recursive: true, signal })
  })
  const encoder = new TextEncoder()
  await mapWithLimit(files, fileStagingConcurrency, async ({ path, source }) => {
    signal?.throwIfAborted()
    await sandbox.fs.writeFile(`${baseDir}/${path}`, typeof source === 'string' ? encoder.encode(source) : source, { signal })
  })
  const modeGroups = new Map<string, string[]>()
  for (const { mode, path } of modes) {
    const octal = mode.toString(8)
    let group = modeGroups.get(octal)
    if (!group) {
      group = []
      modeGroups.set(octal, group)
    }
    group.push(`${baseDir}/${path}`)
  }
  const chmodBatches: Array<{ args: string[] }> = []
  for (const [octal, paths] of modeGroups) {
    let offset = 0
    while (offset < paths.length) {
      const batch: string[] = []
      let bytes = 0
      while (offset < paths.length && batch.length < chmodBatchSize) {
        const path = paths[offset]!
        const size = Buffer.byteLength(shellQuote(path)) + 1
        if (batch.length && bytes + size > maxQuotedChmodPathBytes) break
        batch.push(path)
        bytes += size
        offset++
      }
      chmodBatches.push({
        args: batch.length === 1 && !batch[0]!.startsWith('-') ? [octal, batch[0]!] : [octal, '--', ...batch],
      })
    }
  }
  await mapWithLimit(chmodBatches, fileStagingConcurrency, async ({ args }) => {
    signal?.throwIfAborted()
    const result = signal
      ? await sandbox.exec('chmod', args, { signal })
      : await sandbox.exec('chmod', args)
    if (!result.ok) {
      throw sandboxTaskError('Sandbox file permission change failed.', {
        code: 'SANDBOX_TASK_EXECUTION_ERROR',
        details: { command: 'chmod', exitCode: result.code, stderr: result.stderr },
      })
    }
  })
}
