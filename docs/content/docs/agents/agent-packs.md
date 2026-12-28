---
title: Agent packs
description: Seal an Agent into hash-pinned JSON that any ViteHub host can load, check, and run.
navigation.order: 76
navigation.group: Operate
icon: i-lucide-package
navigation.kind: Guide
---

An Agent pack is the portable form of an Agent Definition: plain JSON with a content hash. You can store it, review it, and load it on another host. A pack holds data only. It holds no function.

A pack has:

- The Driver kind and its JSON options.
- [Capabilities](/docs/agents/capabilities) by name and plugins by reference. A plugin uses the Agent Plugins layout (`plugin.json`, `skills/`, `mcp.json`, `hooks.json`) and a content hash.
- `setup`: ordered steps that prepare the environment (`clone`, `install`, `run`). A `clone` step names a full commit hash, not a branch.
- `permissions`: the network policy. The default is `"deny-all"`.
- `budget` and `output`: a token or cost limit, and a JSON Schema that the result must match.

## Seal a pack

```ts [scripts/seal-reviewer.ts]
import { definePack } from 'vite-hub/agent/pack'

const pack = await definePack(
  {
    name: 'reviewer',
    driver: { kind: 'codex', options: { model: 'gpt-6-astra' } },
  },
  {
    setup: [
      { kind: 'clone', repo: 'https://github.com/example/app', commit: 'b'.repeat(40) },
      { kind: 'install', packageManager: 'pnpm', frozen: true },
    ],
    permissions: { network: { allow: ['registry.npmjs.org'] } },
    budget: { usd: 2, mode: 'enforce' },
    output: { schema: { type: 'object', required: ['verdict'], properties: { verdict: { type: 'string' } } } },
  },
)

console.log(pack.hash)
```

`pack.hash` covers every other field. Key order does not change it.

## Load a pack

Pin the hash when you review the pack. `loadPack()` computes the hash again and does not load a pack that differs, even when someone edited its `hash` field too.

```ts [server/load-reviewer.ts]
import { loadPack } from 'vite-hub/agent/pack'

export async function loadReviewer(json: string, pinnedHash: string) {
  const { agent, pack } = await loadPack(json, {
    expectedHash: pinnedHash,
    host: 'vercel',
  })
  return { agent, setup: pack.setup, network: pack.permissions.network }
}
```

`loadPack()` rebuilds the Agent. It does not run `setup`, fetch plugins, or enforce `permissions`: the host that runs the pack does. A pack that names a Capability needs a factory for it in `capabilities`.

## Choose where it runs

The pack does not choose its host. Whoever runs it passes `host`: `vercel`, `cloudflare`, `container`, `crabbox`, or `trusted-host`. A pack is third-party unless you pass `origin: 'first-party'`, and a third-party pack never loads for `trusted-host`, because it would run with the authority of the app.

`setupHash` changes only when `setup` or `permissions` change. A queue can prepare one environment, snapshot it where the host has snapshots, and start many Invocations from it. A host without snapshots runs `setup` again for each start.

## Errors

| Code | Cause |
| --- | --- |
| `AGENT_PACK_INVALID` | The JSON does not match the pack format. |
| `AGENT_PACK_HASH_MISMATCH` | The content does not match the pinned hash. |
| `AGENT_PACK_UNTRUSTED_HOST` | A third-party pack was loaded for `trusted-host`. |
| `AGENT_PACK_CAPABILITY_UNKNOWN` | The pack names a Capability that `loadPack()` has no factory for. |

## Limits

A pack covers provider Drivers (`codex`, `claude-code`, `gemini`, and the other harness Drivers). It cannot hold a model object, a `run` function, hooks, or channels. Those are code, and code is not hash-pinned data.
