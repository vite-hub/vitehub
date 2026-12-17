---
title: MCP server API
description: Define MCP tools, collect feedback, serve prompts and resources, and run hooks for each request.
navigation.title: Server API
navigation.order: 4
icon: i-lucide-code-2
---

Import the helpers on this page from `vite-hub/mcp`. It re-exports `@vite-hub/mcp`.

## Define a tool

Put one tool definition in each file of `server/mcp/tools/` as its default export. The tool name is the file path below `mcp/tools/` without the extension.

```ts [server/mcp/tools/add.ts]
import { defineMcpTool } from 'vite-hub/mcp'
import { z } from 'zod'

export default defineMcpTool({
  description: 'Add two numbers.',
  input: z.object({ a: z.number(), b: z.number() }),
  handler: ({ a, b }) => ({ sum: a + b }),
})
```

| Option | Use |
| --- | --- |
| `description` | What the tool does and when an Agent calls it. Agents read it to pick the tool. Required. |
| `title` | A short name for people, such as "List drops". |
| `input` | The arguments: a Standard Schema that also gives its JSON Schema, such as a Zod 4 object or a Valibot schema in `toStandardJsonSchema()`. `tools/list` shows its JSON Schema. |
| `output` | The shape of the result: a Standard Schema with a Standard JSON Schema, like `input`. `tools/list` shows its JSON Schema as `outputSchema`. See [Type the result](#type-the-result). |
| `annotations` | The MCP tool annotations that clients read before a call: `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint`. |
| `_meta` | Metadata that `tools/list` shows for the client, not the model, such as `{ ui: { resourceUri } }`. See [Show a UI in the chat](#show-a-ui-in-the-chat). |
| `access` | Set `'public'` to let anyone call the tool without sign-in, with `mcp.auth: 'optional'` or on `mcp.publicRoute`. Without one of them, the server fails with `MCP_R0001`. See [Public tools](/docs/mcp/configure#let-anyone-call-some-tools). |
| `scopes` | The OAuth scopes that a signed-in caller needs, such as `['lessons:write']`. With `auth: true`, a caller without them does not see the tool, and a call gets `403` with an `insufficient_scope` challenge. With `auth: 'optional'`, a call gets a tool error with that challenge. |
| `handler` | Runs the call. |

The server checks the arguments with `input` before the handler runs. Invalid arguments are a tool error for protocol `2025-11-25` and newer, or JSON-RPC `-32602` for older revisions.

## Write the handler

The handler gets the checked input and `{ event, caller, meta, elicit }`:

- `event` is the H3 event of the MCP request. `event.req` is the web `Request`.
- `caller` is the signed-in caller when `mcpOAuth()` protects the server, else `undefined`. It has the Auth `user`, the approved `scopes`, the OAuth `clientId`, and the `clientName`, such as `Claude Code`. The server reads the user again for each request, so a deleted or banned person has no access.
- `meta` is the `_meta` of the `tools/call` request, such as a progress token or the id of a conversation, or `undefined` when the client sent no object. It is data of the client: do not trust it.
- `elicit` asks the person for values in the middle of the call. See [Ask the person for values](#ask-the-person-for-values).

The return value becomes the tool result:

| Return | Result |
| --- | --- |
| A string | One text block. |
| `{ content: [...] }` | The MCP content blocks as they are, such as an image, with `structuredContent`, `isError`, and `_meta` when you set them. |
| Another value | JSON text. An object is also the `structuredContent`. |

## Collect feedback

An agent might finish a task with 50 calls because a tool accepts only one item at a time. To hear about limitations even when the agent finds a workaround, add `server/mcp/tools/report_limitation.ts`. This example saves each report in [KV](/docs/kv/get-started).

```ts [server/mcp/tools/report_limitation.ts]
import { kv } from 'vite-hub/kv'
import { defineMcpFeedbackTool } from 'vite-hub/mcp'

export default defineMcpFeedbackTool({
  async handler(report) {
    const [error] = await kv.set(`feedback:${crypto.randomUUID()}`, report)
    if (error) throw error
  },
})
```

`defineMcpFeedbackTool()` requires a handler. It receives the validated `McpFeedbackReport` and the [tool context](#write-the-handler). The tool replies `Feedback received.` after the handler succeeds. Return a string to change the reply. [Throw an error](#report-an-error) if the destination refuses the report.

| Field | What the client sends |
| --- | --- |
| `feedback_type` | Required. One of `missing_capability`, `issue`, `praise`, or `other`. |
| `summary` | Required. A short description, up to 2,048 characters. |
| `details` | What the agent needed and what it tried, up to 2,048 characters. |
| `tool_name` | The affected tool, up to 256 characters. |
| `task_completed` | Whether the agent finished the task, as a boolean. |

The tool rejects blank strings and extra fields. Its default description asks clients to omit sensitive data. Treat reports as untrusted text. Set `description`, `title`, `access`, `scopes`, and `annotations` as for [other tools](#define-a-tool). The default `readOnlyHint` is `false`. If your destination is unavailable, omit the tool in [`resolveTools`](#change-the-tools-for-each-request) to prevent both discovery and calls.

### Ask for feedback when an agent connects

The tool description reaches agents through `tools/list`. To ask for feedback in `initialize` too, include `mcpFeedbackInstructions()` in your server instructions.

```ts
import { mcpFeedbackInstructions } from 'vite-hub/mcp'

const instructions = [
  'Start with search_recipes.',
  mcpFeedbackInstructions(),
].join('\n')
```

Set `mcp.instructions` to this string. If the file is `send_feedback.ts`, use `mcpFeedbackInstructions('send_feedback')`. The text asks the agent to call the tool only if listed, once per problem, even after a workaround. It asks the agent to omit sensitive data and continue the task if reporting fails. The agent decides whether to send a report.

### Send reports to PostHog

With [`@posthog/mcp`](https://www.npmjs.com/package/@posthog/mcp) and `posthog-node` installed, use this file in place of the KV example. Set `POSTHOG_PROJECT_TOKEN` on the server. Keep the tool name in sync with the file name.

```js [server/mcp/tools/report_limitation.mjs]
import { PostHogMCP } from '@posthog/mcp'
import { defineMcpFeedbackTool } from 'vite-hub/mcp'

const toolName = 'report_limitation'
const posthog = new PostHogMCP(process.env.POSTHOG_PROJECT_TOKEN, {
  collectFeedback: { toolName },
})

export default defineMcpFeedbackTool({
  async handler(input, { caller }) {
    const { feedbackReport } = posthog.prepareToolCall(toolName, input)
    posthog.captureFeedback({ distinctId: caller?.user.id, report: feedbackReport })
    await posthog.flush()
  },
})
```

Let ViteHub list the tool once. PostHog queues a `$mcp_feedback` event. Wait for `flush()` before replying so hosts such as Cloudflare Workers keep the request alive while the SDK sends the event. Skip this tool in any `onToolCall` hook that records tool calls to avoid counting the report twice.

## Type the result

Set `output` to tell clients the shape of `structuredContent`. The handler returns an object, or a `{ content }` result with `structuredContent`, and TypeScript checks it against the schema. A `content` field alone is part of the object that the schema checks.

```ts [server/mcp/tools/add.ts]
import { defineMcpTool } from 'vite-hub/mcp'
import { z } from 'zod'

export default defineMcpTool({
  description: 'Add two numbers.',
  input: z.object({ a: z.number(), b: z.number() }),
  output: z.object({ sum: z.number() }),
  handler: ({ a, b }) => ({ sum: a + b }),
})
```

The server checks the result with the schema and sends the value that the schema outputs as `structuredContent`. It also uses that value as JSON text unless the handler supplies its own content blocks. A value that does not match is a server bug. The server logs it, the Agent reads `<name> failed on the server.`, and `onToolCall` gets the error. A result with `isError: true` is not checked.

## Report an error

Throw an error with a 4xx `status`, such as H3's `HTTPError`, to tell the Agent what to fix. The Agent reads its message as a tool error. Other errors are logged, and the Agent reads only `<name> failed on the server.`

To show a message that has no 4xx meaning, such as "Retry in a few minutes.", throw `McpToolError`. Throw it anywhere under the handler, with any `status`:

```ts [server/mcp/tools/export_report.ts]
import { defineMcpTool, McpToolError } from 'vite-hub/mcp'

declare function startExport(): Promise<string>

export default defineMcpTool({
  description: 'Start the monthly export.',
  async handler() {
    try {
      return await startExport()
    }
    catch (cause) {
      throw new McpToolError('The export service is busy. Retry in a few minutes.', { cause })
    }
  },
})
```

The Agent reads the handler's message as a tool error with `isError: true`, and the server does not log it. `onToolCall` still gets the handler's error as `error`, with its `cause`. This behavior applies to errors from the handler, not input or output validation. Do not put secrets or internal details in the message: the Agent and the person read it. A result that does not match `output` stays hidden.

## Ask the person for values

`elicit(form, { message })` shows a form to the person in the MCP client, such as Claude or Cursor, and waits for the answer. MCP calls this elicitation. The form is a `defineForm()` form of `vite-hub/forms`, or a Standard Schema of a flat object, such as a Zod object:

```ts [server/mcp/tools/share_drop.ts]
import { defineMcpTool } from 'vite-hub/mcp'
import { z } from 'zod'

const Invite = z.object({
  email: z.email().describe('The email of your teammate.'),
  role: z.enum(['viewer', 'editor']),
})

export default defineMcpTool({
  description: 'Share a drop with a teammate. Asks the person who gets access.',
  input: z.object({ drop: z.string() }),
  handler: async ({ drop }, { elicit }) => {
    const [error, answer] = await elicit(Invite, { message: `Who gets access to ${drop}?` })
    if (error) return `The answer is not valid: ${error.issues.map(issue => issue.message).join(' ')}`
    if (answer.action !== 'accept') return `The person did not share ${drop}.`
    return { drop, email: answer.data.email, role: answer.data.role }
  },
})
```

`elicit()` returns `[error, answer]`:

- `answer.action` is `accept` with the checked values in `answer.data`, `decline` when the person refused, or `cancel` when the person closed the form, the client closed the stream or cancelled the tool call, or no answer came in 10 minutes.
- `error` has the issue of each field when the values do not pass the schema, the same issues as the [form route](/docs/forms/server-api#responses). Call `elicit()` again to ask again.

Do not ask for passwords, API keys, or payment details: MCP does not allow them in a form.

### Ask before you change something

The client chooses the MCP revision, and the revision decides how the handler waits:

- On `2026-07-28`, the call ends with the question. The client calls the tool again with the answer, and **the handler runs again from the start**. Each `elicit()` that has an answer returns it, and the next one ends the call again.
- On `2025-11-25` and older, the handler waits for the answer, and the server sends the question on an event stream.

Call `elicit()` before the handler writes data, sends an email, or charges a card, so a second run does not do it twice. Ask the same questions in the same order for the same input: a question with another message or form is asked again. On `2026-07-28`, `elicit()` ends the run with an error. If a `catch` block gets `INTERNAL_MCP_INPUT_REQUIRED`, throw it again.

The client keeps the answers between the calls, in a state that the server signs for this caller, tool, and input. The client can read that state, so do not put secrets in a message. It is valid for 10 minutes.

### Clients and hosts that cannot ask

`elicit()` throws, and the Agent reads the reason as an error, in two cases:

| Code | Cause |
| --- | --- |
| [`MCP_ELICITATION_CLIENT_UNSUPPORTED`](/docs/mcp/diagnostics/mcp_elicitation_client_unsupported) | The MCP client did not declare the `elicitation` capability. |
| [`MCP_ELICITATION_HOST_UNSUPPORTED`](/docs/mcp/diagnostics/mcp_elicitation_host_unsupported) | The build is for a host that can send the answer to another server instance, and the client uses an older revision or the app has no `VITEHUB_SECRET`. |

On `2026-07-28`, `elicit()` works on every host. Set `VITEHUB_SECRET` when more than one instance serves the app, so each instance can check the state.

On older revisions, the waiting call stays in the memory of the server process, so the answer of the client must reach the same process. That works on the dev server and in builds for one Node, Bun, or Deno server process: the `node-server`, `node-middleware`, `bun`, and `deno-server` presets. It does not work on Cloudflare Workers, Vercel, Netlify, Deno Deploy, or `node-cluster`.

## Define a prompt

A prompt is a message template that people pick in the MCP client, such as a slash command. Put one `defineMcpPrompt()` default export in each file of `server/mcp/prompts/`. The prompt name is the file path below `mcp/prompts/` without the extension.

```ts [server/mcp/prompts/address_feedback.ts]
import { defineMcpPrompt } from 'vite-hub/mcp'
import { z } from 'zod'

export default defineMcpPrompt({
  title: 'Address review feedback',
  description: 'Read the open comments on a drop and publish the next version.',
  input: z.object({ id: z.string().describe('The drop id from list_drops.') }),
  handler: ({ id }) => `Call read_drop for drop ${id}, address every open comment, and publish the next version.`,
})
```

| Option | Use |
| --- | --- |
| `description` | What the prompt does. Clients show it. |
| `title` | A short name for people. |
| `input` | The arguments: an object Standard Schema with string fields. `prompts/list` shows each field as an argument, with its description, and marks the fields that are not optional as required. |
| `access` | Set `'public'` to let anyone get the prompt without sign-in. |
| `handler` | Makes the messages. It gets the checked input and `{ event, caller }`, as a tool handler does. |

A string becomes one user message. Return an array of `{ role, content }` messages for more messages, or `{ description, messages }` for the full result. Invalid arguments get JSON-RPC `-32602`, and so does a thrown error with a 4xx `status`.

### Write a prompt in Markdown

A prompt without arguments needs no module. Put a Markdown file in `server/mcp/prompts/`: the file name is the prompt name, and the text is the one user message of the prompt.

```md [server/mcp/prompts/weekly_summary.md]
---
title: Weekly summary
description: Summarize the drops that changed this week.
---

Call list_drops, read each drop that changed in the last 7 days, and write one line for each.
```

The frontmatter is optional. It sets `title`, `description`, and `access: public`, with the same meaning as in `defineMcpPrompt()`. A different field, a frontmatter that is not valid YAML, or a file without text stops the build with [`MCP_PROMPT_MARKDOWN_INVALID`](/docs/mcp/diagnostics/mcp_prompt_markdown_invalid). So does a Markdown file with the name of a prompt module. The dev server reads the file again when you save it.

## Define a resource

A resource is data that the client reads by its URI, such as a file. Put one `defineMcpResource()` default export in each file of `server/mcp/resources/`. The resource name is the file path below `mcp/resources/` without the extension.

Set `uri` for one resource:

```ts [server/mcp/resources/changelog.ts]
import { defineMcpResource } from 'vite-hub/mcp'

export default defineMcpResource({
  uri: 'docs://changelog',
  title: 'Changelog',
  mimeType: 'text/markdown',
  handler: () => '# Changelog',
})
```

Set `uriTemplate` for a family of resources, such as the files of each skill. `{name}` matches one path segment, and `{+name}` also matches `/`. The handler gets the values in `variables`. Add `list` to show the resources in `resources/list`:

```ts [server/mcp/resources/skill_file.ts]
import { defineMcpResource } from 'vite-hub/mcp'

const files: Record<string, string> = { 'recipes/SKILL.md': '# Recipes', 'recipes/references/api.md': '# API' }

export default defineMcpResource({
  uriTemplate: 'skill://{name}/{+path}',
  description: 'A file of a skill.',
  mimeType: 'text/markdown',
  list: () => Object.keys(files).map(file => ({ uri: `skill://${file}` })),
  handler: (uri, { variables }) => files[`${variables.name}/${variables.path}`],
})
```

| Option | Use |
| --- | --- |
| `uri` | The URI of one resource. |
| `uriTemplate` | An RFC 6570 URI template for a family of resources. Set `uri` or `uriTemplate`, not both. |
| `list` | With `uriTemplate`, the resources that `resources/list` shows: `uri`, and optional `name`, `title`, `description`, `mimeType`, and `size`. |
| `title`, `description` | What the resource is. |
| `mimeType` | The MIME type of the contents, such as `text/markdown`. |
| `_meta` | Metadata of the resource in `resources/list`, and of the contents that a string or `Uint8Array` handler returns. |
| `access` | Set `'public'` to let anyone read the resource without sign-in. An MCP App sets it on its `ui://` resource when its tool is public. |
| `handler` | Reads the resource. It gets the URI and `{ event, caller, variables }`. |

| Return | Result |
| --- | --- |
| A string | The text of the resource. |
| A `Uint8Array` | The bytes, as a base64 `blob`. |
| `{ contents: [...] }` | The MCP resource contents as they are. |
| `undefined` | JSON-RPC `-32002`, or `-32602` on `2026-07-28`: the resource does not exist. |

A thrown error with a 4xx `status` gets JSON-RPC `-32602` with its message. Other errors are logged, and the client reads only `<name> failed on the server.`

The server advertises the `prompts` and `resources` capabilities only when the app has prompts or resources.

## Show a UI in the chat

An MCP App is a tool whose result the client shows as an HTML page in the chat, such as a player or a chart. ChatGPT and Claude show them. The HTML is a resource with a `ui://` URI and the MIME type `text/html;profile=mcp-app`, and the tool names that resource in `_meta.ui.resourceUri`:

```ts [server/mcp/resources/player.ts]
import { defineMcpResource } from 'vite-hub/mcp'

export default defineMcpResource({
  uri: 'ui://lessons/player.html',
  title: 'Lesson player',
  mimeType: 'text/html;profile=mcp-app',
  _meta: { ui: { csp: { connectDomains: ['https://lessons.example.com'], resourceDomains: ['https://lessons.example.com'] }, prefersBorder: false } },
  handler: () => '<!doctype html><div id="player"></div><script type="module" src="https://lessons.example.com/player.js"></script>',
})
```

```ts [server/mcp/tools/show_lesson.ts]
import { defineMcpTool } from 'vite-hub/mcp'
import { z } from 'zod'

export default defineMcpTool({
  description: 'Play a lesson in the chat.',
  input: z.object({ lessonId: z.string() }),
  _meta: { 'ui': { resourceUri: 'ui://lessons/player.html' }, 'openai/outputTemplate': 'ui://lessons/player.html' },
  handler: ({ lessonId }) => ({
    content: [{ type: 'text', text: `Playing lesson ${lessonId}.` }],
    structuredContent: { lessonId },
  }),
})
```

- `_meta.ui.resourceUri` tells the client which resource to show for the result. `openai/outputTemplate` is the older ChatGPT name for the same thing.
- `_meta.ui.csp` lists the origins that the page may fetch from (`connectDomains`) and load scripts, styles, and images from (`resourceDomains`). The client blocks other origins.
- The page reads `structuredContent` of the result. The model reads `content` and `structuredContent`. Put data that only the page needs in the `_meta` of the result.

The server sends every `_meta` as it is. To compute the `_meta` of the contents for each request, return `{ contents: [{ uri, mimeType, text, _meta }] }` from the resource handler. See the [MCP Apps specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/draft/apps.mdx) for the `ui` fields and the [OpenAI Apps SDK reference](https://developers.openai.com/apps-sdk/reference) for the `openai/` keys.

## Resolve the caller and log tool calls

Put one `defineMcpHooks()` default export in `server/mcp.ts`. The server calls its functions for each request:

```ts [server/mcp.ts]
import { defineMcpHooks } from 'vite-hub/mcp'
import { HTTPError } from 'vite-hub/server'

const members = new Map([['user-1', { teamId: 'core' }]])
const findMember = async (userId: string) => members.get(userId)

export default defineMcpHooks({
  async resolveCaller({ caller }) {
    const member = caller && await findMember(caller.user.id)
    if (!member) throw new HTTPError({ message: 'Join a team first.', status: 403 })
    return member
  },
  resolveTools({ caller, tools }) {
    const { admin, ...open } = tools
    return caller?.teamId === 'core' ? tools : open
  },
  onToolCall({ name, caller, durationMs, result }) {
    console.info('mcp tool', { name, team: caller?.teamId, durationMs, failed: result.isError })
  },
})
```

| Function | Use |
| --- | --- |
| `verifyToken` | Accepts a bearer token that is not an access token of `mcpOAuth()`, such as an API key. It gets `{ event, token }` and returns the caller, with `user`, `scopes`, `clientId`, and `clientName`, or `undefined` to answer `401`. See [Accept API keys](#accept-api-keys). |
| `resolveCaller` | Maps the caller to the app's own identity. It gets `{ event, caller }`, where `caller` is the signed-in caller of `mcpOAuth()`, else `undefined`. Its return value is `caller` in every tool, prompt, and resource handler. |
| `resolveTools` | Gives the tools of one request. It gets `{ event, caller, method, tools }` and returns the tools by name. See [Change the tools for each request](#change-the-tools-for-each-request). |
| `onToolCall` | Runs after each tool call with `name`, `input`, `caller`, `event`, `meta`, `durationMs`, `result`, and `error`. |
| `onRequest` | Runs once for each request that the server answered, with `method`, `params`, `caller`, `event`, `durationMs`, and `result` or `error`. See [Count requests](#count-requests). |

`resolveCaller` runs at most once per request, before the first handler or `resolveTools` runs. `initialize` does not run it, and `tools/list` runs it only when `resolveTools` is set. A thrown error with a 4xx `status` refuses the request with its message. ViteHub writes `.vitehub/types/mcp.d.ts`, so `caller` in the handlers has the type that `resolveCaller` returns.

### Change the tools for each request

`resolveTools` runs for `tools/list` and `tools/call`, once per request, after the token check and `resolveCaller`. `initialize`, prompts, and resources do not run it. `tools` holds the definitions of the server by name, and `method` is `'tools/list'` or `'tools/call'`. Its result is the tool set of the request: leave a tool out to hide it, return a changed definition to replace it, or add a tool.

```ts [server/mcp.ts]
import { defineMcpHooks } from 'vite-hub/mcp'
import { z } from 'zod'

declare function findGroups(userId: string): Promise<{ name: string }[]>

export default defineMcpHooks({
  async resolveCaller({ caller }) {
    return caller && { groups: await findGroups(caller.user.id) }
  },
  resolveTools({ caller, tools }) {
    const names = (caller?.groups ?? []).map(group => group.name)
    return { ...tools, search: { ...tools.search, input: z.object({ group: z.enum(names) }) } }
  },
})
```

`tools/list`, scopes, `securitySchemes`, and `access: 'public'` use the returned definitions. A separate public route only lists and calls returned definitions with `access: 'public'`. A `tools/call` for a name that the result leaves out answers as for an unknown tool, and the call checks its arguments with the replaced `input`. The `MCP_R0001` check of `access` runs on the files of `server/mcp/tools/` when the server starts.

A thrown error with a 4xx `status` refuses the request with its message as JSON-RPC `-32602`. Other errors are logged and the request answers `-32603`.

`onToolCall` runs for each call whose arguments passed `input`, before the server sends the answer. `durationMs` is the time of the handler. `result` is what the Agent reads, with `isError: true` for a failed call. `error` is what the handler or `resolveCaller` threw, and is absent when nothing threw. An error that `onToolCall` throws is logged, and the result does not change.

### Count requests

`onRequest` runs once for each JSON-RPC request that the server answered: `server/discover`, `initialize`, `ping`, `tools/list`, `tools/call`, prompts, resources, unknown methods, and the requests of `appMcp()`. A call to an unknown tool, a call that lacks a scope, and a call with invalid arguments are requests too. It does not run for notifications, for the answers of the client to an elicitation, for a body that is not a JSON-RPC request, or for a request that failed authentication.

```ts [server/mcp.ts]
import { defineMcpHooks } from 'vite-hub/mcp'

export default defineMcpHooks({
  onRequest({ method, params, caller, durationMs, result, error }) {
    const failed = Boolean(error) || result?.isError === true
    console.info('mcp request', { method, tool: params.name, user: caller?.user.id, durationMs, failed })
  },
})
```

- `result` is the JSON-RPC result that the server sends, not a copy. Do not change it. `error` has the `code` and `message` of the JSON-RPC error. A request has one of them.
- A tool that fails has a `result` with `isError: true`. Invalid arguments are such a result on protocol `2025-11-25` and newer, and an `error` with code `-32602` on older revisions.
- `caller` is the signed-in caller. With `resolveCaller`, it is the caller that the request already resolved: `undefined` for a request that did not need it, such as `initialize`, and when `resolveCaller` threw. `onRequest` never calls `resolveCaller` or `resolveTools`.
- `durationMs` runs from the start of the request to the answer. For a tool that asks the person, it includes the wait, and `onRequest` runs when the final message is ready.
- `params` is what the client sent. Do not trust it.

Use `onRequest` to count requests. `onToolCall` is the typed view of one tool call whose arguments passed `input`, with the error that the handler threw. An error that `onRequest` throws is logged, and the answer does not change.

## Accept API keys

Scripts that cannot do OAuth send another bearer token, such as an API key. `verifyToken` checks it and returns the caller, so `resolveCaller` and the handlers get it the same way as the caller of an access token:

```ts [server/mcp.ts]
import { defineMcpHooks } from 'vite-hub/mcp'

const apiKeys = new Map([['fin_3kq9Xb7Lm2', { userId: 'user-1', name: 'Budget script' }]])

export default defineMcpHooks({
  verifyToken({ token }) {
    const key = apiKeys.get(token)
    return key && { user: { id: key.userId }, scopes: [], clientId: undefined, clientName: key.name }
  },
})
```

With the API key plugin of Better Auth, call `useAuth(event).api.verifyApiKey({ body: { key: token } })` there instead of the map.

The server calls `verifyToken` only when `auth` is on and the bearer token is not a valid access token of `mcpOAuth()`. A request without a token never reaches it. When it returns `undefined`, the request gets `401` with `error="invalid_token"`. An error that it throws fails the request.

## Public imports

| Import | Use |
| --- | --- |
| `vite-hub/mcp` | `defineMcpTool()`, `defineMcpFeedbackTool()`, `defineMcpPrompt()`, `defineMcpResource()`, `defineMcpHooks()`, `McpToolError`, and their types. |
| `vite-hub/mcp/agent` | `appMcp()`, which gives an Agent the app's own tools in process, with the Invoker as the caller. See [Call the app MCP server](/docs/agents/capabilities/mcp#call-the-app-mcp-server). |
| `@vite-hub/mcp/vite` | The Vite plugin that `vitehub({ mcp })` adds, for `vitehub()` and library authors, and `discoverMcpTools()`. |
| `@vite-hub/mcp/runtime` | `createMcpHandler()` and `createMcpOAuthDiscoveryHandler()`, which the generated server entry imports. |
