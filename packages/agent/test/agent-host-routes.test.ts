import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentHostRoutes } from '../src/host-routes-vite.ts'

async function configure(options: Parameters<typeof agentHostRoutes>[0], config: import('vite').UserConfig) {
  const hook = agentHostRoutes(options).config
  if (typeof hook !== 'function') throw new Error('Expected a config hook')
  return await hook.call({} as never, config, { command: 'build', mode: 'production' })
}

it('generates read-only health and workspace handlers from named module exports', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-host-routes-'))
  try {
    const result = await configure({ entry: 'agent.ts', health: 'health', workspace: 'workspace' }, { root })
    expect(result).toMatchObject({ nitro: { handlers: [
      { route: '/api/health', method: 'GET' },
      { route: '/api/health', method: 'HEAD' },
      { route: '/_vitehub/api/invocations/:id/workspace', method: 'GET' },
      { route: '/_vitehub/api/invocations/:id/workspace', method: 'HEAD' },
    ] } })
    expect(await configure({ entry: 'other.ts', health: { exportName: 'default', route: '/status' } }, { root })).not.toEqual(result)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('serves the generated routes as Fetchable modules behind a base URL', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-host-fetchable-'))
  try {
    await writeFile(join(root, 'agent.ts'), [
      'export const health = async () => ({ status: "ok" })',
      'export const workspace = (id: string, path?: string) => Response.json({ id, path })',
    ].join('\n'))
    const result = await configure({ entry: 'agent.ts', health: 'health', workspace: 'workspace' }, { root })
    const handlers = (result as { nitro: { handlers: { handler: string }[] } }).nitro.handlers
    const healthRoute = (await import(pathToFileURL(handlers[0]!.handler).href)).default
    const workspaceRoute = (await import(pathToFileURL(handlers[2]!.handler).href)).default

    const health = await healthRoute.fetch(new Request('https://example.test/api/health'))
    const workspace = await workspaceRoute.fetch(new Request('https://example.test/base/_vitehub/console/invocations/run%201/workspace/?path=src/index.ts'))
    const ambiguous = await workspaceRoute.fetch(new Request('https://example.test/_vitehub/console/invocations/run/workspace?path=a&path=b'))

    expect(await health.json()).toEqual({ status: 'ok' })
    expect(await workspace.json()).toEqual({ id: 'run%201', path: 'src/index.ts' })
    expect(await ambiguous.json()).toEqual({ id: 'run' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each([
  { health: { exportName: 'health', route: 'relative' } },
  { health: { exportName: 'health', route: '/health?x' } },
  { health: 'bad;name' },
  { workspace: { exportName: 'workspace', route: '/workspace' } },
  { health: { exportName: 'health', route: '/:id' }, workspace: { exportName: 'workspace', route: '/:id' } },
])('rejects malformed or colliding route configuration', async configured => {
  await expect(configure({ entry: 'agent.ts', ...configured }, {})).rejects.toThrow()
})

it('registers the configured Workspace inspector at host startup without replacing other routes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-host-inspector-'))
  const route = `/host-${crypto.randomUUID()}/:id/workspace`
  try {
    await mkdir(join(root, 'node_modules/@vite-hub'), { recursive: true })
    await symlink(process.cwd(), join(root, 'node_modules/@vite-hub/agent'), 'dir')
    await writeFile(join(root, 'agent.ts'), 'export const workspace = (id, path) => Response.json({ id, path })')
    const result = await configure({ entry: 'agent.ts', workspace: { exportName: 'workspace', route } }, { root })
    const plugins = (result as { nitro: { plugins: string[] } }).nitro.plugins
    expect(plugins).toHaveLength(1)
    const { stdout } = await promisify(execFileCallback)(process.execPath, ['--input-type=module', '--eval', `
      import plugin from ${JSON.stringify(pathToFileURL(plugins[0]!).href)}
      import { getAgentHostWorkspaceInspector, agentHostWorkspaceRoute } from '@vite-hub/agent/server'
      plugin()
      const response = await getAgentHostWorkspaceInspector(${JSON.stringify(route)})('retained-run', 'src/index.ts')
      console.log(JSON.stringify({ result: await response.json(), defaultRegistered: Boolean(getAgentHostWorkspaceInspector(agentHostWorkspaceRoute)) }))
    `], { cwd: root, timeout: 10_000 })
    expect(JSON.parse(stdout)).toEqual({ result: { id: 'retained-run', path: 'src/index.ts' }, defaultRegistered: false })
  } finally { await rm(root, { recursive: true, force: true }) }
}, 15_000)
