import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareGitHubPullRequestWorkspace } from '../src/github/checkout.ts'
import { git, pullRequestGitFixture as fixture } from './support/git.ts'

it.each(['--local', '--worktree'] as const)('strips explicit Git passwords from %s configuration', async (scope) => {
  const { source, target } = await fixture()
  if (scope === '--worktree') await git(source, 'config', 'extensions.worktreeConfig', 'true')
  const passwords = ['sendemail.smtpPass', 'sendemail.work.smtpPass', 'imap.pass']
  for (const key of passwords) {
    await git(source, 'config', scope, key, 'host-password-secret')
  }
  await prepareGitHubPullRequestWorkspace(source, target)
  for (const key of passwords) {
    await expect(git(target, 'config', scope, '--get', key)).rejects.toThrow()
    expect(await git(source, 'config', scope, '--get', key)).toBe('host-password-secret')
  }
  const configFile = scope === '--local' ? 'config' : 'config.worktree'
  expect(await readFile(join(target, '.git', configFile), 'utf8')).not.toContain('host-password-secret')
})

