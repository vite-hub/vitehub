import { execFile } from 'node:child_process'
import { chmod, cp, link, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { preparePersistentGitHubPullRequestWorkspace } from '../src/github/checkout.ts'

const exec = promisify(execFile)
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})
const git = async (cwd: string, ...args: string[]) => (await exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', ...args], { cwd })).stdout.trim()

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'vitehub-persistent-git-'))
  roots.push(root)
  const source = join(root, 'source')
  const target = join(root, 'work')
  await mkdir(source)
  await mkdir(target)
  await git(source, 'init', '-b', 'main')
  await git(source, 'remote', 'add', 'origin', 'https://github.com/acme/base.git')
  await writeFile(join(source, 'file'), 'base\n'.repeat(4096))
  await git(source, 'add', '.')
  await git(source, 'commit', '-m', 'base')
  await git(source, 'repack', '-adq')
  const sourcePack = join(source, '.git', 'objects', 'pack')
  const targetPack = join(target, '.git', 'objects', 'pack')
  const pack = (await readdir(sourcePack)).find(name => name.endsWith('.pack'))!
  const prepare = () => preparePersistentGitHubPullRequestWorkspace(source, target, { reuse: true })
  await prepare()
  return { root, source, target, sourcePack, targetPack, pack, prepare }
}

async function expectFreshPacks(sourcePack: string, targetPack: string) {
  const names = (await readdir(sourcePack)).sort()
  expect((await readdir(targetPack)).sort()).toEqual(names)
  for (const name of names) {
    const [wanted, actual] = await Promise.all([stat(join(sourcePack, name)), stat(join(targetPack, name))])
    expect(actual.ino).not.toBe(wanted.ino)
    expect(actual.nlink).toBe(1)
    expect(actual.mode).toBe(wanted.mode)
    expect(await readFile(join(targetPack, name))).toEqual(await readFile(join(sourcePack, name)))
  }
}

it('keeps identical pack files from the previous pass with the host clone mode and mtime', async () => {
  const { source, target, sourcePack, targetPack, pack, prepare } = await fixture()
  for (const rel of ['', 'objects', join('objects', 'pack')]) {
    await chmod(rel ? join(source, '.git', rel) : join(source, '.git'), 0o700)
  }
  const sourceStat = await stat(join(sourcePack, pack))
  const previousPath = join(targetPack, pack)
  const previous = await stat(previousPath)
  await chmod(previousPath, 0o600)
  const skewed = new Date(1_700_000_000_000)
  await utimes(previousPath, skewed, skewed)
  const pinned = await open(previousPath, 'r')
  try {
    expect(await prepare()).toEqual({ reused: true, reason: 'warm' })
    const after = await stat(previousPath)
    expect(after.ino).toBe(previous.ino)
    expect(Math.abs(after.mtimeMs - sourceStat.mtimeMs)).toBeLessThanOrEqual(1)
  }
  finally {
    await pinned.close()
  }
  for (const rel of ['', 'objects', join('objects', 'pack')]) {
    const dirMode = (await stat(rel ? join(target, '.git', rel) : join(target, '.git'))).mode & 0o777
    expect(dirMode).toBe(0o700)
  }
  await expectFreshPacks(sourcePack, targetPack)
  await exec('git', ['fsck', '--connectivity-only'], { cwd: target })
  expect(await git(target, 'rev-parse', 'HEAD')).toBe(await git(source, 'rev-parse', 'HEAD'))
})

it('copies again a pack the previous pass changed without changing its size', async () => {
  const { target, sourcePack, targetPack, pack, prepare } = await fixture()
  const file = join(targetPack, pack)
  const bytes = await readFile(file)
  bytes[bytes.length - 1] ^= 0xFF
  await chmod(file, 0o600)
  await writeFile(file, bytes)
  const tampered = await stat(file)
  await prepare()
  expect((await stat(file)).ino).not.toBe(tampered.ino)
  await expectFreshPacks(sourcePack, targetPack)
  await exec('git', ['fsck', '--connectivity-only'], { cwd: target })
})

it('copies again a pack the previous pass made unreadable', async () => {
  const { target, sourcePack, targetPack, pack, prepare } = await fixture()
  await chmod(join(targetPack, pack), 0o000)
  expect(await prepare()).toEqual({ reused: true, reason: 'warm' })
  await expectFreshPacks(sourcePack, targetPack)
  await exec('git', ['fsck', '--connectivity-only'], { cwd: target })
})

it('never moves a symlinked or hard-linked pack, or packs behind a symlinked directory', async () => {
  const { root, target, sourcePack, targetPack, pack, prepare } = await fixture()
  const outside = join(root, 'outside')
  await mkdir(outside)
  await cp(join(sourcePack, pack), join(outside, 'symlinked.pack'))
  await cp(join(sourcePack, pack), join(outside, 'hardlinked.pack'))
  await rm(join(targetPack, pack))
  await symlink(join(outside, 'symlinked.pack'), join(targetPack, pack))
  await prepare()
  await expectFreshPacks(sourcePack, targetPack)
  await rm(join(targetPack, pack))
  await link(join(outside, 'hardlinked.pack'), join(targetPack, pack))
  await prepare()
  await expectFreshPacks(sourcePack, targetPack)
  const objects = join(target, '.git', 'objects')
  await rename(objects, join(outside, 'objects'))
  await symlink(join(outside, 'objects'), objects)
  await prepare()
  await expectFreshPacks(sourcePack, targetPack)
  expect((await readdir(outside)).sort()).toEqual(['hardlinked.pack', 'objects', 'symlinked.pack'])
  expect((await readdir(join(outside, 'objects', 'pack'))).sort()).toEqual((await readdir(sourcePack)).sort())
  expect((await stat(join(outside, 'hardlinked.pack'))).nlink).toBe(1)
  await exec('git', ['fsck', '--connectivity-only'], { cwd: target })
})

it('drops packs the host clone no longer has', async () => {
  const { source, target, sourcePack, targetPack, pack, prepare } = await fixture()
  await writeFile(join(targetPack, 'pack-0000000000000000000000000000000000000000.pack'), 'stale')
  await writeFile(join(source, 'file'), 'next\n'.repeat(4096))
  await git(source, 'commit', '-am', 'next')
  await git(source, 'repack', '-adq')
  expect(await readdir(sourcePack)).not.toContain(pack)
  await prepare()
  await expectFreshPacks(sourcePack, targetPack)
  await exec('git', ['fsck', '--connectivity-only'], { cwd: target })
})
