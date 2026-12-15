---
title: Skills
description: Give an Agent a Skill file from the Workspace or from an external Source, and check that the Agent loads it.
navigation.title: Skills
navigation.order: 160
navigation.group: Capabilities
icon: i-lucide-scroll-text
---

A Skill is a `SKILL.md` file that tells an Agent how to do a task. `skills()` gives an Agent a Skill from the [Workspace](/docs/workspace) (the Agent's files) or an external [Source](/docs/source). It adds no tools unless you set `shellExecution`, which gives model-backed Agents the Workspace Shell tools in that mode. App code uses the [Workspace server API](/docs/workspace/server-api) and [Source server API](/docs/source/server-api).

A Skill for one Agent needs no Capability. See [Bundle Skills with one Agent](#bundle-skills-with-one-agent).

## Configure a Skill

::copy-prompt
Give an Agent of this app a Skill with the `skills()` Capability, and keep its other Capabilities. Follow https://vitehub.dev/docs/agents/capabilities/skills#configure-a-skill
::

The default path is `skills/SKILL.md`. Pass `path` for another location.

```ts [server/agents/support.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import { skills } from 'vite-hub/agent/capabilities'

export default defineAgent({
  driver: { model },
  workspace,
  capabilities: [
    skills(),
  ],
})
```

Mount a remote Source when the Skill is outside the project:

```ts [server/agents/review/browser.ts] fragment
import { defineAgent } from 'vite-hub/agent'
import { skills } from 'vite-hub/agent/capabilities'
import { github } from 'vite-hub/workspace'

export default defineAgent({
  driver: { model },
  workspace: { name: 'review', mode: 'write' },
  capabilities: [
    skills({
      path: 'skills/agent-browser',
      source: github({
        repo: 'vercel/vercel-plugin',
        root: 'skills/agent-browser',
        include: ['SKILL.md', 'references/**', 'templates/**'],
        materialize: 'build',
      }),
      shellExecution: 'write',
    }),
  ],
})
```

For more Skills, give each extra `skills()` call a unique `id` starting with `skills.`, such as `skills.browser`. Duplicate ids fail at definition time. Inspection uses the `skills` id or `skills.` prefix to check instruction coverage.

## Pin a Skill revision

Use `skillSource()` when a service returns a whole Skill folder in one response. Give it the expected Skill name and an immutable revision. The loader returns the revision **from the response** and the files by relative path. For example, `readRelease()` below is the app's client for its private library.

```ts [server/agents/review.ts] fragment
import { skills } from 'vite-hub/agent/capabilities'
import { skillSource } from 'vite-hub/skills'

const release = skills({
  path: 'skills/release',
  source: skillSource({
    name: 'release',
    revision: 'v3',
    async load({ revision, signal }) {
      const result = await readRelease(revision, { signal })
      return { revision: result.id, files: result.files }
    },
  }),
})
```

The file map includes `SKILL.md` and can include text or bytes such as `references/checklist.md` or `assets/logo.png`. Each reader loads the folder once, when the Workspace prepares the startup Source or first reads it. ViteHub checks the revision, folder name, frontmatter and paths before it exposes a file. The build does not call the loader.

Open **Skills** in the Console and select an Agent to check its pinned revisions. Inspection shows the Skill name, revision and mount path without loading any files. If you also bundle a copy, the file preview shows the bundled files.

Keep credentials inside the loader. Use a revision unique to this library and publication. A revision is an identifier supplied by the library, not a content signature. An installed snapshot can remain in the Workspace after the library revokes access.

### Change a revision without a deployment

To let someone with write access to **Skills** change the revision, add `revisions` to `skillSource()`. Use the Agent name shown in Console and a persistent store such as [KV](/docs/kv). The app supplies the list of revisions it trusts. The loader must fetch the requested revision.

```ts [server/agents/review.ts] fragment
import { kv } from 'vite-hub/kv'
import { skillSource } from 'vite-hub/skills'

const source = skillSource({
  name: 'release',
  revision: 'v3',
  revisions: {
    agent: 'review',
    store: kv,
    list: () => listReleaseIds(),
  },
  async load({ revision, signal }) {
    const result = await readRelease(revision, { signal })
    return { revision: result.id, files: result.files }
  },
})
```

Select a revision and click **Apply**. ViteHub checks the list again and validates the whole folder before saving the selection. **Roll back** restores the previous revision if the library still lists it. New Workspace readers use the saved revision. Existing readers and installed snapshots can keep the earlier files.

The store keeps one selection per Agent and Skill name. A child Agent that inherits the same Source follows its parent. To let the child select a different revision, override the Capability with the same id and set `revisions.agent` to the child name. Fixed pins and `skills:read` access stay read-only.

The same operations are available as `skills.inspect` and `skills.select`. Pass the Agent name, mount path, current revision as `expected` and target `revision` to `skills.select`. Refresh the list if another editor changed the revision.

## Bundle Skills with one Agent

::copy-prompt
Bundle a Skill with an Agent in this app by using an Agent folder and putting `skills/<name>/SKILL.md` next to its `agent.ts` or `index.ts` entry, without adding `skills()`. Follow https://vitehub.dev/docs/agents/capabilities/skills#bundle-skills-with-one-agent
::

A Skill owned by one Agent does not need this Capability. Make the Agent a folder with an `agent.ts`, `agent.js`, `index.ts`, or `index.js` entry file (`c` and `m` variants work), and put `skills/` next to it. ViteHub finds and materializes those files. A flat file such as `server/agents/support.ts` does not.

```txt
server/agents/support/
  agent.ts
  skills/
    refunds/
      SKILL.md
```

The Skills section of the Console lists these files for each Agent.

## How Skills are loaded

- Before the Driver runs, ViteHub checks that the path, a folder or a `SKILL.md` file, exists in the Workspace.
- With `source`, ViteHub adds the Source to the Workspace at definition time, mounted at `path`, even when the Source helper has its own default mount. It loads and inspects like any Workspace Source. `skills()` fetches nothing at run time.
- For Provider Drivers, `skills()` adds the Skill folder to the Provider Workspace session, with no instructions or tools.
- `shellExecution` gives model-backed and custom-run-backed Agents the Workspace Shell tools. With `'write'`, Shell changes are saved back to the Workspace.

### Instruction coverage

Tell the model when to use the Skill in the Agent Driver Instructions or deterministic imported instruction Markdown, inside a `::skill{path="..."}` block. For model-backed and custom-run-backed Agents, inspection warns when a Skill has no block. Provider-backed Agents get no warning.

## Requirements

- An explicit Workspace with read access to the configured Skill path. `shellExecution: 'write'` requires write access.
- For a Skill folder, a Source that holds folders: `skillSource()`, `github()`, `custom()`, or a root-confined `glob()`. File Sources hold one root-confined file.

## Security and approval

`skills()` has no `policy` option. The Agent follows a Skill, so point a Skill Source only at a repository and root you control or review.

> [!WARNING]
> `shellExecution` tools are not limited to the Skill folder. `'read'` can read the whole visible Workspace. `'write'` can also change any path Workspace rules allow, without approval.

## Driver support

| Agent Driver | Support |
| --- | --- |
| Model-backed | Checks the Skill path. Reads the Skill through Workspace tools when available. Gets Shell tools with `shellExecution`. |
| Provider-backed | Mounts the Skill into the Provider Workspace session. No Shell tools, even with `shellExecution`. |
| Custom-run-backed | Checks the Skill path before `driver.run`. Gets Shell tools in `driver.run({ tools })` with `shellExecution`. |

## Verify the Skill

1. Run `vitehub agent get <name> --json` and check that the metadata shows the normalized `path` and `skillPath`, plus `sourceKey` with `source`.
2. Clear any `instruction-coverage:skill:<path>` entry in `warnings` with a `::skill{path="<path>"}` block.
3. Remove the Skill file and check that the run fails before the model runs, with a Workspace path requirement error.

To try this, enable the Workspace with `vitehub({ agent: true, workspace: true })` (see [Workspace context](/docs/agents/workspace-context#add-a-read-only-workspace)). With the default Local Store, create `.vitehub/workspaces/support/skills/review/SKILL.md` and use this Agent:

```ts [server/agents/support.ts]
import { defineAgent } from 'vite-hub/agent'
import { skills } from 'vite-hub/agent/capabilities'

export default defineAgent({
  driver: {
    model: 'openai/gpt-5.1-mini',
    instructions: [
      '::skill{path="skills/review"}',
      'Use the review Skill.',
      '::',
    ],
  },
  workspace: { name: 'support' },
  capabilities: [
    skills({ path: 'skills/review' }),
  ],
})
```

Start the Vite development server and inspect the Capability:

```bash [Terminal]
pnpm vitehub agent get support --json \
  | jq '.capabilities[] | select(.id == "skills") | .metadata'
```

The output has the normalized paths:

```json
{
  "path": "skills/review",
  "skillPath": "skills/review/SKILL.md"
}
```

Delete `.vitehub/workspaces/support/skills/review/SKILL.md` and run `pnpm vitehub agent dev --agent support --prompt "check"`. It must stop before the model runs with `skills() requires workspace path skills/review/SKILL.md`.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `path` | `string` | `"skills"` | Required folder or `SKILL.md` path. A folder means `<path>/SKILL.md`. |
| `id` | `string` | `"skills"` | Capability id. Use a unique one, such as `skills.browser`, for each extra Skill. |
| `shellExecution` | `"read" \| "write"` | none | Shell mode for model-backed and custom-run-backed Agents. |
| `source` | `WorkspaceSourceInput` | none | Source to mount at the Skill folder. |
| `sourceKey` | `string` | derived from `path` | Source key, such as `skill.agent-browser` for `skills/agent-browser`. |

## Related pages

- [Workspace primitive](/docs/workspace)
- [Source primitive](/docs/source)
- [Agent instructions](/docs/agents/instructions)
- [workspaceShell()](/docs/workspace/agent-capability)
- [Official Capabilities](/docs/agents/capabilities/official)
