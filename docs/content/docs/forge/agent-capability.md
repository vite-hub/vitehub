---
title: Forge capability
seo.title: "Forge Agent capability: repo and PR tools"
description: Give an Agent tools to read and update repositories, pull requests, issues, and CI checks on GitHub, GitLab, and Forgejo.
navigation.title: Agent capability
navigation.order: 5
icon: i-lucide-git-pull-request
---

`forge()` gives an Agent normalized tools for repositories, issues, pull requests, discussions, and CI checks on GitHub, GitLab, or Forgejo. Application code uses [`useForge()`](/docs/forge/server-api).

## Add the Capability

Install Forge in your Agent app:

```sh
pnpm add @vite-hub/forge
```

Import `forge` from `vite-hub/agent/capabilities`. Start in read mode (`mode: 'read'`, the default) and switch to `mode: 'write'` only when the Agent must modify threads, labels, reviews, or checks:

```ts [server/agents/reviewer.ts]
import { defineAgent } from 'vite-hub/agent'
import { forge } from 'vite-hub/agent/capabilities'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  capabilities: [
    forge({
      mode: 'write',
      repositories: ['acme/app'],
    }),
  ],
})
```

For a self-hosted GitLab, Forgejo, or GitHub Enterprise Server instance, pass `forge` and `baseUrl`:

```ts [server/agents/gitlab-reviewer.ts]
import { defineAgent } from 'vite-hub/agent'
import { forge } from 'vite-hub/agent/capabilities'

export default defineAgent({
  driver: { model: 'openai/gpt-5.1-mini' },
  capabilities: [
    forge({
      forge: 'gitlab',
      baseUrl: 'https://gitlab.example.com',
      repositories: ['platform/team/api'],
    }),
  ],
})
```

Capability options do not accept credentials. For GitHub, `forge()` first uses [forge access from the Agent's `github()` Channel](/docs/agents/github-pull-requests#forge-access-for-git-and-drivers) if it supplies a token for the target repository and host. If it does not, or if you use another provider, `forge()` reads credentials from [Server Env](/docs/forge/configure).

## Tools and operations

Read mode exposes `forge_read_thread`, `forge_list_threads`, `forge_list_comments`, `forge_list_reviews`, `forge_list_files`, `forge_list_checks`, `forge_read_file`, `forge_list_ci_runs`, and `forge_read_ci_log` (Forgejo hides CI run, CI log, and check rerun tools).

Write mode adds `forge_comment`, `forge_label`, `forge_review`, `forge_report_check`, `forge_rerun_check`, and `forge_open_thread`. `forge_close` and `forge_merge` are exposed only when listed in `operations`. Listing a write operation in read mode fails at definition time and in TypeScript.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `forge` | `'github' \| 'gitlab' \| 'forgejo'` | `'github'` | Target Forge provider. |
| `baseUrl` | `string` | provider default | Custom API base (GitHub Enterprise `/api/v3`) or instance root (GitLab, Forgejo). |
| `mode` | `'read' \| 'write'` | `'read'` | Enables write tools when set to `'write'`. |
| `operations` | `readonly ForgeOperation[]` | all read ops, or all non-destructive write ops | Explicit subset of operations to expose (`close` and `merge` require explicit inclusion). |
| `repositories` | `readonly string[]` | pull request context | Allowed exact `owner/repo` names or `owner/*` patterns. |
| `maxOutputLength` | `number` | `20000` | Character limit per file, patch, and CI log result. |
| `policy` | `ForgeToolPolicy` | approval for `close`, `merge`, and review approval | Overrides the approval policy for all write tools in write mode. |

## Security and limits

- Attach at most one `forge()` Capability per Agent.
- Without `repositories`, the Capability reads the triggering pull request repository; other runs fail with `AGENT_R0943`.
- Treat returned comments, descriptions, files, and CI logs as untrusted input.
- `forge()` provides no search tool, Git checkout, or repository file writes.

## Related pages

- [Forge capability reference](/docs/agents/capabilities/forge)
- [Forge configuration](/docs/forge/configure)
- [Forge server API](/docs/forge/server-api)
