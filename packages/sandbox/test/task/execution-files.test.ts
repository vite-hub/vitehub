import { shellQuote } from '@vite-hub/internal/shell-quote'
import { describe, expect, it } from 'vitest'

import { resolveSandboxTaskModulePath, writeSandboxTaskDefinitionBundle } from '../../src/task/runtime/execution-files.ts'
import type { TaskSandbox } from '../../src/task/runtime/task-sandbox.ts'

function createSandbox() {
  const writes: string[] = []
  const sandbox = {
    executionAuthority: {} as never,
    id: 'test',
    provider: 'vercel',
    close: async () => {},
    exec: async () => ({ code: 0, ok: true, stderr: '', stdout: '' }),
    exists: async () => false,
    mkdir: async () => {},
    readFile: async () => '',
    writeFile: async () => {},
    fs: {
      exists: async () => false,
      list: async () => [],
      mkdir: async () => {},
      readFile: async () => null,
      rm: async () => {},
      writeFile: async (path: string) => { writes.push(path) },
    },
  } as unknown as TaskSandbox
  return { sandbox, writes }
}

describe('sandbox task execution file paths', () => {
  it('resolves an entry with Windows separators to the path written by the bundle writer', async () => {
    const { sandbox, writes } = createSandbox()
    const bundle = {
      entry: 'src\\definition.mjs',
      modules: { 'src\\definition.mjs': 'export default {}' },
    }

    await writeSandboxTaskDefinitionBundle(sandbox, '/tmp/bundle', bundle)

    expect(writes).toContain('/tmp/bundle/src/definition.mjs')
    expect(resolveSandboxTaskModulePath('/tmp/bundle', bundle.entry)).toBe('/tmp/bundle/src/definition.mjs')
  })

  it('deduplicates parent mkdir calls, bounds write concurrency, and batches chmod by mode', async () => {
    const mkdirs: string[] = []
    const chmods: Array<readonly string[]> = []
    let activeWrites = 0
    let maxConcurrentWrites = 0
    const pause = () => new Promise<void>(resolve => setTimeout(resolve, 2))
    const sandbox = {
      executionAuthority: {} as never,
      id: 'test',
      provider: 'vercel',
      tempDir: '/tmp',
      reused: false,
      close: async () => {},
      exec: async (command: string, args: readonly string[] = []) => {
        if (command === 'chmod') chmods.push(args)
        return { code: 0, ok: true, stderr: '', stdout: '' }
      },
      exists: async () => false,
      mkdir: async () => {},
      readFile: async () => '',
      writeFile: async () => {},
      fs: {
        exists: async () => false,
        list: async () => [],
        mkdir: async (path: string) => { mkdirs.push(path) },
        readFile: async () => null,
        rm: async () => {},
        writeFile: async () => {
          activeWrites += 1
          maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites)
          await pause()
          activeWrites -= 1
        },
      },
    } as unknown as TaskSandbox

    const projectFiles: Record<string, { contents: string, encoding: 'base64', mode?: number }> = {}
    const payload = Buffer.from('export const ok = true\n').toString('base64')
    for (let index = 0; index < 50; index++) {
      projectFiles[`dir-${index % 10}/file-${index}.js`] = {
        contents: payload,
        encoding: 'base64',
        mode: index % 2 === 0 ? 0o755 : 0o644,
      }
    }

    await writeSandboxTaskDefinitionBundle(sandbox, '/tmp/bundle', {
      entry: 'dir-0/file-0.js',
      modules: {},
      project: {
        digest: 'batch-test',
        files: projectFiles,
        install: { args: ['install'], command: 'npm', cwd: '.' },
        packagePath: '.',
      },
    })

    expect(mkdirs).toHaveLength(11)
    expect(new Set(mkdirs).size).toBe(11)
    expect(maxConcurrentWrites).toBeGreaterThan(1)
    expect(maxConcurrentWrites).toBeLessThanOrEqual(16)
    expect(chmods).toHaveLength(2)
    expect(chmods.find(args => args[0] === '755')).toHaveLength(27)
    expect(chmods.find(args => args[0] === '755')?.[1]).toBe('--')
    expect(chmods.find(args => args[0] === '644')).toHaveLength(27)
    expect(chmods.find(args => args[0] === '644')?.[1]).toBe('--')
  })

  it('rejects staging when a chmod batch fails', async () => {
    const { sandbox } = createSandbox()
    const file = { contents: '', encoding: 'base64', mode: 0o755 } as const
    await expect(writeSandboxTaskDefinitionBundle({
      ...sandbox,
      exec: async () => ({ code: 1, ok: false, stderr: 'permission denied', stdout: '' }),
    }, '/tmp/bundle', {
      entry: 'start',
      modules: {},
      project: {
        digest: 'permissions',
        files: { start: file, stop: file },
        install: { args: ['install'], command: 'npm', cwd: '.' },
        packagePath: '.',
      },
    })).rejects.toMatchObject({ code: 'SANDBOX_TASK_EXECUTION_ERROR', details: { command: 'chmod', exitCode: 1 } })
  })

  it('splits chmod commands by quoted byte length', async () => {
    const { sandbox } = createSandbox()
    const paths = Array.from({ length: 200 }, (_, i) => `${"é'".repeat(75)}/${"ø".repeat(100)}/file-${i}`)
    const batches: string[][] = []
    await writeSandboxTaskDefinitionBundle({
      ...sandbox,
      exec: async (_command, args = []) => {
        batches.push([...args])
        return { code: 0, ok: true, stderr: '', stdout: '' }
      },
    }, '/tmp/bundle', {
      entry: paths[0]!,
      modules: {},
      project: {
        digest: 'long-paths',
        files: Object.fromEntries(paths.map(path => [path, { contents: '', encoding: 'base64', mode: 0o755 }])),
        install: { args: ['install'], command: 'npm', cwd: '.' },
        packagePath: '.',
      },
    })
    for (const args of batches)
      expect(Buffer.byteLength(args.map(shellQuote).join(' '))).toBeLessThan(128 * 1024)
    expect(batches.flat().filter(arg => arg.startsWith('/'))).toEqual(paths.map(path => `/tmp/bundle/${path}`))
  })
})
