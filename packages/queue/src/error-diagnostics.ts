import { defineErrors } from "@vite-hub/runtime"

import type { QueueDriver } from "./types.ts"

export type QueueProviderOperation = "create-client" | "jobs" | "send" | "send-batch" | "stats"

export const queueErrorDiagnostics = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/queue/diagnostics",
  codes: {
    // Runtime errors.
    QUEUE_CLAIM_LOST: {
      why: ({ queue }: { queue: string }) => `This worker lost the claim of a running "${queue}" job, so another worker can run it. ViteHub aborted the job's signal and failed this attempt, and the attempt's staged writes are dropped.`,
      fix: "Keep the event loop free and the jobs database reachable, so the worker renews the claim in time. Pass `job.signal` to `fetch()` and other calls, so they stop when the claim is lost. Delivery is at least once, so make side effects safe to repeat.",
    },
    QUEUE_DEDUPE_NEEDS_KEY: {
      why: "A send has `dedupeFor` but its `idempotencyKey` is missing or empty. The window belongs to a key, so there is nothing to hold. ViteHub sent nothing.",
      fix: "Add an `idempotencyKey` to the send, such as `capture:example.com`, or remove `dedupeFor`.",
    },
    QUEUE_DEDUPE_WINDOW_TOO_LONG: {
      why: ({ driver, max }: { driver: string, max: string }) => `The ${driver} driver holds an \`idempotencyKey\` for at most ${max}, and the send asks for a longer \`dedupeFor\`. ViteHub sent nothing.`,
      fix: "Send with a shorter `dedupeFor`, and a `retention` that is at least as long as it. For a longer window, use a driver that keeps keys in your database: `postgres` or Cloudflare with a Default Database.",
    },
    QUEUE_DELAY_TOO_LONG: {
      why: ({ driver, max, queue }: { driver: string, max: string, queue: string }) => `A "${queue}" job asked for a \`delay\` longer than the ${max} that the ${driver} driver keeps. ViteHub sent nothing.`,
      fix: "Send with a shorter `delay`, or start a Workflow and call `step.sleep()` for a longer wait. `useQueue(name).capabilities.delay.max` is the longest delay of the driver.",
    },
    QUEUE_IDEMPOTENCY_NEEDS_DATABASE: {
      why: "The Cloudflare queue provider keeps `idempotencyKey` values in the Default Database, and this app has none. ViteHub sent nothing.",
      fix: "Add a Default Database, for example a D1 binding in `server/databases/default.ts`, or remove `idempotencyKey` from the send.",
    },
    QUEUE_JOB_TIMEOUT: {
      why: ({ queue, timeout }: { queue: string, timeout: string }) => `A "${queue}" job ran longer than its timeout of ${timeout}. ViteHub aborted the job's signal and failed this attempt.`,
      fix: "Make `run` finish sooner, or set a longer `timeout` in `defineQueue()`. Pass `job.signal` to `fetch()` and other calls, so they stop when the attempt times out. A `run` that ignores the signal keeps running and can overlap the retry.",
    },
    QUEUE_NETLIFY_SEND_REFUSED: {
      why: ({ event }: { event: string }) => `Netlify did not accept the Async Workloads event "${event}". ViteHub sent nothing.`,
      fix: "Turn on the Async Workloads extension for the team and the site in the Netlify UI, then deploy again, so the build adds the event router and the `AWL_API_KEY` variable. The function log shows the response of the router.",
    },
    QUEUE_PAYLOAD_INVALID: {
      why: ({ issues, queue }: { issues: string, queue: string }) => `The payload of a "${queue}" job does not match the \`schema\` of its Queue Definition: ${issues}. ViteHub sent nothing.`,
      fix: "Send a payload that the `schema` of `defineQueue()` accepts. `error.data.issues` lists each problem with its path.",
      data: ({ paths, queue }: { issues: string, paths: Array<{ message: string, path: string }>, queue: string }) => ({ issues: paths, queue }),
    },
    QUEUE_PROVIDER_FAILED: {
      why: ({ operation, provider }: { operation: QueueProviderOperation, provider: QueueDriver }) => `The ${provider} queue provider failed during ${operation}.`,
      fix: "Read `error.cause` for the provider error. Retry when the provider is available again. Pass `idempotencyKey` on Vercel so that a retry does not enqueue the job two times.",
    },
    QUEUE_PROVIDER_INVALID_RESPONSE: {
      why: "The Vercel queue provider accepted the job, but returned an invalid `messageId`.",
      fix: "Do not send the job again without an `idempotencyKey`, because the provider can have it. Check the installed `@vercel/queue` version.",
    },
    QUEUE_RETRY_DELAY_TOO_LONG: {
      why: ({ delay, queue }: { delay: string, queue: string }) => `A "${queue}" job called \`job.retry()\` with a delay of ${delay}. The longest delay is 1 hour, the Vercel limit, so a job waits the same time on every host.`,
      fix: "Pass a delay of 1 hour (`\"1h\"`) or less. To wait longer, call `job.retry()` again in the next attempt.",
    },
    QUEUE_RETRY_EXHAUSTED: {
      why: ({ attempts, queue }: { attempts: number, queue: string }) => `A "${queue}" job called \`job.retry()\` in attempt ${attempts}, its last attempt. ViteHub failed the job.`,
      fix: "Set a higher `retries.limit` in `defineQueue()`, or read `job.attempts` and handle the last attempt before you call `job.retry()`.",
    },
    QUEUE_TRANSACTION_DATABASE_MISMATCH: {
      why: ({ reason }: { reason: "database" | "driver" | "scope" }) => ({
        database: "The transaction runs on another database than the Queue jobs table or the outbox of the Default Database. ViteHub sent nothing.",
        driver: "`transaction` is not the `tx` of `db.transaction()` on a ViteHub Database. ViteHub sent nothing.",
        scope: "The transaction callback has already ended. ViteHub sent nothing.",
      }[reason]),
      fix: "Await the send inside `db.transaction()` on the Default Database and pass the callback's `tx` to the send. With the postgres driver, the transaction can also run on the database of `QUEUE_POSTGRES_URL`.",
    },

    // Provider cause errors.
    QUEUE_LOCAL_LIMIT_EXCEEDED: {
      why: ({ limit, max, min, provider, value }: { limit: "batch-bytes" | "batch-empty" | "batch-jobs" | "delay" | "delay-max" | "payload" | "retention", max?: number, min?: number, provider: string, value: number | string }) => ({
        "batch-bytes": `${provider} accepts up to ${max} bytes in one \`sendBatch()\`, got ${value} bytes of JSON.`,
        "batch-empty": "Vercel requires at least one job in a `sendBatch()`.",
        "batch-jobs": `${provider} accepts up to ${max} jobs in one \`sendBatch()\`, got ${value}.`,
        "delay": `\`delay\` must be a time from 0, got ${value} seconds.`,
        "delay-max": `${provider} accepts a \`delay\` of up to ${max} seconds, got ${value} seconds.`,
        "payload": `${provider} accepts a payload of up to ${max} bytes, got ${value} bytes of JSON.`,
        "retention": `${provider} accepts a \`retention\` from ${min} to ${max} seconds, got ${value} seconds.`,
      })[limit],
      fix: "Change the job as the message says: `delay`, `retention`, the payload size, or the number or size of the jobs in one `sendBatch()`. The local provider applies the limits of the production provider, so the same job fails there too.",
    },
    QUEUE_VERCEL_BATCH_REJECTED: {
      why: ({ failed, total }: { failed: number, total: number }) => `@vercel/queue did not accept ${failed} of ${total} batch messages.`,
      fix: "Read `results` on this error for the result of each job. Send the failed jobs again with the same `idempotencyKey`, so that Vercel does not enqueue an accepted job two times.",
    },
    QUEUE_VERCEL_SEND_BATCH_UNAVAILABLE: {
      why: "The Vercel queue client has no `sendBatch()`. Install `@vercel/queue` 0.10 or later.",
      fix: "Install `@vercel/queue` 0.10 or later, for example with `pnpm add @vercel/queue@latest`. Or pass a `client` that has `sendBatch()`.",
    },

    // Operation errors.
    QUEUE_DEFINITION_NAME_INVALID: {
      why: "The queue name is not a valid Queue Definition name.",
      fix: "Pass the name of a Queue Definition. `vitehub queue list` shows them.",
    },
    QUEUE_JOBS_CURSOR_INVALID: {
      why: "The cursor is not one that `vitehub queue jobs list` returned.",
      fix: "Pass the `cursor` of the previous page, unchanged, or leave it out to read the newest jobs.",
    },
    QUEUE_JOBS_UNAVAILABLE: {
      why: ({ driver }: { driver: string }) => `The ${driver} queue driver does not let the app read its jobs. Only the local and postgres drivers store jobs that ViteHub can list.`,
      fix: "Run the app with its dev server (`nuxt dev` or `vite dev`), which runs every job in the dev server, or on a Node server with the local or postgres driver. Read hosted jobs in the Cloudflare, Netlify, or Vercel dashboard.",
    },
    QUEUE_JOB_DUPLICATE: {
      why: "A newer pending or running job has the idempotency key of this dead job, so the dead job cannot run again.",
      fix: "Wait for the newer job to end, or remove the dead job with `vitehub queue jobs clear --state dead`.",
    },
    QUEUE_JOB_NOT_FOUND: {
      why: "No stored job has this message ID. The local and postgres drivers delete a job when its handler succeeds.",
      fix: "Run `vitehub queue jobs list` for the IDs of the pending, running, and dead jobs.",
    },
    QUEUE_JOB_RUNNING: {
      why: "The job is running now.",
      fix: "Wait for the attempt to end, then run `vitehub queue jobs get` for its state.",
    },
    QUEUE_OUTBOX_PAYLOAD_UNSUPPORTED: {
      why: "The Queue outbox stores only JSON payloads and does not support `bytes` or `v8` content types. ViteHub saved nothing.",
      fix: "Pass a JSON value to `stage()` or transactional `send()`. To send bytes or a v8 payload, use `send()` outside a transaction.",
    },
    QUEUE_OUTBOX_UNAVAILABLE: {
      why: "The app has no Default Database, so it has no Queue outbox.",
      fix: "Add a Default Database to the app. Sends with `transaction` on a driver other than postgres keep their jobs in its outbox.",
    },

    // Config errors.
    QUEUE_BINDING_NOT_FOUND: {
      why: ({ binding }: { binding?: string }) => binding
        ? `The Cloudflare queue binding "${binding}" is not in the Worker env.`
        : "The Cloudflare queue client has no binding.",
      fix: "Run the Worker that `vite build` writes, with `wrangler dev` or a deployment, so its configuration has the generated binding. A custom Worker configuration must keep that binding. `vite dev` runs Queue jobs in the dev server and needs no binding.",
    },
    QUEUE_DEFINITION_LOAD_FAILED: {
      why: ({ queue }: { queue?: string }) => queue ? `The Queue Definition "${queue}" failed to load.` : "A Queue Definition failed to load.",
      fix: "Read `error.cause` for the import error, and fix the Queue Definition module.",
    },
    QUEUE_DEFINITION_NOT_FOUND: {
      why: ({ queue }: { queue?: string }) => queue ? `No Queue Definition has the name "${queue}".` : "No Queue Definition has the requested name.",
      fix: "Add `server/queues/<name>.ts` with a default `defineQueue()` export, and build again with Queue enabled. The generated server output loads the Queue Definitions, so a script that runs outside of it, or an app built without Queue, finds none.",
    },
    QUEUE_DISABLED: {
      why: "Queue is disabled in this runtime.",
      fix: "In `vitehub()`, set `queue.driver` to the driver of the host, or remove `driver`. With `@vite-hub/queue` alone, do not pass `false` to `hubQueue()`, and set a `driver` that matches the host.",
    },
    QUEUE_DRIVER_MISMATCH: {
      why: ({ driver, expected }: { driver: QueueDriver, expected: QueueDriver }) => `The ${expected} Queue runtime received the ${driver} driver.`,
      fix: "Set `queue.driver` to the driver of the deployment preset, and build again.",
    },
    QUEUE_INVALID_BINDING: {
      why: "The Cloudflare queue binding does not have `send()` and `sendBatch()`.",
      fix: "Pass a Cloudflare Queue producer binding, for example `env.WELCOME_QUEUE`.",
    },
    QUEUE_MISSING_EVENT: {
      why: "A direct Netlify queue client needs an `event` name.",
      fix: "Pass the Async Workloads event name as `event`, or use `useQueue()` for a discovered Queue Definition.",
    },
    QUEUE_MISSING_REGION: {
      why: "The installed `@vercel/queue` needs a region, and ViteHub cannot find one.",
      fix: "Set `queue.region` in the Vite config, or set the `QUEUE_REGION` environment variable.",
    },
    QUEUE_MISSING_QUEUE: {
      why: "A direct local queue client needs a `queue` name.",
      fix: "Send through `useQueue(name)` with the name of a Queue Definition.",
    },
    QUEUE_LOCAL_MODE_MISMATCH: {
      why: "The local Queue directory already has an engine with a different development error disclosure mode.",
      fix: "Use `useQueue()` in the generated server runtime, or give the direct client a separate directory.",
    },
    QUEUE_MISSING_TOPIC: {
      why: "A direct Vercel queue client needs a `topic`.",
      fix: "Send through `useQueue(name)` with the name of a discovered Queue Definition.",
    },
    QUEUE_NETLIFY_SDK_UNAVAILABLE: {
      why: "`@netlify/async-workloads` cannot be loaded, or it has no `AsyncWorkloadsClient`.",
      fix: "Add `@netlify/async-workloads` to the app dependencies. Read `error.cause` for the import error.",
    },
    QUEUE_POSTGRES_CLOSING: {
      why: "The Postgres Queue runtime is shutting down and cannot accept more jobs or connections.",
      fix: "Send jobs before server shutdown starts, or send them from another running instance.",
    },
    QUEUE_POSTGRES_INVALID_URL: {
      why: ({ variable }: { variable: string }) => `${variable} is set, and its value is not a \`postgres://\` or \`postgresql://\` URL.`,
      fix: "Set `QUEUE_POSTGRES_URL` to the Postgres URL of the jobs, or remove it to use the connection of the Default Database.",
    },
    QUEUE_POSTGRES_MISSING_CONNECTION: {
      why: ({ database }: { database?: string }) => database
        ? `The postgres queue provider uses the connection of the Database "${database}", and that Database has no postgres.js or node-postgres client and no connection URL in this runtime.`
        : "The postgres queue provider has no connection: the build found no Postgres Default Database, and `QUEUE_POSTGRES_URL` is not set.",
      fix: ({ database }: { database?: string }) => database
        ? `Set \`connection.url\` on the Database "${database}", or set \`QUEUE_POSTGRES_URL\` on the server to the Postgres URL of the jobs.`
        : "Add a Default Database with `dialect: 'postgresql'` and build again, or set `QUEUE_POSTGRES_URL` on the server to the Postgres URL of the jobs.",
    },
    QUEUE_RUNTIME_NOT_INSTALLED: {
      why: "The Queue runtime is not installed yet. The generated server plugin installs it when the server starts, so code that runs before that plugin cannot send or read `provider`.",
      fix: "Read `provider` and send inside a request handler or a hook, not at the top level of a module or a Nitro plugin. If the error stays, set `queue` in `vitehub()`, or add `hubQueue()` to the Vite plugins when you use `@vite-hub/queue` alone. Then build the app and run the built server.",
    },
    QUEUE_VERCEL_LOCAL_BROKER_INVALID: {
      why: "`VERCEL_QUEUE_BASE_URL` selects a local Vercel Queue broker, but the value is not an absolute HTTP or HTTPS URL, or `VERCEL_QUEUE_TOKEN` is not set.",
      fix: "Set both variables to the values of the local broker, as the Vercel CLI does. To send to Vercel Queues, remove `VERCEL_QUEUE_BASE_URL`.",
    },
    QUEUE_VERCEL_SDK_INVALID: {
      why: "`@vercel/queue` does not have the client API that ViteHub uses.",
      fix: "Install a supported `@vercel/queue` version, or pass a `client` that has `send()` and `handleCallback()`.",
    },
    QUEUE_VERCEL_SDK_UNAVAILABLE: {
      why: "`@vercel/queue` or `@vercel/functions` cannot be loaded.",
      fix: "Add `@vercel/queue` and `@vercel/functions` to the app dependencies. Read `error.cause` for the import error.",
    },
    QUEUE_WORKERS_INVALID: {
      why: "`QUEUE_WORKERS` is set, and its value is not `true` or `false`.",
      fix: "Set `QUEUE_WORKERS=false` on a server process that sends jobs but must not run them, or remove the variable. Workers run by default.",
    },

    // Definition and build errors.
    QUEUE_BATCH_TIMEOUT_INVALID: {
      why: ({ where }: { where: string }) => `${where}: \`maxBatchTimeout\` must be a duration from 0 to 60 seconds, such as \`"5s"\`, written as a string in \`export default defineQueue({ ... })\`. The build reads it from the file to configure the Cloudflare consumer.`,
      fix: "Write `maxBatchTimeout` as a string such as `\"5s\"`, from `\"0s\"` to `\"60s\"`, in `export default defineQueue({ ... })`, as a literal or a `const` that holds one.",
    },
    QUEUE_BINDING_CONFLICT: {
      why: "A custom `queue.binding` works with one Queue Definition only, and this app has more.",
      fix: "Remove `queue.binding`, so that each Queue Definition gets its own generated binding.",
    },
    QUEUE_BUILD_OPTIONS_UNREADABLE: {
      why: ({ where }: { where: string }) => `${where}: The build cannot read the Queue options. It reads \`concurrency\`, \`maxBatchSize\`, and \`retries.limit\` from the object of \`export default defineQueue({ ... })\` to configure the Cloudflare consumer, the Netlify workload, and the Vercel trigger, so that object must be a literal, or a top-level \`const\` of the file or of a relatively imported file, and it cannot use a computed key or a spread of a value that is not such a constant.`,
      fix: "Write the options as an object literal in `export default defineQueue({ ... })`, such as `export default defineQueue({ concurrency: 2, retries: { limit: 5 }, run })`, or keep shared values in a `const` that the file declares or imports with a relative path. Do not use a computed key, a value from a call, or a `let`.",
    },
    QUEUE_CONCURRENCY_INVALID: {
      why: ({ where }: { where: string }) => `${where}: \`concurrency\` must be a whole number of 1 or more, written as a number in \`export default defineQueue({ ... })\`. The build reads it from the file to limit the queue on Cloudflare and Vercel.`,
      fix: "Write `concurrency` as a whole number of 1 or more, such as `concurrency: 2`, in `export default defineQueue({ ... })`, as a literal or a `const` that holds one.",
    },
    QUEUE_CONTRIBUTION_INVALID: {
      why: ({ message }: { message: string }) => message,
      fix: "Correct the `vitehub.queues` entry of the plugin that the message names. Give it a `name` and `definition: { module }`, where `module` is the absolute path or `file:` URL of a file with `export default defineQueue(...)`.",
    },
    QUEUE_CRYPTO_UNAVAILABLE: {
      why: "Cloudflare queue names for long Queue Definition names need the `node:crypto` module, and this runtime does not have it.",
      fix: "Enable the `nodejs_compat` compatibility flag, or use a shorter Queue Definition name.",
    },
    QUEUE_DEAD_LETTER_INVALID: {
      why: ({ where }: { where: string }) => `${where}: \`deadLetter\` must be the name of a Queue Definition, written as a string in \`export default defineQueue({ ... })\`. The build reads it from the file to configure the Cloudflare consumer.`,
      fix: "Write `deadLetter` as the name of another Queue Definition, such as `deadLetter: \"emails-failed\"`, in `export default defineQueue({ ... })`, as a literal or a `const` that holds one.",
    },
    QUEUE_DEFINITIONS_CHANGED: {
      why: ({ context }: { context: string }) => `The ${context} Queue Definitions changed after Vite resolved the config.`,
      fix: "Generate Queue Definition files before the Vite config resolves, then build again.",
    },
    QUEUE_DEFINITION_DUPLICATE: {
      why: ({ message }: { message: string }) => message,
      fix: "Rename or remove one of the two Queue Definitions that the message lists. Each Queue name must have one file or one plugin contribution.",
    },
    QUEUE_INVALID_CONFIG: {
      why: "Queue options must be a plain object or `false`. Only `vitehub()` accepts `queue: true`.",
      fix: "In `vitehub()`, set `queue: true` for the default driver, `queue: { driver: 'cloudflare' }` to choose a driver, or `queue: false` to turn Queue off. Call `hubQueue()` for the default driver in a standalone app, pass a plain object to choose a driver, or pass `false` to turn Queue off.",
    },
    QUEUE_INVALID_DEFINITION: {
      why: ({ reason }: { reason: string }) => reason,
      fix: "Pass one object with a `run` function and the options next to it, for example `defineQueue({ run: async ({ payload }) => { ... }, concurrency: 2 })`.",
    },
    QUEUE_INVALID_DRIVER: {
      why: ({ driver }: { driver: string }) => `\`queue.driver\` "${driver}" is not a Queue driver.`,
      fix: "Set `queue.driver` to \"cloudflare\", \"netlify\", \"vercel\", \"local\", or \"postgres\".",
    },
    QUEUE_INVALID_NAME: {
      why: ({ name }: { name: string }) => `The Cloudflare queue name "${name}" can contain only letters, numbers, and dashes, and must start and end with a letter or number.`,
      fix: "Change `queue.namePrefix` so that it contains only letters, numbers, and dashes.",
    },
    QUEUE_MAX_BATCH_SIZE_INVALID: {
      why: ({ where }: { where: string }) => `${where}: \`maxBatchSize\` must be a whole number from 1 to 100, written as a number in \`export default defineQueue({ ... })\`. The build reads it from the file to configure the Cloudflare consumer.`,
      fix: "Write `maxBatchSize` as a whole number from 1 to 100, such as `maxBatchSize: 5`, in `export default defineQueue({ ... })`, as a literal or a `const` that holds one.",
    },
    QUEUE_MISSING_DRIVER: {
      why: ({ hosting }: { hosting: string }) => `ViteHub cannot select a Queue driver for ${hosting} hosting.`,
      fix: "Set `queue.driver`, select the Cloudflare, Netlify, Vercel, or Node deployment preset, or set `queue: false`.",
    },
    QUEUE_NAME_COLLISION: {
      why: ({ first, resolved, second }: { first: string, resolved: string, second: string }) => `The Queue Definitions "${first}" and "${second}" have the same provider name "${resolved}".`,
      fix: "Rename one of the two Queue Definition files.",
    },
    QUEUE_NETLIFY_FUNCTIONS_DIRECTORY_TAKEN: {
      why: ({ directory }: { directory: string, functions: string }) => `The Netlify functions configuration (${directory}) does not guarantee discovery of the generated Queue workloads.`,
      fix: ({ functions }: { directory: string, functions: string }) => `Set \`[build].base\` in the repository netlify.toml (use "." for the repository root) and set \`[functions].directory\` to the generated workload directory relative to that base (currently ${JSON.stringify(functions)}). Remove incompatible overrides and move any existing functions to app server routes, or set \`queue: false\`.`,
    },
    QUEUE_PLUGIN_INCOMPATIBLE: {
      why: "The `hubQueue()` plugin in the Vite config does not expose the Queue Nitro config.",
      fix: "Install one version of `@vite-hub/queue`, and use `hubQueue()` from it.",
    },
    QUEUE_PROVISION_FAILED: {
      why: "Cloudflare returned an invalid queue list during provisioning.",
      fix: "Run `vitehub provision run --host cloudflare --dry-run` again, and check the Cloudflare token permissions.",
    },
    QUEUE_RENAMED_PROVIDER_KEY: {
      why: ({ value }: { value: string }) => `\`queue.provider\` is ${value}. ViteHub renamed this key to \`driver\`, and it does not read \`provider\`, so Queue would not use the driver you chose.`,
      fix: ({ value }: { value: string }) => `Set \`queue: { driver: ${value} }\`.`,
    },
    QUEUE_RETRIES_DELAY_INVALID: {
      why: ({ where }: { where: string }) => `${where}: \`retries.delay\` must be a duration from 0 to 12 hours, such as \`"30s"\`, written as a string in \`export default defineQueue({ ... })\`. The build reads it from the file to configure the Cloudflare consumer.`,
      fix: "Write `retries.delay` as a string such as `\"30s\"`, in `export default defineQueue({ ... })`, as a literal or a `const` that holds one.",
    },
    QUEUE_RETRIES_LIMIT_INVALID: {
      why: ({ where }: { where: string }) => `${where}: \`retries.limit\` must be a whole number from 0 to 100, written as a number in \`export default defineQueue({ retries: { ... } })\`. The build reads it from the file to set the attempt limit of the Cloudflare consumer, the Netlify workload, and the Vercel trigger. It cannot read a computed key, or a value from a call, a package import, or a \`let\`, in \`retries\`.`,
      fix: "Write `retries` as an object, or a `const` that holds one, with `limit` as a whole number from 0 to 100, such as `retries: { limit: 5 }`.",
    },
  },
})
