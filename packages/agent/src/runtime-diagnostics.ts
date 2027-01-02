import { withFix } from "@vite-hub/internal/diagnostics"
import { defineDiagnostics } from "./lazy-diagnostics.ts"
import { agentDiagnosticOptions } from "./agent-diagnostic-options.ts"
import { formatUnknownAgentMessage } from "./registry-error.ts"

const invalidWorkflowJson = withFix("Pass the Agent Workflow only JSON values: plain objects, arrays, strings, finite numbers, booleans, and null, without undefined, symbols, class instances, or cycles.")
const providerFailure = withFix("Read the message for the error that the provider or Driver sent. Check the provider credentials and the model of the Agent Definition, then send the request again.")

export const agentDiagnostics = /*#__PURE__*/ defineDiagnostics({
  ...agentDiagnosticOptions,
  codes: {
    AGENT_BUDGET_CAPACITY_UNSUPPORTED: {
      why: "[vitehub] budget capability does not support capacity; configure it on defineAgent({ budget }).",
      fix: "Remove `capacity` from the `budget()` Capability and set it in `defineAgent({ budget })`.",
    },
    AGENT_BUDGET_LIMIT_INVALID: {
      why: ({ name }: { name: string }) => `[vitehub] budget ${name} must be a finite, non-negative number.`,
      fix: "Set each `budget()` limit that the message names to a finite number of 0 or more.",
    },
    AGENT_BUDGET_LIMIT_MISSING: {
      why: "[vitehub] budget requires tokens or usd.",
      fix: "Pass `tokens` or `usd` to `budget()`, such as `budget({ usd: \"0.50\" })`.",
    },
    AGENT_BUDGET_USD_INVALID: {
      why: "[vitehub] budget usd must be a non-negative decimal.",
      fix: "Set `budget({ usd })` to a decimal of 0 or more, such as `\"0.50\"` or `2`.",
    },
    AGENT_R0907: withFix("Set the observations option of the Agent Invocation journal to whole numbers inside the range that the message names, or remove the option to use its default."),
    AGENT_R0908: withFix("Raise observations.maxBytes in the Agent Invocation journal options (at most 64 MiB), or keep fewer or smaller observations."),
    AGENT_R0909: withFix("Raise observations.maxBytes in the Agent Invocation journal options (at most 64 MiB), or append smaller observations."),
    AGENT_R0910: withFix("Set tablePrefix of createD1AgentInvocationStore() to letters, digits, and underscores that start with a letter or an underscore, such as \"vitehub_agent_\"."),
    AGENT_R0911: withFix("Set the D1 Agent Invocation retention to maxAge and maxRecords values that the message accepts, and remove maxSize: D1 reports only the size of the whole database."),
    AGENT_R0912: withFix("Append smaller observations, or use an Agent Invocation store other than D1: a D1 row keeps at most 1 MB of observations."),
    AGENT_R0913: withFix("Append smaller observations or store less metadata, or use an Agent Invocation store other than D1: a D1 row is at most 2 MB."),
    AGENT_R0914: withFix("Store less Invocation metadata, or use an Agent Invocation store other than D1: a D1 row is at most 2 MB."),
    AGENT_R0915: withFix("Raise maxAge or maxRecords in the D1 Agent Invocation retention, or start a new Invocation. Retention deleted this record while the update ran."),
    AGENT_R0916: withFix("Pass leaseMs to store.claim() as a positive whole number of milliseconds."),
    AGENT_R0917: withFix("Pass a claimId of at most 512 UTF-8 bytes to store.claim()."),
    AGENT_R0918: withFix("Retry the update. If it fails again, send fewer concurrent writes to the same Invocation."),
    AGENT_R0919: withFix("Pass list({ limit }) as a positive whole number inside the limit that the message names, or omit it."),
    AGENT_R0920: withFix("Pass the cursor that the last list() result returned, without changes, or omit it to read the first page."),
    AGENT_R0921: withFix("Shorten list({ search }) to the length that the message names."),
    AGENT_R0923: {
      why: ({ names }: { names: string[] }) => `[vitehub] A tool transform removed MCP tools and introduced ${names.map(name => JSON.stringify(name)).join(", ")} without MCP provenance.`,
      fix: "Preserve metadata.mcpServer and metadata.originalName when renaming MCP tools. Use context.tools.add() to contribute unrelated tools and a transform to remove MCP tools.",
    },
    AGENT_R0903: withFix("Check that the server can reach the Models.dev catalog or the catalogUrl of modelsDevPricing(), and retry later. To stop the request, pass usage({ pricing: false }) or your own pricing."),
    AGENT_R0904: withFix("Set modelsDevPricing({ catalogUrl }) to a URL that returns the Models.dev JSON object, or remove catalogUrl to use the default catalog."),
    AGENT_R0898: withFix("Pass appendObservation or observation to store.update(), not both in the same call."),
    AGENT_R0899: withFix("Append observations with journal.appendObservation(id, event, { id }), so that each observation has a stable id."),
    AGENT_R0900: withFix("Raise observations.maxCount in the Agent Invocation journal options, or append fewer observations to this Invocation."),
    AGENT_R0901: withFix("Pass appendObservation(id, event, { id }) an observation id of at most 512 characters."),
    AGENT_R0902: withFix("Make the update() method of the custom Agent Invocation store save appendObservation, then retry the append."),
    AGENT_R0840: withFix("Set the Channel route to true or to an object of chat route options, or remove route."),
    AGENT_R0841: withFix("Set route on only one Channel of the Agent, or create one chat route per Channel."),
    AGENT_R0890: withFix("Read error.cause for the error of the Capability telemetry export, and fix the exporter endpoint or credentials of the Capability that the message names. The Agent run result does not change."),
    AGENT_R0891: withFix("Read the HTTP status and the message: send the request body, headers, signature, and route that the Agent HTTP API expects, or for a 5xx status fix the server setting that the message names."),
    AGENT_R0893: withFix("Set VITEHUB_AGENT_STATE_URL to a durable libSQL URL, or set agent.providers.state in vitehub()."),
    AGENT_R0894: withFix("Set VITEHUB_AGENT_STATE_URL to a remote libSQL URL, such as a Turso URL. The filesystem of this host is not durable."),
    AGENT_R0895: withFix("Export the result of defineAgent() as the default export of the Agent file, then build again."),
    AGENT_R0896: withFix("Check the Discord bot token and the Discord Channel options of the Agent. The listener logs the failure and tries again, so a short Discord outage needs no change."),
    AGENT_R0897: withFix("Pass --port to the Deno Provider Output as a whole number from 0 to 65535."),
    AGENT_R0004: withFix("Pass the message through a model-backed Agent Driver, or give the attachment an HTTPS URL in place of the Blob."),
    AGENT_R0005: withFix("Pass the message through a model-backed Agent Driver, or give the attachment an HTTPS URL in place of the fetchData() callback."),
    AGENT_R0006: withFix("Set aiSdk({ execution: { attachments: { maxBytes } } }) to a positive number of bytes, or remove maxBytes to use the default."),
    AGENT_R0007: withFix("Send a smaller attachment, or raise aiSdk({ execution: { attachments: { maxBytes } } })."),
    AGENT_R0008: withFix("Make the fetchData() function of the attachment return non-empty data: a string, an ArrayBuffer, a Uint8Array, or a Blob."),
    AGENT_R0009: withFix("Read error.cause for the diagnostic of the tool, and apply the fix that it carries."),
    AGENT_R0010: withFix("Set driver.output.maxAttempts in defineAgent() to a positive whole number, or remove it to use 3."),
    AGENT_R0011: withFix("Throw an Error object, not another value, from the output schema of the Agent and from the model adapter."),
    AGENT_R0012: withFix("Throw an Error object, not another value, from the output schema of the Agent and from the model adapter."),
    AGENT_R0013: withFix("Throw an Error object, not another value, from the output schema of the Agent and from the model adapter."),
    AGENT_R0069: withFix("Send a pull request event with head.sha, and with head.repo when it names a head branch, as GitHub pull_request events do."),
    AGENT_R0070: withFix("Delete the existing pull request checkout folder in the Workspace, or mount the pull request at an empty path, so that ViteHub clones it again. Do not change the remotes or branch settings of a checkout that ViteHub made."),
    AGENT_R0071: withFix("Read the git output in the message. Check that the Workspace can reach github.com and that the GitHub token can read the repository, then retry."),
    AGENT_R0080: withFix("Set vitehub({ connections: true }), and run the Capability that the message names from a discovered Agent Definition with the ViteHub Connections primitive."),
    AGENT_R0104: withFix("Enable the primitive that the message names in vitehub(). For the i18n() Capability, give the Agent agentI18n from vite-hub/i18n/server."),
    AGENT_R0299: withFix("Give the Capability CLI a name that starts with a letter and has only letters, digits, - and _."),
    AGENT_R0300: withFix("Give the CLI command a name of letters, digits, dots, - and _, without spaces."),
    AGENT_R0301: withFix("Give the CLI part that the message names at least one command in commands."),
    AGENT_R0302: withFix("Make the CLI command that the message names an object with commands or run."),
    AGENT_R0303: withFix("Give the CLI command that the message names either commands or run, not both."),
    AGENT_R0304: withFix("Set description of the CLI command to a string, or remove it."),
    AGENT_R0305: withFix("Set effects of the CLI command to an array of non-empty strings, or remove it."),
    AGENT_R0306: withFix("Set examples of the CLI command to an array of non-empty strings, or remove it."),
    AGENT_R0307: withFix("Set input of the CLI command to a Standard Schema, such as a Valibot or Zod schema, or remove it."),
    AGENT_R0308: withFix("Set output of the CLI command to a Standard Schema or to { schema, format }, or remove it."),
    AGENT_R0309: withFix("Set output.format of the CLI command to \"json\" or \"text\"."),
    AGENT_R0310: withFix("Set run of the CLI command to a function."),
    AGENT_R0311: withFix("Set cli of the Capability that the message names to an object with name and commands."),
    AGENT_R0312: withFix("Set cli.description of the Capability to a string, or remove it."),
    AGENT_R0313: withFix("Pass --input a valid JSON value, such as --input '{\"id\":1}'."),
    AGENT_R0314: withFix("Pass a JSON value after --input, such as --input '{\"id\":1}'."),
    AGENT_R0315: withFix("Pass the Capability CLI command only --input and --json, or run the command with --help to see its options."),
    AGENT_R0316: withFix("Use a command that the Capability CLI defines. Run the CLI name with --help to list its commands."),
    AGENT_R0317: withFix("Add a subcommand after the Capability CLI command, or run the --help command that the message shows to list the subcommands."),
    AGENT_R0318: withFix("Pass sandbox({ commands }) a non-empty array of executable names, such as [\"node\", \"pnpm\"], or remove commands."),
    AGENT_R0319: withFix("Pass sandbox({ commands }) executable names only, such as \"pnpm\", without arguments, paths, or shell syntax."),
    AGENT_R0321: withFix("Give the Agent a Workspace in defineAgent({ workspace }), or remove the Capability that the message names."),
    AGENT_R0322: withFix("Set defineAgent({ workspace: { mode: \"write\" } }), or remove mode: \"write\" from workspaceShell()."),
    AGENT_R0323: withFix("Give each Workspace Source that your Capabilities contribute a different key, or remove one of the Capabilities that the message names."),
    AGENT_R0324: withFix("Put access() first in defineAgent({ capabilities })."),
    AGENT_R0325: withFix("Rename the source that the Capability workspace() hook returns, or remove the Workspace Source with the same key from the Workspace Definition."),
    AGENT_R0326: withFix("Give the two contributed Workspace Sources different mount paths, or remove one of the Capabilities that contribute them."),
    AGENT_R0327: withFix("Give the contributed Workspace Source a mount path that no other Workspace Source uses, or remove the Workspace Source that the message names from the Workspace Definition."),
    AGENT_R0328: withFix("Change the rule that the Capability workspace() hook returns so that it does not overlap the Workspace Rule that the message names, or remove one of the rules."),
    AGENT_R0329: withFix("Add the source to the Workspace Scope that access({ workspace }) selects, or mount it inside the paths of that scope."),
    AGENT_R0330: withFix("Give the contributed Workspace Source a mount path that no other Workspace Source uses, or remove one of the sources that the message names."),
    AGENT_R0331: withFix("Mount the contributed Workspace Source at a path that does not exist in the Workspace, or move or delete the files at that path."),
    AGENT_R0332: withFix("Remove the source key that the message names from the access({ workspace }) scope, or add a Workspace Source with that key to the Workspace Definition."),
    AGENT_R0333: withFix("Add the source to the Workspace Scope that access({ workspace }) selects, or mount it inside the paths of that scope."),
    AGENT_R0334: withFix("Pass context.delivery.effect() an object with a non-empty kind string, such as { kind: \"reply\", payload }."),
    AGENT_R0335: withFix("Pass context.delivery.finishEffect() a function, an effect object with a non-empty kind string, or an array of such objects."),
    AGENT_R0336: withFix("Set driver.model in defineAgent(), or pass a model to context.model.resolve() in the Capability that the message names."),
    AGENT_R0337: withFix("Pass context.telemetry.metadata() a plain object, such as { installation: \"acme\" }."),
    AGENT_R0338: withFix("Rename the Capability CLI that the message names, or remove or rename the Agent tool with the same name."),
    AGENT_R0339: withFix("Rename the Capability tool that the message names so that it does not use the name of a Capability CLI."),
    AGENT_R0340: withFix("Give the Agent a Workspace in defineAgent({ workspace }), or remove the Capability that the message names."),
    AGENT_R0341: withFix("Set defineAgent({ workspace: { mode: \"write\" } }), or remove the Capability that the message names."),
    AGENT_R0342: withFix("Add the path that the message names to the Workspace, or remove it from requires.workspace.paths of the Capability."),
    AGENT_R0343: withFix("Call pullRequest.read() only in an Invocation that a GitHub pull request Channel started, such as github({ pullRequest: true })."),
    AGENT_R0344: withFix("Set github({ pullRequest: { workspace: { mount } } }) to a relative path inside the Workspace, without \"..\", .git, or .vitehub."),
    AGENT_R0345: withFix("Set github({ app: { appId } }) or VITEHUB_GITHUB_APP_ID, or make github({ app: { token } }) return a non-empty token, as the message names."),
    AGENT_R0346: withFix("Set github({ app: { installationId } }) to a number, or remove it so that ViteHub finds the installation of the repository."),
    AGENT_R0347: withFix("Make github({ app: { privateKeyPath } }) or VITEHUB_GITHUB_PRIVATE_KEY_PATH point to a readable PEM file. Read error.cause for the file error."),
    AGENT_R0348: withFix("Set github({ app: { privateKey } }), github({ app: { privateKeyPath } }), VITEHUB_GITHUB_PRIVATE_KEY, or VITEHUB_GITHUB_PRIVATE_KEY_PATH."),
    AGENT_R0349: withFix("Check that github({ app: { apiBaseUrl } }) points to the GitHub REST API and that the App is installed on the repository. Read error.cause for the response."),
    AGENT_R0350: withFix("Check that the GitHub App or token can write issues and pull requests in the repository. Read error.cause for the GitHub error. A retry helps only for 429 or 5xx."),
    AGENT_R0351: withFix("Check that the GitHub App or token can read the repository and its pull requests. Read error.cause for the GitHub error. A retry helps only for 429 or 5xx."),
    AGENT_R0352: withFix("Check that the Forge token can read pull request comments and files in the repository. Read error.cause for the Forge error. A retry helps only for 429 or 5xx."),
    AGENT_R0353: withFix("Check that the Forge token can read pull request comments in the repository. Read error.cause for the Forge error. A retry helps only for 429 or 5xx."),
    AGENT_R0354: withFix("Check that the Forge token can read pull request comments in the repository. Read error.cause for the Forge error. A retry helps only for 429 or 5xx."),
    AGENT_R0355: withFix("Check that github({ app: { apiBaseUrl } }) points to the GitHub REST API and that the App ID and private key are correct. Read error.cause for the response."),
    AGENT_R0356: withFix("Set github({ app }) or VITEHUB_GITHUB_TOKEN with a token that can read its own user, or set github({ app: { identity } })."),
    AGENT_R0357: withFix("Set run.activity.target to { repository: \"owner/name\", issue: <number> } when you start the Invocation."),
    AGENT_R0358: withFix("Set run.activity.target.repository to \"owner/name\" and run.activity.target.issue to a positive integer."),
    AGENT_R0359: withFix("Set github({ app }), the VITEHUB_GITHUB_APP_ID and VITEHUB_GITHUB_PRIVATE_KEY env variables, or VITEHUB_GITHUB_TOKEN."),
    AGENT_R0360: withFix("Check that the GitHub App or token can read the repository. Read error.cause for the GitHub error. A retry helps only for 429 or 5xx."),
    AGENT_R0361: withFix("Check that the GitHub App or token can read Git references in the repository. Read error.cause for the GitHub error. A retry helps only for 429 or 5xx."),
    AGENT_R0362: withFix("Publish delivery artifacts only for an open pull request whose base branch exists, or remove the artifacts from the delivery."),
    AGENT_R0363: withFix("Check that the GitHub App or token can write contents in the repository, so it can create the artifact branch. Read error.cause for the GitHub error."),
    AGENT_R0364: withFix("Call message.reply() instead of message.update() in the inputCommands() hook when a pull request event starts the Invocation, because no triggering comment exists."),
    AGENT_R0367: withFix("Check that the GitHub App or token can write issue comments in the repository. Read error.cause for the GitHub error."),
    AGENT_R0368: withFix("Start the Invocation from the GitHub pull request Channel, which sets the pull request repository, or redeliver the GitHub webhook."),
    AGENT_R0369: withFix("Start the Invocation from the GitHub pull request Channel, which sets the pull request ref, or redeliver the GitHub webhook."),
    AGENT_R0370: withFix("Check that the GitHub App or token can read the pull request and that the host can reach GitHub, then redeliver the webhook. Read error.cause for the GitHub error, or set github({ pullRequest: { workspace: false } })."),
    AGENT_R0371: withFix("Pass channelAdapter() a non-empty Channel kind string, such as \"slack\"."),
    AGENT_R0375: withFix("Send the chat.message trigger at least one UI message in messages."),
    AGENT_R0376: withFix("Make messages.errorFallbackText return before messages.timeout, or set it to a string."),
    AGENT_R0377: withFix("Call thread.post() in messages.errorFallbackText only before the function returns, and await it."),
    AGENT_R0378: withFix("Remove messages.stream and messages.commentary when you set messages.loading or messages.delivery: \"manual\"."),
    AGENT_R0379: withFix("Set messages.loading.updates to \"commentary\", or remove it."),
    AGENT_R0380: withFix("Set messages.loading.intervalMs to a positive number of milliseconds, such as 2000."),
    AGENT_R0381: withFix("Set messages.final.delivery to \"new-message\" or \"placeholder\"."),
    AGENT_R0382: withFix("Set messages.timeout to a positive number of milliseconds, such as 60000."),
    AGENT_R0383: withFix("Set messages.loading or messages.delivery: \"manual\" when you set messages.durable, or remove messages.durable."),
    AGENT_R0384: withFix("Set messages.concurrency to \"parallel\" or \"steer\" when you set messages.durable, or remove messages.durable."),
    AGENT_R0399: withFix("Use a relative artifact path inside the Workspace, without a leading / or \"..\"."),
    AGENT_R0400: withFix("Give the Agent a Workspace in defineAgent({ workspace }) before you call publishWorkspaceArtifacts()."),
    AGENT_R0421: withFix("Pass a name to agentWorkflow(), such as agentWorkflow(\"support\"), when you call it outside a discovered Agent."),
    AGENT_R0422: withFix("Give this Agent its own Workflow name with agentWorkflow(\"other-name\"), or run the discovered Agent that owns the name."),
    AGENT_R0423: withFix("Check the Channel credentials and permissions for activity, such as the GitHub App permissions for issue comments. Read error.cause for the Channel error."),
    AGENT_R0424: withFix("Make the waitUntil() function of the runtime context accept a Promise, or remove activity from the Channel."),
    AGENT_R0425: withFix("Pass each Channel in defineAgent({ channels }) as a Channel definition, such as webChat(), or as the name of a file in server/channels, as the message shows."),
    AGENT_R0426: withFix("Move the chat() options to defineAgent({ messages, channels }), and remove chat() from capabilities."),
    AGENT_R0427: withFix("Set driver in defineAgent(), such as driver: { model } or driver: { run }."),
    AGENT_R0428: withFix("Read the stream of the Invocation output before the Invocation finishes."),
    AGENT_R0429: withFix("Call toUIMessageStream() on the Invocation output before the Invocation finishes."),
    AGENT_R0430: withFix("Set defineAgent({ name }) to 512 characters or fewer."),
    AGENT_R0431: withFix("Rename the Workspace source that the message names in the Agent workspace options, because the registered Workspace already defines that key."),
    AGENT_R0434: withFix("Make the finish delivery effect resolver of the Channel return an object with a non-empty kind string."),
    AGENT_R0435: withFix("Make the chat error fallback reply finish before messages.timeout, for example with a faster messages.errorFallbackText function. A retry does not help."),
    AGENT_R0438: withFix("Read the message for the error that the model stream reported, and check the model ID and the provider API key. A retry helps for rate limits and 5xx errors."),
    AGENT_R0439: withFix("Call toUIMessageStream() on the Invocation output before the Invocation finishes."),
    AGENT_R0440: withFix("Call toUIMessageStream() only once for each Invocation output."),
    AGENT_R0441: withFix("Read the stream of the Invocation output before the Invocation finishes."),
    AGENT_R0442: withFix("Call toUIMessageStream() on the Invocation output before the Invocation finishes."),
    AGENT_R0443: withFix("Read textStream of the Invocation output before the Invocation finishes."),
    AGENT_R0444: withFix("Set a Workflow provider and remove nonportable Capabilities from the Agent, or set messages.durable: false on the Channel."),
    AGENT_R0446: withFix("Make the instruction expression that the message names resolve to a scalar, such as {{ context.customer.name }}. Read error.cause for the template error."),
    AGENT_R0447: withFix("Change the instruction template or condition that the message names. Read error.cause for the template error."),
    AGENT_R0450: withFix("Give each instruction skill block a non-empty path, and each other instruction block a non-empty key."),
    AGENT_R0451: withFix("Do not abort the Invocation, or pass a reason to AbortController.abort(reason) to see why it stopped."),
    AGENT_R0452: withFix("Retry later, or raise driver.capacity.concurrency, driver.capacity.queue.maxPending, or driver.capacity.queue.timeout. For a sample timeout, make driver.capacity.adaptive.sample() answer before sampleTimeoutMs."),
    AGENT_R0453: withFix("Make driver.capacity.adaptive.sample() return an object with a finite concurrency number, such as { concurrency: 4 }."),
    AGENT_R0454: withFix("Remove the driver option that the message names, or correct its spelling."),
    AGENT_R0455: withFix("Set driver.capacity to an object, such as { concurrency: 4 }."),
    AGENT_R0456: withFix("Set driver.capacity.concurrency to a positive integer, such as 4."),
    AGENT_R0457: withFix("Set driver.capacity.queue to an object, such as { maxPending: 20 }."),
    AGENT_R0458: withFix("Set driver.capacity.queue.maxPending to a positive integer, such as 20."),
    AGENT_R0459: withFix("Set driver.capacity.queue.timeout to a positive number of milliseconds no greater than 2147483647, or remove it."),
    AGENT_R0460: withFix("Set driver.capacity.adaptive to an object with a sample function."),
    AGENT_R0461: withFix("Set driver.capacity.adaptive.sample to a function that returns { concurrency }."),
    AGENT_R0462: withFix("Set driver.capacity.adaptive.fallbackConcurrency to an integer from 0 to driver.capacity.concurrency, or remove it."),
    AGENT_R0463: withFix("Set driver.capacity.adaptive.intervalMs to a number of milliseconds from 100 to 2147483647, or remove it."),
    AGENT_R0464: withFix("Set driver.capacity.adaptive.rampUp to a positive integer, or remove it."),
    AGENT_R0465: withFix("Set driver.capacity.adaptive.sampleTimeoutMs to a positive number of milliseconds no greater than 2147483647, or remove it."),
    AGENT_R0466: withFix("Set driver.env to an object of string or undefined values, or to a resolver function."),
    AGENT_R0467: withFix("Set each value of driver.env to a string or undefined."),
    AGENT_R0468: withFix("Set driver.launch to a resolver function or an object with a non-empty command string, and set driver.launch.onExit to a function or remove it."),
    AGENT_R0469: withFix("Set driver.launch.args to an array of strings."),
    AGENT_R0470: withFix("Set driver.permissions to \"ask\", \"allow-edits\", \"allow-edits-unattended\", or \"allow-all\"."),
    AGENT_R0471: withFix("Set driver.execution to an object, or remove it."),
    AGENT_R0472: withFix("Set driver.execution.attachments to an object, such as { maxBytes: 10000000 }, or remove it."),
    AGENT_R0473: withFix("Set driver.execution.attachments.maxBytes to a positive number of bytes."),
    AGENT_R0474: withFix("Set driver.model to a non-empty model ID string, or remove it."),
    AGENT_R0475: withFix("Set driver.providerSettings to an object, or remove it."),
    AGENT_R0476: withFix("Set driver.sessionStorePath or driver.sessionLog to a non-empty file path, or remove it."),
    AGENT_R0477: withFix("Remove the Codex options that the message names from claudeCodeDriver(), or use codexDriver()."),
    AGENT_R0478: withFix("Set driver.credentials to a string, a sealed Server Env value, or a resolver function."),
    AGENT_R0479: withFix("Set driver.credentialProfile to a non-empty name, such as \"work\"."),
    AGENT_R0480: withFix("Set driver.credentialProfile to at most 128 characters that start with a lowercase letter or number and have only lowercase letters, numbers, dots, underscores, or hyphens."),
    AGENT_R0481: withFix("Rename driver.credentialProfile so that it does not end with a dot and is not a reserved Windows name, such as con, nul, or com1."),
    AGENT_R0482: withFix("Set driver.credentials when you set driver.credentialProfile, or remove driver.credentialProfile."),
    AGENT_R0483: withFix("Set driver.credentialProfile when you set driver.credentials and driver.sessionStorePath, or remove driver.sessionStorePath."),
    AGENT_R0484: withFix("Set driver.reasoningEffort to a value that the model lists, such as \"medium\", or remove it."),
    AGENT_R0485: withFix("Set driver.reasoningSummary to \"auto\", \"concise\", \"detailed\", or \"none\"."),
    AGENT_R0486: withFix("Set driver.model when you set driver.reasoningEffort or driver.reasoningSummary."),
    AGENT_R0487: withFix("Remove providerSettings.shadowHomePath when you set driver.credentials."),
    AGENT_R0488: withFix("Remove driver.env.CODEX_HOME when you set driver.credentials."),
    AGENT_R0489: withFix("Remove driver.env.VITEHUB_CODEX_LAUNCH_ARGS, or remove driver.reasoningEffort and driver.reasoningSummary."),
    AGENT_R0490: withFix("Set driver to a provider Driver such as codexDriver(), claudeCodeDriver(), or geminiDriver(), or a custom { model }, { run }, or { ask } driver object. The only string Driver is \"external\", for an Agent that runs outside the app."),
    AGENT_R0491: withFix("Set driver to a provider Driver such as codexDriver(), claudeCodeDriver(), or geminiDriver(), or a custom { model }, { run }, or { ask } driver object."),
    AGENT_R0492: withFix("Create the provider Driver with its factory from vite-hub/agent, such as codexDriver() or acpDriver({ agentId }), and do not set driver.kind yourself. Only acpDriver() takes agentId."),
    AGENT_R0493: withFix("Set exactly one of driver.model, driver.run, or driver.ask."),
    AGENT_R0494: withFix("Set driver.maxRetries to a non-negative integer, such as 2."),
    AGENT_R0495: withFix("Change the driver option that the message names: give title() and progressSummary() a Driver with model or run, set driver.ask to Jev questions or a function that returns them, or set maxRetries in one place only."),
    AGENT_R0496: withFix("Set driver.run to a function."),
    AGENT_R0497: withFix("Set driver in defineAgent() to codexDriver(), claudeCodeDriver(), \"external\", or a custom { model }, { run }, or { ask } driver."),
    AGENT_R0512: withFix("Set driver.model.apiKey to a string or a sealed Server Env value."),
    AGENT_R0513: withFix("Set driver.model.apiKey to a non-empty value, or remove it."),
    AGENT_R0514: withFix("Set driver.model to a non-empty model ID, such as \"gpt-5.5\". For chatgpt(), list the IDs with vitehub connections models chatgpt."),
    AGENT_R0516: withFix("Use a Standard Schema library, such as Valibot or Zod, whose validate() returns { value } or { issues } with an issues array."),
    AGENT_R0517: withFix("Change the Agent output schema or the instructions so that the model output matches the schema. The message lists the issues."),
    AGENT_R0518: withFix("Use a Standard Schema library, such as Valibot or Zod, whose validate() returns { value } or { issues }."),
    AGENT_R0519: withFix("Retry the delivery. If it fails again, check that the Agent State store is reachable and that no other process holds the delivery for a long time."),
    AGENT_R0520: withFix("Retry the delivery. If it fails again, check that the Agent State store is reachable and answers in less than 30 seconds."),
    AGENT_R0557: withFix("Set the Channel instructions to a non-empty string, or remove them."),
    AGENT_R0558: withFix("Add adapter to the Channel when you set webhooks, or start the Agent from an app-owned route."),
    AGENT_R0559: withFix("Move the Channel identity resolver to defineAgent({ messages: { identity } }), or give the Agent only one message Channel."),
    AGENT_R0560: withFix("Move the Channel messages options that the message names to defineAgent({ messages }), or give the Agent only one message Channel."),
    AGENT_R0564: withFix("Set defineAgent({ messages: { meta } }) to a Standard Schema, such as a Valibot or Zod schema."),
    AGENT_R0565: withFix("Make the defineAgent({ messages: { meta } }) schema output an object."),
    AGENT_R0591: withFix("Write each model price as a non-negative decimal string, such as \"0.15\"."),
    AGENT_R0595: invalidWorkflowJson,
    AGENT_R0596: invalidWorkflowJson,
    AGENT_R0597: invalidWorkflowJson,
    AGENT_R0598: invalidWorkflowJson,
    AGENT_R0599: invalidWorkflowJson,
    AGENT_R0601: invalidWorkflowJson,
    AGENT_R0604: withFix("Pass context.set() a non-empty string ID."),
    AGENT_R0605: withFix("Pass context.set() an ID that starts with a letter and has only letters, numbers, hyphens, underscores, dots, or colons, such as \"customer\"."),
    AGENT_R0606: withFix("Pass { overwrite: true } to context.set() to replace the value, or use a different ID."),
    AGENT_R0607: withFix("Point the client at the Agent Invocation Stream route of an app with the same vite-hub version."),
    AGENT_R0608: withFix("Raise the stream timeout, such as vitehub agent dev --timeout 180000, or check why the Agent sent no events during that time."),
    AGENT_R0618: withFix("Pass list() a limit that is a positive integer, such as 50. The maximum is 100."),
    AGENT_R0619: withFix("Pass list() search as a string, or remove it."),
    AGENT_R0620: withFix("Pass list() a search string of 256 characters or fewer."),
    AGENT_R0621: withFix("Pass list() the cursor from the last list() result, or remove it."),
    AGENT_R0623: withFix("Give defineAgentInvocations() a store with claim(), create(), get(), getSummary(), getClaimToken(), list(), release(), and update()."),
    AGENT_R0624: withFix("Correct the defineAgentInvocations() option that the message names: content and configuration take \"content\" or \"metadata\", redact and redactError take functions, enforcement takes \"best-effort\" or \"strict\", and storeTimeoutMs takes an integer from 1 to 60000."),
    AGENT_R0625: withFix("Remove the reserved trace attributes from defineAgentInvocations({ metadataContent })."),
    AGENT_R0626: withFix("List only content attribute names in defineAgentInvocations({ metadataContent })."),
    AGENT_R0627: withFix("Pass defineAgent({ invocations }) the value that defineAgentInvocations() returns."),
    AGENT_R0636: withFix("Pass the Agent Invoker as an object with a non-empty string id, such as { id: \"user-1\" }."),
    AGENT_R0637: withFix("Give the Agent Invoker a non-empty string id, such as { id: \"user-1\" }."),
    AGENT_R0638: withFix("Give the Agent Invoker meta as a plain object, such as meta: { team: \"support\" }, or remove meta."),
    AGENT_R0639: withFix("Pass defineAgent({ invoker: { profiles } }) an array of Agent Invoker objects, or remove profiles."),
    AGENT_R0640: withFix("Give each Agent Invoker Profile in defineAgent({ invoker: { profiles } }) a different id."),
    AGENT_R0641: withFix("Pass defineAgent({ invoker }) an object, such as { profiles, resolve }, or remove invoker."),
    AGENT_R0642: withFix("Pass defineAgent({ invoker: { resolve } }) a function that returns the Agent Invoker, or remove resolve."),
    AGENT_R0643: withFix("Select an Agent Invoker Profile id that defineAgent({ invoker: { profiles } }) defines, or add a profile with the id that the message names."),
    AGENT_R0696: withFix("Give the Agent tool that the message names an inputSchema that implements Standard Schema, such as a Zod or Valibot schema, or a JSON Schema object. Set the replay of the tool to \"safe\" or \"never\", or remove it."),
    AGENT_R0711: withFix("Set the Invocation timeout to 2147483647 milliseconds or less."),
    AGENT_R0726: {
      why: ({ message }: { message?: unknown }) => {
        const reason = String(message ?? "");
        try {
          const payload: unknown = JSON.parse(reason);
          if (payload !== null && typeof payload === "object" && "error" in payload) {
            const providerError = payload.error;
            if (providerError !== null && typeof providerError === "object" && "message" in providerError) {
              const providerMessage = providerError.message;
              if (typeof providerMessage === "string") return providerMessage;
            }
          }
        } catch {
          return reason;
        }
        return reason;
      },
      fix: ({ message }: { message?: unknown }) => {
        const reason = String(message ?? "");
        if (/requires a newer version of Codex/i.test(reason)) return "Upgrade the Codex CLI in the Agent runner and redeploy it, then start a new run.";
        if (/configured model|model .*support/i.test(reason)) return "Choose a configured model supported by the installed provider, or update the provider runtime, then start a new run.";
        if (/spend.?cap|spend(ing)? limit|budget.*exceed/i.test(reason)) return "Raise the provider workspace spending limit or wait for its billing reset, then start a new run.";
        if (/rate.?limit|too many requests|quota.*exhaust/i.test(reason)) return "Wait for the provider quota to reset, then retry. Reduce concurrent runs if this keeps happening.";
        if (/unauthori[sz]ed|authentication|signed out|invalid.api.key/i.test(reason)) return "Sign in again or update the provider credential, then retry.";
        return "Check the provider diagnostic details and service status before retrying.";
      },
    },
    AGENT_R0727: withFix("Pass a non-empty run id to the Agent Run Events call."),
    AGENT_R0728: withFix("Pass an event object with a non-empty type, such as { type: \"progress\" }."),
    AGENT_R0729: withFix("Make the defineAgentRunEvents({ store }) store have append(), read(), and subscribe() functions."),
    AGENT_R0730: withFix("Pass defineAgentRunEvents() an object with a store."),
    AGENT_R0731: withFix("Pass defineAgent({ runEvents }) the value that defineAgentRunEvents() returns."),
    AGENT_R0744: withFix("Return only JSON values from the Agent, such as strings, numbers, arrays, and plain objects. Convert a Date with toISOString()."),
    AGENT_R0745: withFix("Throw an Error object, not a string or another value, from the Agent, its tools, and its Driver. Read error.cause for the value that was thrown."),
    AGENT_R0746: withFix("Throw an Error that is not frozen from the Agent, its tools, and its Driver. Read error.cause for the original error."),
    AGENT_R0747: withFix("Keep the Agent Invocations store that recorded the Channel delivery. If you changed or cleared it, start a new Invocation from the Channel."),
    AGENT_R0784: providerFailure,
    AGENT_R0785: providerFailure,
    AGENT_R0786: providerFailure,
    AGENT_R0856: providerFailure,
    AGENT_R0857: providerFailure,
    AGENT_R0858: withFix("Make the Agent result have toUIMessageStream(), return an async iterable or text, or use another stream output than \"ui-message-stream\"."),
    AGENT_R0868: withFix("Give each trigger a non-empty name, such as \"review-pr\"."),
    AGENT_R0869: withFix("Name each trigger with a letter followed by letters, digits, -, or _, such as \"review-pr\"."),
    AGENT_R0870: withFix("Give each trigger of the Channel that the message names a different name, or list that Channel only once in defineAgent({ channels })."),
    AGENT_R0871: withFix("Use a trigger id that a Channel of this Agent defines, such as \"slack.message\"."),
    AGENT_R0878: withFix("Give the Workspace reference a non-empty name, such as the file name of the Workspace Definition without .ts."),
    AGENT_R0879: withFix("Remove the options that the message names from the Workspace reference, or put them in the Workspace Definition."),
    AGENT_R0880: withFix("Pass defineWorkspace() an object, such as defineWorkspace({ sources })."),
    AGENT_R0881: withFix("Remove name from defineWorkspace(). ViteHub takes the Workspace name from the file name, so rename the file instead."),
    AGENT_R0882: withFix("Remove the defineWorkspace() options that the message names, and give materialize one of the values that the message lists."),
    AGENT_R0883: withFix("Give the Workspace Source that a Capability contributes a key that the Workspace Definition does not use, or remove one of the two Sources."),
    AGENT_R0885: withFix("Rename the Workspace binding \"sources\". To show Sources to the model, use ::source blocks in the Driver instructions."),
    AGENT_R0886: withFix("Rename the Workspace binding that the message names to letters, digits, _, $, and -, with dots between parts, such as \"repo.name\"."),
    AGENT_R0887: withFix("Give the Agent a Workspace that this binding can read, or make the binding a string, number, boolean, or null."),
    AGENT_R0888: withFix("Make the Workspace binding that the message names a string, number, boolean, null, or { path }."),
    AGENT_R0934: withFix("Pass replayChannel() or vitehub channels replay a label of 1 to 512 characters, a positive integer limit, a non-empty cursor, a query object, and only the options that the message names."),
    AGENT_R0935: withFix("Change the history query that the message names so that the history of the Channel adapter accepts it."),
    AGENT_R0936: withFix("Pass the cursor from the last replay result, and make the history of the Channel adapter return a new cursor for each page."),
    AGENT_R0970: withFix("Give defineAgent({ driver: { requirements } }) a list of command names, and a launch resolver when driver.launch is set. A message about a cancellation request means that someone cancelled the Invocation, so start a new one if you need it."),
    AGENT_R0971: withFix("Set defineAgent({ driver: { toolchain } }) to \"project\" or an object with node, packageManager, or fallbackNode. For vitehub agent invocations, check that --url points to a running ViteHub app that uses the same vite-hub version."),
    AGENT_R0972: withFix("Move driver.toolchain to sandbox.toolchain when the Agent has a sandbox. For vitehub agent invocations cancel, start the Vite dev server first and read the HTTP error in the message."),
    AGENT_R0973: withFix("Check that the Agent Invocations store answers within its storeTimeoutMs, or set defineAgentInvocations({ enforcement: \"best-effort\" }). Run the Invocation again when the store is fast again."),
    AGENT_R0974: withFix("Call invocations.cancel(id) again and read its result, and check that the Agent Invocations store answers fast."),
    AGENT_R0976: withFix("Use a gateway that serves this Driver, set its baseURL for the Driver, set driver.model when the message asks for it, remove driver.gateway from a Driver that signs in to its own service, or use chatgpt() only with codexDriver() or a model-backed Driver, as the message shows."),
    AGENT_R0979: withFix("Remove the variables that the message names from driver.env, because driver.gateway sets them."),
    AGENT_R0954: withFix("Pass defineAgent({ sandbox }) a Sandbox Definition with a runtime."),
    AGENT_R0955: withFix("Use codexDriver() or claudeCodeDriver() as the driver of an Agent with a sandbox."),
    AGENT_R0956: withFix("Remove driver.launch from an Agent with a sandbox. The Sandbox starts the provider."),
    AGENT_R0957: withFix("Remove driver.credentials and driver.credentialProfile, and write the provider credentials with sandbox.home.files or sandbox.env."),
    AGENT_R0958: withFix("Remove the Workspace from an Agent with a sandbox, and use sandbox.checkout or sandbox.cwd for the working tree."),
    AGENT_R0959: withFix("Run an Agent with a sandbox on a Node.js host, not on Workers or Deno."),
    AGENT_R0932: withFix("Configure Agent Invocations or the Console, or pass force to the replay. Use an Agent Invocation store that has delete(), deleteUser(), and prune(), such as a ViteHub store."),
    AGENT_R0933: withFix("Pass the history trigger when the Channel has more than one trigger, and give the value that the message names a non-empty string of at most 512 characters."),
    AGENT_R0929: withFix("Rename the Channel message method that the message names, because channel, data, and kind are reserved, or pass prune({ olderThanMs }) a non-negative safe integer."),
    AGENT_R0938: withFix("Set defineAgent({ driver: { cwd } }) to the path or resolver of an existing directory. For a Gmail response, check the Gmail API scopes of the OAuth client and run again."),
    AGENT_R0001: {
      why: ({ name, available }: { name: string, available: string[] }) => formatUnknownAgentMessage(name, available, { prefix: true }),
      fix: "Use a discovered Agent name. Check the Agent Definition and the ViteHub Agent plugin configuration.",
    },
    AGENT_R0002: {
      why: ({ name }: { name: string }) => `[vitehub] Agent "${name}" did not export a valid default agent.`,
      fix: "Export the result of defineAgent() as the default export of the Agent Definition.",
    },
    AGENT_C0001: {
      why: "[vitehub] Invalid agent definition.",
      fix: "Pass an Agent Definition created with defineAgent().",
    },
    AGENT_C0002: {
      why: "[vitehub] defineCapability() requires a capability definition.",
      fix: "Pass an object with a non-empty id to defineCapability().",
    },
    AGENT_C0003: {
      why: "[vitehub] Capability definitions require a non-empty string id.",
      fix: "Set the Capability id to a string that starts with a letter.",
    },
    AGENT_C0004: {
      why: ({ id }: { id: string }) => `[vitehub] Capability id "${id}" must be a stable identifier.`,
      fix: "Start the id with a letter. Use only letters, numbers, hyphens, underscores, and dots.",
    },
    AGENT_C0005: {
      why: ({ capability }: { capability: string }) => `[vitehub] Capability "${capability}" trigger names must be non-empty strings.`,
      fix: "Set each trigger name to a non-empty string that starts with a letter.",
    },
    AGENT_C0006: {
      why: ({ capability, name }: { capability: string, name: string }) => `[vitehub] Capability "${capability}" trigger "${name}" must be a stable local identifier.`,
      fix: "Start the trigger name with a letter. Use only letters, numbers, hyphens, and underscores.",
    },
    AGENT_C0007: {
      why: ({ label }: { label: string }) => `[vitehub] ${label} mode must be "read" or "write".`,
      fix: 'Set mode to "read" or "write", or omit it to use "read".',
    },
    AGENT_C0008: {
      why: "[vitehub] defineAgent({ capabilities }) must be an ordered array.",
      fix: "Pass an array of Capabilities in execution order.",
    },
    AGENT_R0941: withFix("Set the Forge credentials that the message names in Server Env, such as VITEHUB_GITHUB_TOKEN."),
    AGENT_R1005: {
      why: ({ trigger }: { trigger: string }) => `[vitehub] Channel trigger "${trigger}" declares durableState: true, but it ran without the Channel's State.`,
      fix: "Run the trigger through the Channel's webhook route, its webhook queue or context.dispatch(), and give the Agent a durable state provider.",
    },
    AGENT_R1007: withFix("Set defineAgent({ messages: { loading } }) without delivery: \"manual\" when you use messages.allowSilentReply, or remove allowSilentReply."),
    AGENT_R1013: withFix("Set driver.gateway to typesafe(), vercel(), or cloudflare() from @vite-hub/gateways, so Jev questions can run."),
    AGENT_R1027: withFix("Use maxAge or maxRecords in agent.invocations.retention on D1, or set agent.invocations.databaseUrl to a SQLite file."),
    AGENT_R1028: withFix("Add the D1 binding that the message names to the Worker, or set agent.invocations.databaseUrl."),
    AGENT_R1030: withFix("Set database in vitehub(), and run the Agent in the ViteHub server."),
    AGENT_R1031: withFix("Run the Agent in the ViteHub server, so the default journal knows the project root, or set agent.invocations to false."),
    AGENT_R1033: withFix("Call getAgentInvocations() in the ViteHub server of an app with Agents, and do not set agent.invocations to false."),
    AGENT_R1029: {
      why: "The default Agent Invocation journal cannot open a file: URL in a Cloudflare Worker.",
      fix: "Set VITEHUB_AGENT_INVOCATIONS_DATABASE_URL or agent.invocations.databaseUrl to a remote libSQL URL, or remove the file URL to use the host default journal.",
    },
    AGENT_R1036: {
      why: "The default Agent Invocation journal selected SQLite or libSQL, but the server was built without the libSQL driver.",
      fix: "Set agent.invocations.databaseUrl to the libSQL URL in the build, so a Cloudflare build includes the driver, or remove VITEHUB_AGENT_INVOCATIONS_DATABASE_URL to use D1 or memory.",
    },
    AGENT_R1024: {
      why: "The ChatGPT access token expired during this Invocation.",
      fix: "Start a new Invocation to resolve a fresh token. Review completed tool effects before retrying. ViteHub does not replay the interrupted Invocation automatically.",
    },
    AGENT_R1015: {
      why: "The ChatGPT gateway requires ViteHub to own the Codex launch and its credentials.",
      fix: "Remove driver.launch, providerSettings.launchArgs, binaryPath, homePath, shadowHomePath and sandbox when using chatgpt(). Install @openai/codex in the app and use a local Codex Driver with Capability tools.",
    },
    AGENT_R1016: {
      why: ({ problem }: { connection: string, problem: string }) => `The ChatGPT Connection cannot provide plan access (${problem}).`,
      fix: ({ connection }: { connection: string, problem: string }) => `Enable Connections, grant this Agent read access, and run vitehub connections connect ${connection}. For invalid-user, check OpenAI status before signing in again. No API key fallback is used.`,
    },
    AGENT_R1017: {
      why: "The ChatGPT plan usage limit was reached.",
      fix: "Check https://chatgpt.com/settings/usage and wait for the limit to reset. ViteHub never switches to API billing.",
    },
    AGENT_R1018: {
      why: "This ChatGPT account is not eligible for plan usage.",
      fix: "Check the account's Plus or Pro plan and OpenAI's Sign in with ChatGPT eligibility requirements.",
    },
    AGENT_R1019: {
      why: "The ChatGPT plan endpoint rejected an unsupported capability.",
      fix: "Use function tools or web search. Remove hosted MCP, connectors, tool_search, file search, code interpreter, image generation and computer use.",
    },
    AGENT_R1020: {
      why: "ChatGPT plan usage is temporarily unavailable after bounded retries.",
      fix: "Retry later and check OpenAI status. Keep the existing grant; do not sign in repeatedly.",
    },
    AGENT_R1022: {
      why: "ChatGPT denied plan access with HTTP 403. Codex did not preserve the provider error code.",
      fix: "Check account eligibility, the issued client ID, resource and plan scopes. OpenAI may require app approval. ViteHub does not switch billing or erase the grant.",
    },
    AGENT_R1021: {
      why: "OpenAI rejected the app's ChatGPT plan configuration or request route.",
      fix: "Check the issued client ID, resource, plan scopes, POST /v1/responses route and OpenAI app eligibility. Do not retry with an API key.",
    },
    AGENT_R1023: {
      why: "ChatGPT plan inference failed without a provider error code. Codex can discard error codes from failed response streams.",
      fix: "Check https://chatgpt.com/settings/usage, OpenAI status, the selected model and Connection scopes. Review completed tool effects before retrying. ViteHub has not switched billing or erased the grant.",
    },
    AGENT_C0009: {
      why: ({ id }: { id: string }) => `[vitehub] Duplicate capability id "${id}" in one agent.`,
      fix: "Remove the duplicate Capability or give each Capability a unique id.",
    },
    AGENT_R1038: {
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
      fix: "Pass driver.workspaceWrite as { network?: boolean, packageCaches?: boolean }, or remove it.",
    },
    AGENT_R1037: {
      why: ({ name }: { name: string }) => `[vitehub] Agent "${name}" owns a Workspace, but the defineAgent() options that its file exports have no workspace key. A Capability, Channel, preset, parent, or configure callback added the Workspace. Add workspace: {} to its defineAgent() options.`,
      fix: "Add workspace: {} to the defineAgent() options in the Agent file. ViteHub reads the Workspace of a folder Agent only from this key, without running the module.",
    },
    AGENT_R1039: {
      why: ({ value }: { value: unknown }) => `[vitehub] Agent Invocation afterSequence must be a non-negative safe integer, but it is ${typeof value === "string" ? JSON.stringify(value) : String(value)}.`,
      fix: "Pass the sequence of the last observation that you read, or 0 to read all observations. Convert a value from a query string with Number() first.",
    },
    AGENT_R1044: {
      why: ({ registration }: { registration: string }) => `[vitehub] Webhook registration "${registration}" does not verify requests, and it does not opt out of verification.`,
      fix: "Set secret, the name of the server variable that holds the secret, with secretHeader, signature: \"bearer\", or signature: { verify }. To accept unsigned requests on purpose, set secret: false.",
    },
    AGENT_R0003: {
      why: ({ name }: { name: string }) => `[vitehub:agent] Tool "${name}" failed with a retryable policy decision.`,
      fix: "Retry the tool when its policy permits execution. Do not bypass the policy.",
    },
    AGENT_C0010: {
      why: ({ id, unsupported }: { id: string, unsupported: string[] }) => `[vitehub] Invocation-resolved Capability "${id}" cannot contribute ${unsupported.join(", ")}. Attach definition-time behavior in a static capabilities array.`,
      fix: "Move triggers, workspaceSources, and chat access to a static capabilities array.",
    },
    AGENT_CAPABILITY_EXTEND_ID_CHANGED: {
      why: ({ id }: { id: string }) => `[vitehub] Capability "${id}" extend() must return a Capability with the same id.`,
      fix: "Return a Capability with the same `id` from the Capability `extend()` function, such as `{ ...inherited, tools }`.",
    },
    AGENT_CAPABILITY_ID_MISSING: {
      why: "[vitehub] Agent layers require explicit capability definitions with stable IDs.",
      fix: "Pass Capability objects with a string `id` in `defineAgent({ capabilities })` when the Agent uses `extends`.",
    },
    AGENT_CHANNEL_ACTIVITY_UNSUPPORTED: {
      why: ({ channelId }: { channelId: string }) => `Agent channel ${channelId} does not support activity.`,
      fix: "Pass the id of a Channel that has an `activity` adapter to `publishAgentActivity({ channelId })`.",
    },
    AGENT_CHANNEL_DRIVER_EXTERNAL: {
      why: ({ channel }: { channel: string }) => `[vitehub] The Channel "${channel}" sets driver: "external". An external Driver runs outside the app, so a Channel cannot start Invocations with it.`,
      fix: "Set `driver` of the Channel to a Driver that ViteHub runs, such as `codexDriver()` or `claudeCodeDriver()`, or remove it.",
    },
    AGENT_CHANNEL_DRIVER_OUTPUT: {
      why: ({ channel }: { channel: string }) => `[vitehub] The Channel "${channel}" cannot replace the Agent Driver's output contract.`,
      fix: "Reuse the Agent Driver's output schema or remove the Channel output override. If the Agent uses `driver.ask`, remove the Channel Driver override or use a separate Agent.",
    },
    AGENT_CHANNEL_HISTORY_INVALID: {
      why: ({ kind, detail }: { kind: string, detail: string }) => `[vitehub] channelAdapter("${kind}", { history }) ${detail}`,
      fix: "Pass `history` in `channelAdapter(kind, { history })` as `{ collection, key }` with a Collection from `defineCollection()`, and set `history.trigger` to a trigger of the Channel when it has more than one.",
    },
    AGENT_CHANNEL_HISTORY_MISSING: {
      why: ({ channel }: { channel: string }) => `[vitehub] Channel "${channel}" has no history. Add history to its defineChannel() or channelAdapter() options.`,
      fix: "Add `history` to the `defineChannel()` or `channelAdapter()` options of the Channel, or replay a Channel that has it.",
    },
    AGENT_CHANNEL_HISTORY_TRIGGER_UNKNOWN: {
      why: ({ channel, triggers }: { channel: string, triggers: string }) => `[vitehub] Channel "${channel}" history trigger must name one of the Channel triggers: ${triggers}.`,
      fix: "Set `history.trigger` of the Channel to the name of one of its triggers.",
    },
    AGENT_CHANNEL_MESSAGE_INVALID: {
      why: ({ kind, option }: { kind: string, option: "message" | "message: { methods }" }) => `[vitehub] channelAdapter("${kind}", { ${option} }) expects an object.`,
      fix: "Pass `message` in `channelAdapter(kind, { message })` as an object, and `message.methods` as an object of functions.",
    },
    AGENT_CHANNEL_MESSAGE_METHOD_INVALID: {
      why: ({ kind, name }: { kind: string, name: string }) => `[vitehub] Channel "${kind}" message method "${name}" must be a function or { read: true, handler }.`,
      fix: "Give each entry of `message.methods` in `channelAdapter(kind, { message })` a function or `{ read: true, handler }`.",
    },
    AGENT_CHANNEL_NOT_FOUND: {
      why: ({ channel }: { channel: string }) => `[vitehub] Agent has no Channel "${channel}".`,
      fix: "Pass the name of a Channel that the Agent uses, and check the spelling of the name in the message.",
    },
    AGENT_CHANNEL_ON_TRIGGER_NAME_TAKEN: {
      why: ({ name }: { name: string }) => `[vitehub] "${name}" is the trigger that runs the \`on\` handlers. Give the "${name}" trigger another name.`,
      fix: "Rename the Channel trigger that the message names.",
    },
    AGENT_CHANNEL_ON_WEBHOOK_TRIGGER: {
      why: ({ kind, trigger }: { kind: string, trigger: string }) => `[vitehub] The \`on\` handlers of the "${kind}" Channel receive its webhook, so the trigger "${trigger}" cannot. Set \`webhooks: []\` on it to run it only through dispatch, pull, or sendChannelTrigger().`,
      fix: "Set `webhooks: []` on the trigger that the message names, or make it an `on` handler.",
    },
    AGENT_CHANNEL_PULL_CURSOR_INVALID: {
      why: ({ key, cursor, next, kind }: { key: string, cursor: string | number, next: string | number | undefined, kind: "back" | "gap" | "repeated" | "stuck" }) => kind === "gap"
        ? `[vitehub] context.pull("${key}") has a gap: expected cursor ${cursor}, received ${next}.`
        : kind === "back"
          ? `[vitehub] context.pull("${key}") moved its cursor back from ${cursor} to ${next}.`
          : kind === "stuck"
            ? `[vitehub] context.pull("${key}") reported more items without advancing its cursor ${cursor}.`
            : `[vitehub] context.pull("${key}") repeated cursor ${next}.`,
      fix: "Make the `context.pull()` fetch function start each page at the given cursor, move `next` forward, and return `more: false` on the last page.",
    },
    AGENT_CHANNEL_PULL_CURSOR_TYPE_CHANGED: {
      why: ({ key, cursorType }: { key: string, cursorType: string }) => `[vitehub] The saved cursor of context.pull("${key}") is not a ${cursorType}.`,
      fix: "Keep `initialCursor` of `context.pull()` the same type as the saved cursor, or pass a new `key` to start a new cursor.",
    },
    AGENT_CHANNEL_PULL_OPTIONS_INVALID: {
      why: ({ key, need }: { key: string, need: "a fetch function" | "a non-empty key" | "a string or finite number initialCursor" | "the trigger that admits its items" }) => key ? `[vitehub] context.pull("${key}") needs ${need}.` : `[vitehub] context.pull() needs ${need}.`,
      fix: "Pass `key`, `initialCursor` (a string or a number), `fetch`, and `trigger` to `context.pull({ key, initialCursor, fetch, trigger })`.",
    },
    AGENT_CHANNEL_PULL_PAGE_INVALID: {
      why: ({ key, cursorType }: { key: string, cursorType: string }) => `[vitehub] context.pull("${key}") fetch must return { items, next, more } with a ${cursorType} next cursor.`,
      fix: "Return `{ items, next, more }` from the `context.pull()` fetch function, with `next` of the same type as `initialCursor`.",
    },
    AGENT_CHANNEL_PULL_STATE_MISSING: {
      why: ({ triggerId }: { triggerId: string }) => `[vitehub] Channel trigger "${triggerId}" can pull only with the Channel's State. Run it through the Channel's webhook route.`,
      fix: "Call `context.pull()` only in a trigger that runs from the Channel webhook route, where the Channel State is bound.",
    },
    AGENT_CHANNEL_SKIP_REPLY_REASON_MISSING: {
      why: ({ name }: { name: string }) => `[vitehub] ${name} requires a non-empty reason.`,
      fix: "The model called the skip reply tool that the message names without a reason. It reads this error and can call the tool again; if it does not, tell it in the Agent instructions to give a short `reason` when it skips a reply.",
    },
    AGENT_CHANNEL_STATE_DURATION_INVALID: {
      why: ({ name, allowZero }: { name: "ttlMs" | "waitMs", allowZero: boolean }) => `[vitehub] channelState.transaction() ${name} must be a ${allowZero ? "non-negative" : "positive"} finite number.`,
      fix: "Pass `ttlMs` as a number above 0 and `waitMs` as a number of 0 or more to `channelState.transaction(key, run, { ttlMs, waitMs })`.",
    },
    AGENT_CHANNEL_STATE_LOCK_BUSY: {
      why: ({ key, waitMs }: { key: string, waitMs: number }) => `[vitehub] Channel State lock "${key}" is still held after ${waitMs} ms.`,
      fix: "Retry later: a webhook delivery retries by itself. If the lock stays busy, raise `waitMs` of `channelState.transaction()` or make the work that holds the lock shorter.",
    },
    AGENT_CHANNEL_STATE_QUEUE_MISSING: {
      why: "[vitehub] Channel State writes with a delivery need a queue-capable State.",
      fix: "Use a queue-capable Agent State, such as `vitehub({ agent: { providers: { state: { driver: \"sqlite\" } } } })`, for Channels that queue deliveries.",
    },
    AGENT_CHANNEL_STATE_TRANSACTION_INVALID: {
      why: ({ need }: { need: "a callback" | "a non-empty key" }) => `[vitehub] channelState.transaction() needs ${need}.`,
      fix: "Call `channelState.transaction(key, run)` with a non-empty string key and a callback function.",
    },
    AGENT_CHANNEL_STATE_TRANSACTION_NESTED: {
      why: ({ key }: { key: string }) => `[vitehub] Channel State key "${key}" already has a transaction in this trigger call.`,
      fix: "Use one `channelState.transaction()` per key in a trigger call, and read and write that key inside its callback.",
    },
    AGENT_CHANNEL_TASK_AGENT_AMBIGUOUS: {
      why: ({ channel, agents }: { channel: string, agents: string }) => `[vitehub] Channel "${channel}" is served by more than one Agent (${agents}). Give the Channel one Agent.`,
      fix: "Use the Channel that the message names in one Agent only.",
    },
    AGENT_CHANNEL_TASK_DELAY_INVALID: {
      why: "[vitehub] enqueueChannelTask() delayMs must be a non-negative integer.",
      fix: "Pass `delayMs` to `enqueueChannelTask()` as a whole number of milliseconds, 0 or more.",
    },
    AGENT_CHANNEL_TASK_KEY_INVALID: {
      why: ({ method }: { method: "cancelChannelTask" | "enqueueChannelTask" }) => method === "enqueueChannelTask"
        ? "[vitehub] enqueueChannelTask() key must be a non-empty string."
        : "[vitehub] cancelChannelTask() needs the non-empty key that the task was enqueued with.",
      fix: "Pass `key` as a non-empty string, and pass `cancelChannelTask()` the key that `enqueueChannelTask()` used.",
    },
    AGENT_CHANNEL_TASK_NAME_MISSING: {
      why: ({ method, target }: { method: "cancelChannelTask" | "enqueueChannelTask" | "sendChannelTrigger", target: "task" | "trigger" }) => `[vitehub] ${method}() needs a non-empty Channel name and ${target} name.`,
      fix: "Pass a non-empty Channel name and a non-empty task or trigger name to the function that the message names.",
    },
    AGENT_CHANNEL_TASK_NOT_BEFORE_INVALID: {
      why: "[vitehub] enqueueChannelTask() notBefore must be a valid Date or a finite timestamp.",
      fix: "Pass `notBefore` to `enqueueChannelTask()` as a valid `Date` or a timestamp in milliseconds.",
    },
    AGENT_CHANNEL_TASK_QUEUE_MISSING: {
      why: ({ channel }: { channel: string }) => `[vitehub] Channel "${channel}" has no running webhook queue. Channel tasks need a declared Channel webhook and durable SQLite or libSQL Agent State in the same persistent Node server. Standalone serverless Schedule and API entries are not supported.`,
      fix: "Declare a webhook for the Channel, give the Agent SQLite or libSQL Agent State, and call the function from the persistent Node server that hosts the webhook.",
    },
    AGENT_CHANNEL_TASK_START_CONFLICT: {
      why: "[vitehub] enqueueChannelTask() takes notBefore or delayMs, not both.",
      fix: "Pass `notBefore` or `delayMs` to `enqueueChannelTask()`, not both.",
    },
    AGENT_CODEX_ISOLATION_LAUNCH_ARGS: {
      why: "[vitehub] Codex launch arguments conflict with isolated mode.",
      fix: "Remove plugin configuration overrides, flags that disable selected plugins or turn on isolated features, unclosed quotes, trailing backslashes, or the end-of-options marker from the launch arguments.",
    },
    AGENT_CONFIGURED_OPTIONS_INVALID: {
      why: "[vitehub] A configured Agent requires only options defaults and a configure callback.",
      fix: "Pass only `options` (an object), `configure` (a function), and an optional `configKey` to `defineAgent({ options, configure })`.",
    },
    AGENT_CONFIGURE_RESULT_INVALID: {
      why: "[vitehub] Agent configure must return an Agent Definition created by defineAgent().",
      fix: "Return `defineAgent({ ... })` from the `configure` callback of `defineAgent({ options, configure })`.",
    },
    AGENT_CONFIG_KEY_INVALID: {
      why: "[vitehub] Agent configKey must be a non-reserved configuration key.",
      fix: "Set `configKey` in `defineAgent({ options, configure, configKey })` to a camelCase name that is not an Agent option, such as `\"babysitter\"`.",
    },
    AGENT_CUSTOM_INSTRUCTIONS_NOT_STRING: {
      why: "[vitehub] context.customInstructions must be a string.",
      fix: "Pass the custom instructions as a Markdown string in `context.customInstructions`, or omit the value.",
    },
    AGENT_CUSTOM_INSTRUCTIONS_REFERENCE_INVALID: {
      why: "[vitehub] context.customInstructions is available only through the authored {{{ context.customInstructions }}} slot.",
      fix: "Remove `data.context.customInstructions` bindings from the Agent instructions and write the exact `{{{ context.customInstructions }}}` slot instead.",
    },
    AGENT_CUSTOM_INSTRUCTIONS_SLOT_MISSING: {
      why: "[vitehub] context.customInstructions requires a {{{ context.customInstructions }}} slot outside code in the Agent instructions.",
      fix: "Add a `{{{ context.customInstructions }}}` line outside code blocks to the Agent instructions, or do not pass `context.customInstructions`.",
    },
    AGENT_DISPATCH_DRY_RUN_WITH_QUEUE: {
      why: ({ channelId }: { channelId: string }) => `[vitehub] Channel "${channelId}" cannot combine dispatch dryRun with queue.`,
      fix: "Remove `dryRun` or `queue` from the `dispatch()` options. A queued dispatch cannot be a dry run.",
    },
    AGENT_DISPATCH_QUEUE_UNAVAILABLE: {
      why: ({ channelId }: { channelId: string }) => `[vitehub] Channel "${channelId}" can queue dispatched items only from its webhook route with a queue-capable State.`,
      fix: "Call `dispatch(items, { queue: true })` only in a trigger that runs from the Channel webhook route, and give the Agent SQLite or libSQL Agent State.",
    },
    AGENT_DISPATCH_TRIGGER_UNKNOWN: {
      why: ({ channel, trigger }: { channel: string, trigger: string }) => `[vitehub] Channel "${channel}" has no trigger "${trigger}" to dispatch to.`,
      fix: "Set `dispatch(items, { trigger })` to the name of a trigger of the Channel.",
    },
    AGENT_EXECUTION_BUDGET_AI_SDK_UNSUPPORTED: {
      why: "[vitehub] Execution budgets require AI SDK wrapLanguageModel support.",
      fix: "Upgrade the `ai` package to a version that exports `wrapLanguageModel`, or turn the execution budget off.",
    },
    AGENT_EXTENDS_INVALID: {
      why: "[vitehub] defineAgent({ extends }) requires an Agent Definition created by defineAgent().",
      fix: "Import the parent Agent Definition that `defineAgent()` returns and pass it to `defineAgent({ extends })`.",
    },
    AGENT_EXTERNAL_DRIVER_RUN: {
      why: ({ agent }: { agent: string }) => `[vitehub] Agent ${JSON.stringify(agent)} has driver: "external", so a process outside this app runs it. ViteHub does not run it.`,
      fix: "Run the Agent where it lives, such as Codex or Claude Code on a laptop or a CI runner, and import its session with `importAgentSession()` from `@vite-hub/agent/sessions`. To run the Agent in this app, give it a model, provider, run, or ask Driver.",
    },
    AGENT_EXTERNAL_DRIVER_RUNTIME: {
      why: "[vitehub] defineAgent({ driver: \"external\" }) cannot have a Workflow runtime. A process outside the app runs the Agent, so no Workflow can run it.",
      fix: "Remove `runtime` from the Agent Definition. An external Agent has no runtime.",
    },
    AGENT_FORGE_ACTIVITY_FAILED: {
      why: "[vitehub] Forge pull request activity initialization failed.",
      fix: "Check that the Forge token can write comments in the repository. Read `error.cause` for the Forge error.",
    },
    AGENT_FORGE_ACTIVITY_TARGET_INVALID: {
      why: "[vitehub] Forge Agent activity requires a target with repository and issue.",
      fix: "Set `run.activity.target` to `{ repository: \"owner/name\", issue: <number> }` when you start the Invocation.",
    },
    AGENT_FORGE_AGENT_IDENTITY_MISSING: {
      why: "[vitehub] Forge activity session links require an Agent identity.",
      fix: "Start the Invocation through a named Agent, or remove `publicUrl` from the `activity` option of the Channel.",
    },
    AGENT_FORGE_EFFECT_FAILED: {
      why: ({ status }: { status: number }) => `[vitehub] Forge delivery effect failed with ${status}.`,
      fix: "Check that the Forge token can write issues and merge requests or pull requests in the repository. Read `error.cause` for the Forge error. A retry helps only for 429 or 5xx.",
    },
    AGENT_FORGE_IDENTITY_UNRESOLVED: {
      why: "[vitehub] Forge Agent activity could not resolve the authenticated identity.",
      fix: "Set the Channel `token`, VITEHUB_GITLAB_TOKEN, or VITEHUB_FORGEJO_TOKEN to a token that can read its own user.",
    },
    AGENT_FORGE_LIFECYCLE_UPDATE_UNSUPPORTED: {
      why: "[vitehub] Forge pull request lifecycle invocations cannot update a triggering comment.",
      fix: "Call `message.reply()` instead of `message.update()` when a pull request event starts the Invocation, because no triggering comment exists.",
    },
    AGENT_FORGE_METADATA_FAILED: {
      why: ({ status }: { status: number }) => `[vitehub] Forge metadata request failed with ${status}.`,
      fix: "Check that the Forge token can read the repository and its merge requests or pull requests. Read `error.cause` for the Forge error. A retry helps only for 429 or 5xx.",
    },
    AGENT_FORGE_REVIEW_UNSUPPORTED: {
      why: "[vitehub] GitLab has no request changes review. Use an approve or comment review.",
      fix: "Send an `APPROVE` or `COMMENT` review effect to a `gitlab()` Channel.",
    },
    AGENT_FORGE_WEBHOOK_SECRET_MISSING: {
      why: ({ kind }: { kind: "forgejo" | "gitlab" }) => `[vitehub] ${kind}() requires webhookSecret or ${kind.toUpperCase()}_WEBHOOK_SECRET.`,
      fix: "Set `webhookSecret` in the Channel options, or set VITEHUB_GITLAB_WEBHOOK_SECRET or VITEHUB_FORGEJO_WEBHOOK_SECRET.",
    },
    AGENT_GITHUB_ACTIVITY_AGENT_MISSING: {
      why: "GitHub activity session links require an Agent identity.",
      fix: "Run the GitHub Channel from an Agent Definition so the activity has an Agent identity, or remove `activity.publicUrl` from the GitHub Channel options.",
    },
    AGENT_GITHUB_PULL_REQUEST_TRIGGER_DISABLED: {
      why: ({ trigger }: { trigger: string }) => `[vitehub] The github() Channel has the pull request trigger "${trigger}", but \`pullRequest\` is not set, so the Channel does not read pull request events.`,
      fix: "Set `pullRequest` on the github() Channel, such as `pullRequest: { reply: false }`, or remove the trigger.",
    },
    AGENT_GITHUB_PULL_REQUEST_TRIGGER_INPUT_INVALID: {
      why: ({ trigger }: { trigger: string }) => `[vitehub] sendChannelTrigger() for the GitHub pull request trigger "${trigger}" needs \`{ pullRequest: { repository: "owner/repo", number } }\`, with an optional string \`id\` and \`body\`.`,
      fix: "Pass `{ pullRequest: { repository: \"owner/repo\", number: 42 } }`. Set `id` to a non-empty string to send the run once, and `body` to the request text.",
    },
    AGENT_GITHUB_PULL_REQUEST_TRIGGER_QUEUED_INPUT_INVALID: {
      why: ({ trigger }: { trigger: string }) => `[vitehub] A queued sendChannelTrigger() run of the GitHub pull request trigger "${trigger}" has no stored command or pull request. A deploy can change the stored input while the run waits.`,
      fix: "Call sendChannelTrigger() again. Before you deploy a change to the trigger, let queued server sends finish.",
    },
    AGENT_GMAIL_AGENT_AMBIGUOUS: {
      why: ({ agents }: { agents: string }) => `[vitehub] gmailChannelStatus() found more than one Agent that uses this Channel: ${agents}. Pass the \`agent\` option.`,
      fix: "Pass `gmailChannelStatus(channel, { agent })` with the name of one Agent that the message lists.",
    },
    AGENT_GMAIL_AGENT_MISSING: {
      why: "[vitehub] pollGmailChannel() found no Agent that uses this Channel.",
      fix: "Pass `pollGmailChannel()` a Gmail Channel that an Agent of the app uses.",
    },
    AGENT_GMAIL_CHANNEL_EXPECTED: {
      why: ({ method }: { method: "gmailChannelStatus" | "gmailClient" | "pollGmailChannel" | "syncGmailChannel" }) => `[vitehub] ${method}() expects a Channel from gmail().`,
      fix: "Pass the Channel that `gmail()` returns to the function that the message names.",
    },
    AGENT_GMAIL_CONNECTION_AGENT_UNRESOLVED: {
      why: ({ agents, connection }: { agents: string, connection: string }) => agents
        ? `[vitehub] More than one Agent uses the gmail({ connection: ${JSON.stringify(connection)} }) Channel: ${agents}. A Gmail call outside a push, a poll, or an Invocation needs one Agent to act as.`
        : `[vitehub] No Agent of the app uses the gmail({ connection: ${JSON.stringify(connection)} }) Channel, so no Agent can call the Connection.`,
      fix: "Add the Channel to the `channels` of exactly one Agent. Give each other Agent its own `gmail()` Channel.",
    },
    AGENT_GMAIL_CONNECTION_HOST_MISSING: {
      why: ({ connection }: { connection: string }) => `[vitehub] gmail({ connection: ${JSON.stringify(connection)} }) needs the Agent routes of the app in the same process, because the app's Connections runtime holds the Google grant in its Database. \`vitehub channels sync\` and other code outside the app has none.`,
      fix: "Run the call in the app, such as `syncGmailChannel(channel, { apply: true })` from a server route, an Operation, or a Schedule.",
    },
    AGENT_GMAIL_DISPATCH_FAILED: {
      why: ({ count }: { count: number }) => `Gmail message dispatch failed for ${count} message(s); saved for retry.`,
      fix: "Read the failed Invocations of the Gmail Channel for the cause. The messages are saved, and the next poll retries them.",
    },
    AGENT_GMAIL_LOCK_LOST: {
      why: ({ lock }: { lock: "mailbox" | "skipped messages" }) => lock === "mailbox" ? "Lost ownership of the Gmail mailbox lease." : "Lost the lock of the Gmail skipped messages.",
      fix: "Poll the Gmail Channel again. Another process took the lock after it expired, which a slow Agent State can cause.",
    },
    AGENT_GMAIL_POLL_HOST_MISSING: {
      why: "[vitehub] pollGmailChannel() needs the Agent webhook routes of this app in the same process, with durable Agent State: libSQL with VITEHUB_AGENT_STATE_URL or Cloudflare Durable Objects.",
      fix: "Call `pollGmailChannel()` in the app that serves the Agent webhook routes, and set VITEHUB_AGENT_STATE_URL to a libSQL database or use Cloudflare Durable Objects.",
    },
    AGENT_GMAIL_SYNC_BUSY: {
      why: "Gmail mailbox synchronization is already running; retry polling after it completes.",
      fix: "Poll the Gmail Channel again after the running synchronization completes.",
    },
    AGENT_INLINE_INVOCATION_WORKFLOW: {
      why: ({ capabilities }: { capabilities: boolean }) => capabilities
        ? "[vitehub] Invocation capabilities cannot be used with an explicit Agent Workflow. They require inline execution."
        : "[vitehub] Invocation tools cannot be used with an explicit Agent Workflow. Callable tools require inline execution.",
      fix: "Remove `tools` and `capabilities` from the `runAgent()` options, or run an Agent that has no explicit Workflow.",
    },
    AGENT_INSTRUCTIONS_EXTEND_INVALID: {
      why: "[vitehub] driver.instructions extend() must return a string.",
      fix: "Return the instructions text as a string from the `driver.instructions` `extend()` function.",
    },
    AGENT_INSTRUCTION_SLOT_INVALID: {
      why: "[vitehub] Instruction templates require exactly one {{{ instructions }}} slot outside code.",
      fix: "Write exactly one `{{{ instructions }}}` slot outside code blocks in the `driver.instructions.template` text.",
    },
    AGENT_INVOCATIONS_DATABASE_WITHOUT_STORE: {
      why: "[vitehub] Agent invocations accept `database` only with `store: \"database\"`.",
      fix: "Set `store: \"database\"` next to `database` in the Agent `invocations` option, or remove `database`.",
    },
    AGENT_INVOCATIONS_POSTGRES_DRIVER_UNSUPPORTED: {
      why: ({ database }: { database: string }) => `[vitehub] The Postgres Database "${database}" uses a client that the Agent Invocation journal cannot use. The journal runs on postgres.js, a node-postgres Pool, and PGlite.`,
      fix: "Run the Database on the default postgres.js driver, `driver: \"node-postgres\"`, or `driver: \"pglite\"`, or keep Agent Invocations in another Database.",
    },
    AGENT_INVOCATION_CLAIM_CONFLICT: {
      why: "Invocation already exists or is claimed.",
      fix: "Another run already holds this Invocation, so this duplicate does not run. Read it with `invocations.get(id)`, or pass `force` to Channel replay to start it again.",
    },
    AGENT_INVOCATION_CLAIM_UNAVAILABLE: {
      why: "Could not acquire the Invocation execution claim.",
      fix: "Check that the Invocations store of the Agent is reachable and can write, then retry the Invocation.",
    },
    AGENT_INVOCATION_DRIVER_INTERRUPTED: {
      why: ({ id }: { id: string }) => `[vitehub] Agent Invocation ${JSON.stringify(id)} was interrupted while its Driver ran, and ViteHub did not run the Driver again. A second run could repeat model calls and tool side effects.`,
      fix: "Start a new turn. Before you do, check the work that the interrupted Driver did, such as tool calls with side effects. The journal record and its observations show how far it got. For a model Driver, set `stepLog: true` in the Invocations journal, and a Workflow retry continues the turn from its last finished step.",
    },
    AGENT_INVOCATION_STORED_ROW_INVALID: {
      why: ({ store, field, problem }: { store: string, field: string, problem: string }) => `[vitehub] ${store} Agent Invocation ${field} ${problem}.`,
      fix: "Restore the affected Agent Invocation row from a valid backup or remove the invalid row if it is no longer needed.",
    },
    AGENT_INVOCATION_STORE_OPEN_FAILED: {
      why: "[vitehub] The Agent Invocation store could not open, so the Invocation did not start.",
      fix: "Read `error.cause` for the store error. Check that the Invocations store in `defineAgentInvocations({ store })` or the file of `agent.invocations.databaseUrl` can open, then retry the Invocation.",
    },
    AGENT_INVOCATION_STORE_TIMEOUT: {
      why: ({ step, ms }: { step: "store open" | "store operation" | "cancellation store operation", ms: number }) => `[vitehub] Agent Invocation ${step} timed out after ${ms} ms.`,
      fix: "Check that the Invocations store in `defineAgentInvocations({ store })` is reachable and answers in time. A retry helps when the store was only slow.",
    },
    AGENT_INVOCATION_STORE_UNCONFIRMED: {
      why: ({ step }: { step: "confirm the accepted Workflow Invocation" | "confirm the Workflow Invocation dispatch" | "confirm the Workflow Invocation handoff" | "persist the claimed Invocation run metadata" | "persist the Invocation running state" | "persist the Workflow dispatch intent" | "read the interrupted Workflow steps" | "record a step of the turn" | "record the end of the queued Workflow turn" | "transfer the Invocation execution claim" }) => `Could not ${step}.`,
      fix: "Check that the Invocations store of the Agent is reachable and can write, then retry the Invocation. Strict enforcement and Channel replay wait for the store to confirm each step.",
    },
    AGENT_INVOCATION_TOOL_NAME_TAKEN: {
      why: ({ names }: { names: string[] }) => `[vitehub] Invocation tool name already exists: ${names.join(", ")}.`,
      fix: "Rename the tools in `runAgent({ tools })` so that no name matches a tool of the Agent's Capabilities.",
    },
    AGENT_MAX_RETRIES_INVALID: {
      why: "maxRetries must be a non-negative integer",
      fix: "Set `maxRetries` of the model call settings to an integer of 0 or more.",
    },
    AGENT_MODELS_EMULATE_ASK_UNSUPPORTED: {
      why: "[vitehub] VITEHUB_MODELS=emulate is set, but this Agent asks Jev questions. The AI emulator does not answer Jev questions, and ViteHub does not send them to a real provider while the switch is on.",
      fix: "Unset `VITEHUB_MODELS` to ask Jev, or give the Agent a model Driver, such as `driver: { model: 'openai/gpt-5.1' }`, while you run it on the emulator.",
    },
    AGENT_MODELS_EMULATE_IN_PRODUCTION: {
      why: "[vitehub] VITEHUB_MODELS=emulate is set in a production build or while NODE_ENV is production. The AI emulator is for dev and tests, so ViteHub does not send model requests to it in production.",
      fix: "Remove `VITEHUB_MODELS` from the production environment. Set it only in dev and tests.",
    },
    AGENT_MODELS_EMULATE_MODEL_UNSUPPORTED: {
      why: ({ provider }: { provider: string }) => `[vitehub] VITEHUB_MODELS=emulate is set, but the Agent model of provider "${provider}" cannot be sent to the AI emulator. ViteHub does not call the real provider while the switch is on.`,
      fix: "Set the model as a model ID, such as `'openai/gpt-5.1'`, or build it with `languageModel(gateway, id)` from `vite-hub/gateways/ai-sdk`. ViteHub sends those to the emulator. A model from an AI SDK provider, such as `createOpenAI()`, always calls its provider.",
    },
    AGENT_MODELS_EMULATE_PROVIDER_TOOL_DROPPED: {
      why: ({ source, tool }: { source: "gateway" | "switch", tool: string }) => `[vitehub] ${source === "switch" ? "VITEHUB_MODELS=emulate is set" : "The Agent model uses the emulate() gateway"}, so the Agent ran without the hosted provider tool "${tool}". The AI emulator rejects hosted tools, such as the web search of webSearch({ mode: "model" }).`,
      fix: ({ source }: { source: "gateway" | "switch", tool: string }) => source === "switch"
        ? "Use `webSearch({ mode: 'tool', provider })` to search through a search provider on the emulator, or unset `VITEHUB_MODELS` to run with the hosted tool. The run continues without it."
        : "Use `webSearch({ mode: 'tool', provider })` to search through a search provider on the emulator, or set the Agent model to one that supports hosted tools, such as `'openai/gpt-5.1'`, instead of `languageModel(emulate(), id)`. The run continues without it.",
    },
    AGENT_MODELS_EMULATE_TOOL_CHOICE_RELAXED: {
      why: ({ choice, source }: { choice: string, source: "gateway" | "switch" }) => `[vitehub] The Agent tool choice is ${choice}, but ${source === "switch" ? "VITEHUB_MODELS=emulate is set" : "the Agent model uses the emulate() gateway"} and the AI emulator rejects the hosted tool that it needs. The run uses tool choice "auto".`,
      fix: "Use `webSearch({ mode: 'tool', provider })`, which gives the emulator a `web_search` tool that the tool choice can name. The run continues with tool choice \"auto\".",
    },
    AGENT_MODELS_INVALID: {
      why: ({ value }: { value: string }) => `[vitehub] VITEHUB_MODELS must be "emulate" or unset, not "${value}".`,
      fix: "Set `VITEHUB_MODELS=emulate` to send model requests to the AI emulator, or unset it to call the real providers.",
    },
    AGENT_OPENCODE_SERVER_GATEWAY_UNSUPPORTED: {
      why: "[vitehub] OpenCode cannot apply driver.gateway to an attached server, because the server already has its own providers.",
      fix: "Remove `providerSettings.serverUrl` so `opencodeDriver({ gateway, model })` starts its own server with the gateway, or remove `gateway` and configure the provider on the attached server.",
    },
    AGENT_PRESET_OPTIONS_CONFLICT: {
      why: "[vitehub] Select preset options with options or a named block/tuple, not both.",
      fix: "Pass the preset options once: in `options`, in the preset's named block, or in the `extends` tuple.",
    },
    AGENT_PRESET_OPTIONS_INVALID: {
      why: ({ name }: { name: string }) => `[vitehub] Agent ${name} options must be an object.`,
      fix: "Pass an object as the preset options in `defineAgent({ extends, options })` or in the preset's named block.",
    },
    AGENT_PRESET_OPTIONS_WITHOUT_CONFIGURE: {
      why: "[vitehub] Agent options require a preset with options and configure.",
      fix: "Remove `options` from `defineAgent()`, or extend a preset that `defineAgent({ options, configure })` creates.",
    },
    AGENT_PRESET_OPTION_UNSUPPORTED: {
      why: "[vitehub] defineAgent() has no preset or presets option. Pass the parent Agent Definition as extends, such as defineAgent({ extends: babysitter }).",
      fix: "Replace `preset` or `presets` with `extends` and pass the imported Agent Definition, such as `defineAgent({ extends: babysitter })`.",
    },
    AGENT_PRESET_UNKNOWN: {
      why: ({ name }: { name: string }) => `[vitehub] Unknown Agent preset "${name}". Import the preset definition and pass it to extends.`,
      fix: "Import the preset Agent Definition and pass it to `defineAgent({ extends })` instead of its name.",
    },
    AGENT_QUOTAS_METERS_INVALID: {
      why: "Agent quotas need a runs meter or a tokens meter.",
      fix: "Use distinct meter names and reserve a positive whole number of tokens.",
    },
    AGENT_QUOTAS_SUBJECT_REQUIRED: {
      why: "Agent quotas need a stable user ID.",
      fix: "Link the Invoker to an Auth user or pass subject(context) to quotas().",
    },
    AGENT_QUOTAS_UNAVAILABLE: {
      why: "The quotas() Capability could not load @vite-hub/quotas.",
      fix: "Install @vite-hub/quotas in the app. Read error.cause for the import error.",
    },
    AGENT_REPLAY_TASK_OTHER_AGENT: {
      why: ({ task }: { task: string | undefined }) => `Task "${task}" runs another Agent. Replay and dispatch() run tasks with run, or tasks of the replaying Agent; send this item through the Channel's webhook queue.`,
      fix: "Send the item through the Channel webhook queue, or make the Channel trigger select a task of the replaying Agent.",
    },
    AGENT_RESUMABLE_CHAT_JOURNAL_UNSUPPORTED: {
      why: "[vitehub] A web chat route with `resumable.scope: \"shared\"` keeps its streams in the database of the Agent journal. This Agent has no journal, or keeps it in memory or a custom store.",
      fix: "Keep the Agent on the default journal with D1 or a shared `VITEHUB_AGENT_INVOCATIONS_DATABASE_URL`, or set `invocations: \"database\"`. Use `scope: \"process\"` when the chat runs in one process.",
    },
    AGENT_RUNNER_RUN: {
      why: ({ agent, runner }: { agent: string, runner: string }) => `[vitehub] The Agent ${JSON.stringify(agent)} runs on the runner ${JSON.stringify(runner)}, so this app cannot run it.`,
      fix: ({ runner }: { runner: string }) => `Call the Agent from a Schedule with \`runner: ${JSON.stringify(runner)}\`, and build the server of that machine with \`VITEHUB_RUNNER=${runner} vite build\`. To run the Agent in this app, remove \`runner\` from its Agent Definition.`,
    },
    AGENT_SKILL_FILE_PATH_INVALID: {
      why: ({ name, path }: { name: string, path?: string }) => path === undefined
        ? `[vitehub] Skill "${name}" has no SKILL.md.`
        : `[vitehub] Skill "${name}" has an invalid file path "${path}".`,
      fix: "Pass each Skill folder to `agentWithSkills(agent, skills)` as files by relative path, such as `{ 'SKILL.md': content, 'references/checklist.md': checklist }`, with forward slashes and no `.` or `..` segments.",
    },
    AGENT_SKILL_NAME_INVALID: {
      why: ({ name }: { name: string }) => `[vitehub] Invalid Skill name "${name}". Use letters, digits, ".", "_", or "-".`,
      fix: "Name each Skill in `agentWithSkills(agent, skills)` with letters, digits, `.`, `_`, or `-`.",
    },
    AGENT_STATE_FILE_URL_UNSUPPORTED: {
      why: ({ url }: { url: string }) => `[vitehub] Agent State cannot open the file: URL ${url} in workerd, which has no file system. Nitro's \`miniflare\` dev runner and Cloudflare Workers run in workerd.`,
      fix: "Set agent.providers.state.url to a libSQL server URL, such as a Turso URL. If VITEHUB_AGENT_STATE_URL is supplied to the Worker, change or remove that override. To keep using the local file, run `vite dev` on a Node dev runner.",
    },
    AGENT_TASK_AGENT_NAME_MISSING: {
      why: ({ task, triggerId }: { task?: string, triggerId?: string }) => task
        ? `[vitehub] Task "${task}" of trigger "${triggerId}" needs an Agent with a stable non-empty name. The webhook queue stores the name with the delivery.`
        : "[vitehub] A task Agent needs a stable non-empty name.",
      fix: "Point the task `agent` at an Agent Definition with a non-empty `name`, such as `defineAgent({ name: \"reviewer\" })`, or at an Agent file in `server/agents/`, which takes its file name.",
    },
    AGENT_TOOL_SCHEMA_ASYNC_VALIBOT: {
      why: "[vitehub] Async Valibot Agent tool schemas cannot be converted to JSON Schema.",
      fix: "Use a synchronous Valibot schema or a JSON Schema as the tool `inputSchema`.",
    },
    AGENT_TRIGGER_PREPARE_INVALID: {
      why: ({ triggerId }: { triggerId: string }) => `[vitehub] Trigger "${triggerId}" prepare must be a function.`,
      fix: "Set `prepare` of the trigger to a function, or remove it.",
    },
    AGENT_TRIGGER_SERIALIZE_CONFLICT: {
      why: ({ triggerId }: { triggerId: string }) => `[vitehub] Trigger "${triggerId}" webhook.serialize replaces concurrencyKey and concurrencyLimit. Set only one of them.`,
      fix: "Return either `webhook.serialize` or `webhook.concurrencyKey` with `webhook.concurrencyLimit` from the trigger, not both.",
    },
    AGENT_TRIGGER_SERIALIZE_INVALID: {
      why: ({ triggerId }: { triggerId: string }) => `[vitehub] Trigger "${triggerId}" webhook.serialize must be a non-empty string.`,
      fix: "Set `webhook.serialize` in the trigger result to a non-empty key, such as the conversation ID, or omit it.",
    },
    AGENT_TRIGGER_TASKS_INVALID: {
      why: ({ triggerId }: { triggerId: string }) => `[vitehub] Trigger "${triggerId}" tasks must be an object of named tasks.`,
      fix: "Set `tasks` of the trigger to an object whose keys are task names, such as `{ review: { agent } }`.",
    },
    AGENT_TRIGGER_TASK_INVALID: {
      why: ({ task, triggerId, problem }: { task: string, triggerId: string, problem: "failed must be a function." | "must be an object." | "must declare exactly one of agent or run." | "prepare must be a function." | "run must be a function." }) => `[vitehub] Task "${task}" of trigger "${triggerId}" ${problem}`,
      fix: "Declare each task in the trigger `tasks` as an object with exactly one of `agent` or `run`, and give `run`, `prepare`, and `failed` function values.",
    },
    AGENT_TRIGGER_TASK_UNKNOWN: {
      why: ({ task, triggerId }: { task: string, triggerId: string }) => `[vitehub] Task "${task}" is not declared by trigger "${triggerId}".`,
      fix: "Select a task that the trigger declares in `tasks`, or add the task to `tasks`. Keep a removed task while queued deliveries still name it.",
    },
    AGENT_UI_STREAM_MISSING: {
      why: "[vitehub] The Agent did not return a UI message stream.",
      fix: "Return a `ReadableStream`, an async iterable, or a `Response` from the Driver `run()` when you request the `ui-message-stream` output.",
    },
    AGENT_WEBHOOK_SECRET_NAME_INVALID: {
      why: ({ registration }: { registration: string }) => `[vitehub] Webhook registration "${registration}" sets a \`secret\` string that is not a server variable name.`,
      fix: "Set `secret` to the name of the server variable that holds the secret, such as `secret: \"GITHUB_WEBHOOK_SECRET\"`, or to a function that returns the secret, such as `secret: () => useServerEnv().github.webhookSecret`.",
    },
    AGENT_WEBHOOK_UNVERIFIED: {
      why: ({ message }: { message?: string }) => message ?? "The shared webhook check could not verify the request's secret or signature.",
      fix: "For `signature: 'bearer'`, send `Authorization: Bearer <secret>` by default. If `secretHeader` changes the header name, keep the `Bearer` prefix. For other checks, send the raw secret in the configured header or sign the body as `signature` requires. Use the value of the server variable named by `secret`. Set `secret: false` only for a webhook that needs no verification.",
    },
    AGENT_WORKFLOW_REPLAY_UNSAFE: {
      why: ({ reason }: { reason: "The acknowledged Workflow run is unavailable" | "Workflow dispatch acknowledgement is unknown" | "Workflow dispatch identity changed" }) => `${reason}; replay cannot safely submit this Invocation again.`,
      fix: "Find the Workflow run of this Invocation in the Workflow provider and finish or cancel it there. A replay does not help; keep the Workflow provider and Agent name unchanged while runs are pending.",
    },
  },
})
