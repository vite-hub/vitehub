import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { appendFile, chmod, cp, lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { recordProviderCheckout } from '@vite-hub/agent'
import { invariantError } from '@vite-hub/internal/invariant'
import { presetsErrorDiagnostics } from '../error-diagnostics.ts'
import { removeTrees } from '../internal/remove-tree.ts'

const exec = promisify(execFile)

type Git = (cwd: string, args: string[]) => Promise<string>

async function sanitizeProviderGitConfig(git: Git, destination: string): Promise<void> {
  const sensitive = (key: string) => /^credential\.|^include(?:if)?(?:[.:].*)?\.path$|^core\.(?:askpass|sshcommand|hookspath|worktree)$|^sendemail\.(?:.*\.)?smtppass$|^imap\.pass$|^gitcvs\.dbpass$|^http\..*extraheader$|^http\.extraheader$|^http\.(?:.*\.)?(?:proxy|cookiefile|sslkey(?:type|passwordprotected)?|sslcert(?:type|passwordprotected)?|proxysslkey|proxysslcert|proxysslcertpasswordprotected)$/i.test(key) || /^remote\..*\.proxy$/i.test(key)
  const sanitize = async (scope: '--local' | '--worktree') => {
    let config = ''
    try {
      config = await git(destination, ['config', scope, '--name-only', '--list'])
    } catch (error) {
      if (scope === '--local') throw error
      const message = error instanceof Error ? error.message : String(error)
      if (!/worktree.*config.*(?:not enabled|disabled)|extensions\.worktreeconfig/i.test(message)) throw error
    }
    for (const key of new Set(config.split('\n').filter(Boolean))) {
      let remove = sensitive(key)
      if (!remove && /^url\..+\.(?:insteadOf|pushInsteadOf)$/i.test(key)) {
        const base = key.slice(4, key.lastIndexOf('.'))
        if (URL.canParse(base)) {
          const baseUrl = new URL(base)
          remove = Boolean(baseUrl.username || baseUrl.password)
        }
        const values = await git(destination, ['config', scope, '--get-all', key]).catch(() => '')
        remove ||= values.split('\n').some(value => {
          if (!URL.canParse(value)) return false
          const url = new URL(value)
          return Boolean(url.username || url.password)
        })
      }
      if (remove) await git(destination, ['config', scope, '--unset-all', key])
    }
  }
  await sanitize('--local')
  await sanitize('--worktree')
}

async function separateCheckouts(checkout: string, target: string): Promise<{ source: string, destination: string }> {
  const source = await realpath(checkout)
  const destination = await realpath(target)
  const overlaps = (left: string, right: string) => {
    const relation = relative(left, right)
    return !relation || (relation !== '..' && !relation.startsWith(`..${sep}`) && !isAbsolute(relation))
  }
  if (overlaps(source, destination) || overlaps(destination, source)) {
    throw presetsErrorDiagnostics.PRESETS_WORKSPACE_OVERLAPS_CHECKOUT()
  }
  if (!(await lstat(join(source, '.git'))).isDirectory()) {
    throw invariantError('the GitHub host passes its own clone, which has a .git directory')
  }
  return { source, destination }
}

function assertRemotesWithoutCredentials(urls: Iterable<string>): void {
  for (const remote of urls) {
    if (URL.canParse(remote)) {
      const url = new URL(remote)
      if (url.username || url.password) throw invariantError('the GitHub host sets each remote of its clone to a github.com URL without credentials')
    }
  }
}

function assertProviderCheckout(matches: boolean): void {
  if (!matches) throw invariantError('the copy of the host clone has the head and remotes of that clone')
}

/** Restore PR checkout history in a separate materialized provider workspace. */
export async function prepareGitHubPullRequestWorkspace(checkout: string, target: string, options: { signal?: AbortSignal, restoreInstructions?: boolean } = {}): Promise<void> {
  options.signal?.throwIfAborted()
  const { source, destination } = await separateCheckouts(checkout, target)
  const env = { ...process.env }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  delete env.GIT_COMMON_DIR
  delete env.GIT_OBJECT_DIRECTORY
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES
  for (const key of Object.keys(env)) if (key.startsWith('GIT_CONFIG_')) delete env[key]
  env.GIT_CONFIG_GLOBAL = '/dev/null'
  env.GIT_CONFIG_NOSYSTEM = '1'
  const git = async (cwd: string, args: string[]) => (await exec('git', args, { cwd, env, signal: options.signal })).stdout.trim()
  const expected = await git(source, ['rev-parse', 'HEAD'])
  const origin = await git(source, ['remote', 'get-url', '--all', 'origin'])
  const push = await git(source, ['remote', 'get-url', '--all', '--push', 'origin'])
  const remotes = await git(source, ['remote'])
  const remoteUrls = new Set<string>()
  for (const name of remotes.split('\n').filter(Boolean)) {
    for (const url of (await git(source, ['remote', 'get-url', '--all', name])).split('\n')) remoteUrls.add(url)
    for (const url of (await git(source, ['remote', 'get-url', '--all', '--push', name])).split('\n')) remoteUrls.add(url)
  }
  assertRemotesWithoutCredentials(remoteUrls)
  options.signal?.throwIfAborted()
  const destinationGit = await lstat(join(destination, '.git')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (destinationGit && !destinationGit.isDirectory()) {
    throw presetsErrorDiagnostics.PRESETS_WORKSPACE_GIT_INVALID()
  }
  const baselineBackup = await mkdtemp(join(tmpdir(), 'vitehub-baseline-'))
  let replacingMetadata = false
  try {
    const metadata = join(baselineBackup, 'plain.git')
    await git(destination, ['init', '--bare', '--template=', '--object-format=sha1', metadata])
    const baseline = ['--git-dir', metadata, '--work-tree', destination]
    await git(destination, [...baseline, 'add', '--force', '--all', '--', '.'])
    const materializedPaths = new Set((await git(destination, [...baseline, 'ls-files', '-z'])).split('\0').filter(Boolean))
    replacingMetadata = true
    await rm(join(destination, '.git'), { recursive: true, force: true })
    await cp(join(source, '.git'), join(destination, '.git'), { recursive: true })
    await rm(join(destination, '.git', 'objects', 'info', 'alternates'), { force: true })
    await rm(join(destination, '.git', 'hooks'), { recursive: true, force: true })
    await git(destination, ['read-tree', expected])
    options.signal?.throwIfAborted()
    await sanitizeProviderGitConfig(git, destination)
    if (materializedPaths) {
      const trackedPaths = new Set((await git(destination, ['ls-files', '-z'])).split('\0').filter(Boolean))
      const instructions = (path: string) => /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(path)
      const restore = (path: string) => options.restoreInstructions && instructions(path)
      const omitted = [...trackedPaths].filter(path => !restore(path) && (!materializedPaths.has(path) || instructions(path)))
      if (omitted.length) await git(destination, ['update-index', '--skip-worktree', '--', ...omitted])
      const selected = [...trackedPaths].filter(path => restore(path) || (materializedPaths.has(path) && !instructions(path)))
      if (selected.length) await git(destination, ['checkout-index', '--force', '--', ...selected])
      const generated = [...materializedPaths].filter(path => !trackedPaths.has(path))
      if (generated.length) {
        const patterns = generated.map(path => `/${path.replace(/[\\*?[\] #!]/g, '\\$&')}`)
        await appendFile(join(destination, '.git', 'info', 'exclude'), `\n${patterns.join('\n')}\n`)
      }
    }
    assertProviderCheckout(await git(destination, ['rev-parse', 'HEAD']) === expected
      && await git(destination, ['remote', 'get-url', '--all', 'origin']) === origin
      && await git(destination, ['remote', 'get-url', '--all', '--push', 'origin']) === push)
    await recordProviderCheckout(destination, expected)
  }
  catch (error) {
    if (replacingMetadata) await rm(join(destination, '.git'), { recursive: true, force: true })
    throw error
  }
  finally {
    await rm(baselineBackup, { recursive: true, force: true })
  }
}

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code !== 'ENOENT') throw error
  return undefined
}

async function sameBytes(left: FileHandle, right: FileHandle, size: number): Promise<boolean> {
  const chunk = 1024 * 1024
  const a = Buffer.alloc(chunk)
  const b = Buffer.alloc(chunk)
  for (let position = 0; position < size; position += chunk) {
    const length = Math.min(chunk, size - position)
    const [first, second] = await Promise.all([left.read(a, 0, length, position), right.read(b, 0, length, position)])
    if (first.bytesRead !== length || second.bytesRead !== length || !a.subarray(0, length).equals(b.subarray(0, length))) return false
  }
  return true
}

async function reusePackFiles(sourceGit: string, previousGit: string, metadata: string): Promise<Set<string>> {
  const reused = new Set<string>()
  for (const directory of [previousGit, join(previousGit, 'objects'), join(previousGit, 'objects', 'pack')]) {
    if (!(await lstat(directory).catch(missing))?.isDirectory()) return reused
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
  const sourcePack = join(sourceGit, 'objects', 'pack')
  for (const name of await readdir(sourcePack).catch(missing) ?? []) {
    const sourceFile = join(sourcePack, name)
    const previousFile = join(previousGit, 'objects', 'pack', name)
    const [wanted, candidate] = await Promise.all([lstat(sourceFile), lstat(previousFile).catch(missing)])
    if (
      !wanted.isFile()
      || !candidate?.isFile()
      || candidate.nlink !== 1
      || (uid !== undefined && candidate.uid !== uid)
      || candidate.size !== wanted.size
      || (candidate.dev === wanted.dev && candidate.ino === wanted.ino)
    ) continue
    const left = await open(sourceFile, constants.O_RDONLY | constants.O_NOFOLLOW)
    const right = await open(previousFile, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined)
    if (!right) {
      await left.close()
      continue
    }
    try {
      const fdStat = await right.stat()
      if (
        !fdStat.isFile()
        || fdStat.nlink !== 1
        || (uid !== undefined && fdStat.uid !== uid)
        || fdStat.size !== wanted.size
        || fdStat.dev !== candidate.dev
        || fdStat.ino !== candidate.ino
        || (fdStat.dev === wanted.dev && fdStat.ino === wanted.ino)
      ) continue
      if (!(await sameBytes(left, right, wanted.size))) continue
      const destination = join(metadata, 'objects', 'pack', name)
      await mkdir(join(metadata, 'objects', 'pack'), { recursive: true })
      await rename(previousFile, destination)
      const moved = await lstat(destination).catch(missing)
      if (!moved?.isFile() || moved.dev !== fdStat.dev || moved.ino !== fdStat.ino || moved.nlink !== 1) {
        await rm(destination, { force: true })
        continue
      }
      await right.chmod(wanted.mode & 0o777)
      await right.utimes(wanted.atimeMs / 1000, wanted.mtimeMs / 1000)
      reused.add(sourceFile)
    }
    finally {
      await Promise.all([left.close(), right.close()])
    }
  }
  return reused
}

/** Why a persistent provider workspace was kept or emptied. */
export type GitHubWorkspaceReuse = 'warm' | 'cold' | 'dirty' | 'missing-metadata' | (string & {})

/**
 * Prepares a provider workspace that stays between passes on one PR. Its Git metadata is always a
 * fresh sanitized copy of the trusted host checkout, so nothing a pass left in `.git` survives
 * except the host install's package-manager home. With `reuse`, ignored files such as node_modules
 * and build caches stay when the tracked tree already matches the head. Otherwise the workspace is
 * emptied and checked out again, and the next install links from the kept package store.
 * `reason` names why the caller did not ask for reuse.
 */
export async function preparePersistentGitHubPullRequestWorkspace(
  checkout: string,
  target: string,
  options: { signal?: AbortSignal, reuse?: boolean, reason?: string } = {},
): Promise<{ reused: boolean, reason: GitHubWorkspaceReuse }> {
  options.signal?.throwIfAborted()
  const { source, destination } = await separateCheckouts(checkout, target)
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_') || key === 'GH_TOKEN' || key === 'GITHUB_TOKEN') delete env[key]
  env.GIT_CONFIG_GLOBAL = '/dev/null'
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_TERMINAL_PROMPT = '0'
  const git: Git = async (cwd, args) => (await exec('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, env, signal: options.signal, maxBuffer: 64 * 1024 * 1024 })).stdout.trim()
  const remoteUrls = async (cwd: string) => {
    const urls: string[] = []
    for (const name of (await git(cwd, ['remote'])).split('\n').filter(Boolean)) {
      urls.push(`${name}=${await git(cwd, ['remote', 'get-url', '--all', name])}`, `${name}.push=${await git(cwd, ['remote', 'get-url', '--all', '--push', name])}`)
    }
    return urls
  }
  const expected = await git(source, ['rev-parse', 'HEAD'])
  const remotes = await remoteUrls(source)
  assertRemotesWithoutCredentials(remotes.flatMap(remote => remote.slice(remote.indexOf('=') + 1).split('\n')))
  const metadata = join(destination, '.git')
  const previous = `${destination}.previous-git`
  await rm(previous, { recursive: true, force: true })
  const existing = await lstat(metadata).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  let reason: GitHubWorkspaceReuse | undefined = !options.reuse ? options.reason ?? 'cold' : existing?.isDirectory() ? undefined : 'missing-metadata'
  const keep = async (name: string) => await rename(join(previous, name), join(metadata, name)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing) await rename(metadata, previous)
  try {
    const reused = existing ? await reusePackFiles(join(source, '.git'), previous, metadata) : new Set<string>()
    await cp(join(source, '.git'), metadata, { recursive: true, filter: path => !reused.has(path) })
    if (reused.size > 0) {
      for (const rel of ['', 'objects', join('objects', 'pack')]) {
        const sourceDir = rel ? join(source, '.git', rel) : join(source, '.git')
        const targetDir = rel ? join(metadata, rel) : metadata
        const info = await lstat(sourceDir).catch(missing)
        if (info?.isDirectory()) await chmod(targetDir, info.mode & 0o777)
      }
    }
    await rm(join(metadata, 'objects', 'info', 'alternates'), { force: true })
    await rm(join(metadata, 'hooks'), { recursive: true, force: true })
    await sanitizeProviderGitConfig(git, destination)
    await keep('vitehub-install-home')
    if (!reason) {
      await keep('vitehub-install.json')
      if (await git(destination, ['status', '--porcelain', '--untracked-files=all'])) reason = 'dirty'
    }
    if (reason) {
      await rm(join(metadata, 'vitehub-install.json'), { force: true })
      const entries = (await readdir(destination)).filter(entry => entry !== '.git')
      await removeTrees(entries.map(entry => join(destination, entry)))
      await git(destination, ['reset', '--hard', '--quiet', expected])
    }
    assertProviderCheckout(await git(destination, ['rev-parse', 'HEAD']) === expected && JSON.stringify(await remoteUrls(destination)) === JSON.stringify(remotes))
    await recordProviderCheckout(destination, expected)
  }
  catch (error) {
    await rm(metadata, { recursive: true, force: true })
    throw error
  }
  finally {
    await rm(previous, { recursive: true, force: true })
  }
  return { reused: !reason, reason: reason ?? 'warm' }
}
