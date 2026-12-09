import { defineErrors } from "@vite-hub/runtime"
import { defineDiagnostics } from "nostics"

export const agentHostOptions = ["ackTimeout", "durableState", "stateScope"] as const

export const channelErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/channels/diagnostics",
  codes: {
    CHANNEL_CHAT_ADAPTER_UNSUPPORTED: {
      why: ({ label, action }: { label: string, action: "open direct messages" | "post channel messages" }) => `The ${label} adapter cannot ${action}.`,
      fix: "Pass a Chat adapter that has the method that the message names, or send without a `user:` recipient or `thread`.",
    },
    CHANNEL_CHAT_PACKAGE_MISSING: {
      why: ({ call, name }: { call: string, name: string }) => `${call} requires ${name} to be installed.`,
      fix: "Run pnpm add with the package that the message names. For @vite-hub/kv, also set kv in vitehub().",
    },
    CHANNEL_CHAT_RECIPIENT_INVALID: {
      why: ({ label }: { label: "Slack" | "Teams" }) => `The ${label} recipient is not a ${label} thread ID.`,
      fix: "Pass a thread ID that the Chat adapter encodes as `recipient`, such as the `threadId` of a message that the Channel received.",
    },
    CHANNEL_CHAT_RECIPIENT_MISSING: {
      why: ({ label }: { label: string }) => `${label} send requires a recipient.`,
      fix: "Pass `recipient` to `send(message, { recipient })`, such as a channel thread ID or `{ user: '<id>' }` for a direct message.",
    },
    CHANNEL_CHAT_ROOT_ID_MISSING: {
      why: ({ label }: { label: string }) => `${label} did not return a root message ID, so replies cannot go under it.`,
      fix: "Make the `postChannelMessage()` method of the Chat adapter return the `id` of the message that the provider created.",
    },
    CHANNEL_CHAT_THREAD_KEY_MISSING: {
      why: ({ label }: { label: string }) => `${label} thread requires a non-empty key.`,
      fix: "Pass `thread: { key }` with a non-empty key to `send()`, or omit `thread`.",
    },
    CHANNEL_CHAT_THREAD_RECIPIENT_INVALID: {
      why: ({ label }: { label: string }) => `A ${label} thread requires a channel recipient without a message ID.`,
      fix: "Pass the channel, not a message thread, as `recipient` when you send with `thread`.",
    },
    CHANNEL_CHAT_THREAD_UNSUPPORTED: {
      why: ({ name }: { name: string }) => `The ${name}() Channel does not support thread in send().`,
      fix: "Remove `thread` from `send()` for this Channel. Only the `slack()` and `teams()` Channels support `thread`.",
    },
    CHANNEL_DEFINITION_FAILED: {
      why: ({ channel }: { channel: string }) => `The Channel Definition "${channel}" is missing or failed to load.`,
      fix: "Add `server/channels/<name>.ts` with a default export from `defineChannel()`. Read `error.cause` for the load error.",
    },
    CHANNEL_DISCORD_THREAD_TITLE_FAILED: {
      why: ({ error, status }: { error: string, status: number }) => `Discord thread title update failed: ${status}${error ? ` ${error}` : ""}.`,
      fix: "Check that the Discord bot token can manage threads in the channel. The message shows the Discord status and error. A retry helps only for 429 or 5xx.",
    },
    CHANNEL_FIREHOSE_HANDLER_FAILED: {
      why: ({ channel }: { channel: string }) => `The \`onEvents\` handler of the firehose of Channel "${channel}" threw.`,
      fix: "Read `error.cause` for the handler error. The Channel did not keep the cursor of the batch, so the next `firehose()` reads the batch again. Throw the error from the Daemon to restart it with backoff.",
    },
    CHANNEL_FORGE_BASE_URL_INVALID: {
      why: () => "Forge baseUrl must be an instance URL without credentials, query, or fragment.",
      fix: "Set the Forge baseUrl to the instance URL, such as `https://gitlab.example.com`, without credentials, query, or fragment.",
    },
    CHANNEL_FORGE_SYNC_CREDENTIAL_MISSING: {
      why: ({ option, variable }: { option: "token" | "webhookSecret", variable: string }) => `Forge webhook sync requires ${option} or ${variable}.`,
      fix: "Pass the option that the message names to the Channel, or set the Server Env variable that it names.",
    },
    CHANNEL_FORGE_SYNC_DUPLICATE_HOOKS: {
      why: ({ repository }: { repository: string }) => `Forge webhook sync found duplicate hooks for ${repository} at the desired URL.`,
      fix: "Remove the duplicate webhooks of the repository that the message names in the forge settings, then run the sync again.",
    },
    CHANNEL_FORGE_SYNC_FAILED: {
      why: ({ message, status }: { message: string, status?: number }) => `Forge webhook sync failed${status ? ` with HTTP ${status}` : ""}: ${message}`,
      fix: "Check that the Forge token can manage webhooks of the repository. The message shows the HTTP status. A retry helps only for network errors and 5xx.",
    },
    CHANNEL_FORGE_SYNC_PERMISSION_MISSING: {
      why: ({ verb }: { verb: string }) => `Forge cannot manage hooks with ${verb}.`,
      fix: "Give the Forge token permission to manage repository webhooks, such as admin:repo_hook on GitHub.",
    },
    CHANNEL_FORGE_SYNC_PLAN_INVALID: {
      why: ({ detail }: { detail: string }) => `Forge webhook sync requires ${detail}.`,
      fix: "Run `vitehub channels sync` with the public app URL, and apply the plan that the same Channel returned.",
    },
    CHANNEL_FORGE_SYNC_REPOSITORIES_INVALID: {
      why: ({ detail }: { detail: string }) => `Forge sync.repositories ${detail}`,
      fix: "Give the Forge Channel sync.repositories a non-empty list of owner/name paths, such as [\"acme/app\"]. GitLab paths can include nested groups.",
    },
    CHANNEL_GMAIL_CERTIFICATES_FAILED: {
      why: ({ status }: { status: number }) => `Google OAuth certificates request failed with HTTP ${status}.`,
      fix: "Check that the server can reach https://www.googleapis.com/oauth2/v3/certs. A retry helps when Google was only unavailable.",
    },
    CHANNEL_GMAIL_CONNECTION_FAILED: {
      why: ({ connection, detail, request }: { connection: string, detail: string, request: string }) => `${request} through Connection "${connection}" failed: ${detail}`,
      fix: "Follow the fix of the Connection error in `error.cause`. Connect the Connection again when it is not connected or needs a reconnect. When it denies the call, give the Agent's actor `agent:<name>` the rule `{ read: true, write: [\"fetch\"], approve: false }` in the `access` of the Connection Definition. Agent writes ask for approval by default, and a Channel cannot wait for one.",
    },
    CHANNEL_GMAIL_CREDENTIALS_MISSING: {
      why: ({ missing }: { missing: string }) => `The Gmail Channel needs Google OAuth credentials. Set ${missing}, declare them in Server Env gmail, or pass gmail({ connection }) or gmail({ client }).`,
      fix: "Set the Google OAuth env variables that the message names in Server Env, or pass gmail({ connection }) or gmail({ client }).",
    },
    CHANNEL_GMAIL_LABEL_MISSING: {
      why: ({ name }: { name: string }) => `Gmail label "${name}" does not exist. Declare it in gmail({ labels }) or create it in Gmail.`,
      fix: "Declare the label in `gmail({ labels })`, or create it in Gmail.",
    },
    CHANNEL_GMAIL_OAUTH_REFRESH_FAILED: {
      why: ({ detail, status }: { detail?: string, status: number }) => status ? `Google OAuth token refresh failed with HTTP ${status}${detail ? `: ${detail}` : ""}.` : `Google OAuth token refresh failed: ${detail}`,
      fix: "Check the Gmail OAuth client ID, client secret, and refresh token in Server Env `gmail`, and that Google has not revoked the refresh token. Without an HTTP status, read `error.cause` for the network failure and try again.",
    },
    CHANNEL_GMAIL_OPTIONS_INVALID: {
      why: ({ detail }: { detail: string }) => `gmail() ${detail}`,
      fix: "Change the `gmail()` option that the message names to the value that the message asks for.",
    },
    CHANNEL_GMAIL_REQUEST_FAILED: {
      why: ({ reason, request, status }: { reason?: string, request: string, status: number }) => `${request} failed with HTTP ${status}${reason ? `: ${reason}` : ""}.`,
      fix: "Read the HTTP status and the Google error in the message. For 401 or 403, check the Gmail OAuth client, refresh token, and scopes in Server Env `gmail`, or the scopes of the Connection grant. For 429 or a 5xx status, try again later.",
    },
    CHANNEL_GMAIL_RESPONSE_INVALID: {
      why: ({ issues, request }: { issues: string, request: string }) => `Gmail ${request} returned an unexpected response: ${issues}`,
      fix: "Check the Gmail API scopes of the OAuth client or the Connection grant, then run again.",
    },
    CHANNEL_INVALID_FIREHOSE: {
      why: ({ detail }: { detail: string }) => detail,
      fix: "Pass at least one collection name in `collections`, and a positive integer as `batchSize`.",
    },
    CHANNEL_INVALID_MESSAGE: {
      why: ({ detail }: { detail: string }) => detail,
      fix: "Pass the non-empty message ID from the receipt of `send()` to `message(id)`, and an options object, such as `{ recipient }` for a chat adapter. Pass non-empty text or an object that the adapter accepts to `update()`, and a non-empty emoji to `react()`.",
    },
    CHANNEL_INVALID_RECEIVE: {
      why: ({ detail }: { detail: string }) => detail,
      fix: "Pass the raw event that the adapter's `receive()` reads, or `{ name, id, data }` with a non-empty `name` and `id` when the adapter has no `receive()`. Use JSON-safe `data` and give the event name an `on` handler function.",
    },
    CHANNEL_INVALID_SEND: {
      why: ({ detail }: { detail: string }) => detail,
      fix: "Pass non-empty text and an options object. Send through a Channel whose adapter has `send`, such as `slack()` or `{ kind, send }`.",
    },
    CHANNEL_MESSAGE_FAILED: {
      why: ({ channel, kind, operation }: { channel: string, kind: string, operation: string }) => `The "${kind}" adapter of Channel "${channel}" failed to ${operation} the message.`,
      fix: "Read `error.cause` for the adapter error. Check that the message ID and the `recipient` come from the same send, and that the bot can still see the message.",
    },
    CHANNEL_PULL_FAILED: {
      why: ({ channel, kind }: { channel: string, kind: string }) => `The "${kind}" adapter of Channel "${channel}" failed to pull events.`,
      fix: "Read `error.cause` for the adapter error. Pull again with the last `cursor`. Events that `receive()` already took are `duplicate`.",
    },
    CHANNEL_RECEIPT_STORE_FAILED: {
      why: ({ channel, deliveryId }: { channel: string, deliveryId: string }) => `Channel "${channel}" sent delivery "${deliveryId}" but could not save its receipt.`,
      fix: "Do not retry automatically. Read `error.cause` for the store error and check the delivery in the provider before you send again.",
    },
    CHANNEL_RECEIVE_FAILED: {
      why: ({ channel, name }: { channel: string, name: string }) => `Channel "${channel}" could not run or queue the \`on\` handler of event "${name}".`,
      fix: "Read `error.cause` for the handler or Queue error. The event ID is free again, so receive the event again to retry it.",
    },
    CHANNEL_RECEIVE_IN_PROGRESS: {
      why: ({ channel, id }: { channel: string, id: string }) => `Channel "${channel}" is still taking the event ${JSON.stringify(id)} from an earlier \`receive()\`.`,
      fix: "Receive the event again later. The repeat then is a `duplicate`, or runs the event when the first `receive()` failed.",
    },
    CHANNEL_SEND_FAILED: {
      why: ({ channel, detail, kind }: { channel: string, detail?: string, kind: string }) => `The "${kind}" adapter of Channel "${channel}" failed to send the message.${detail ? ` ${detail}` : ""}`,
      fix: "Read `error.cause` for the adapter error. Make `send` of a custom adapter resolve to an object, such as `{ id }`. The message can still have reached the recipient, so check before you send it again.",
    },
    CHANNEL_SEND_IN_PROGRESS: {
      why: ({ key }: { key: string }) => `Another send with the idempotency key ${JSON.stringify(key)} is still running.`,
      fix: "Send again after the first send ends. The repeat then gets the receipt of the first send, or sends the message when the first send failed.",
    },
    CHANNEL_SEND_PACED: {
      why: ({ channel, retryAfter }: { channel: string, retryAfter: number }) => `Channel "${channel}" is in a send interval. The next send can go in ${retryAfter} seconds.`,
      fix: "Send again after `error.retryAfter` seconds. In a Queue handler, cap each retry delay at 3600 seconds and allow enough attempts for the full wait.",
    },
    CHANNEL_SLACK_ADAPTER_MISSING: {
      why: "Sending with slack() requires an adapter, such as createSlackAdapter() from @chat-adapter/slack.",
      fix: "Pass the Slack adapter of the app to `slack({ adapter })`, such as `slack({ adapter: createSlackAdapter() })`.",
    },
    CHANNEL_STORE_FAILED: {
      why: ({ channel }: { channel: string }) => `Channel "${channel}" could not read or write its send keys, received event IDs, or interval lease.`,
      fix: "Read `error.cause` for the store error. Name one Database `default` when the app has more than one. Retry when the Database is available again.",
    },
    CHANNEL_TELEGRAM_BOT_TOKEN_MISSING: {
      why: "Telegram Channel synchronization has no bot token.",
      fix: "Pass `telegram({ botToken })`, or set VITEHUB_TELEGRAM_BOT_TOKEN or TELEGRAM_BOT_TOKEN.",
    },
    CHANNEL_TELEGRAM_REQUEST_FAILED: {
      why: ({ method }: { method: string }) => `The Telegram ${method} request failed.`,
      fix: "Check that the host can reach api.telegram.org, then run the sync again. Read `error.cause` for the network error.",
    },
    CHANNEL_TELEGRAM_REQUEST_REJECTED: {
      why: ({ description, method, status }: { description?: string, method: string, status: number }) => `Telegram ${method} failed with HTTP ${status}${description ? `: ${description}` : ""}.`,
      fix: "Check the Telegram bot token and the webhook URL. The message shows the Telegram status and description. A retry helps only for 429 or 5xx.",
    },
    CHANNEL_TELEGRAM_WEBHOOK_OPTIONS_CONFLICT: {
      why: "`telegram()` takes `webhookSecret` or `webhooks`, not both.",
      fix: "Pass `telegram()` either `webhookSecret` or `webhooks`. Put the secret in `webhooks: { secret }` when you need more webhook options.",
    },
    CHANNEL_TELEGRAM_WEBHOOK_SECRET_INVALID: {
      why: "The Telegram `webhookSecret` is not 1 to 256 letters, numbers, underscores, or hyphens.",
      fix: "Set `telegram({ webhookSecret })` to 1 to 256 letters, numbers, underscores, or hyphens.",
    },
    CHANNEL_TELEGRAM_WEBHOOK_URL_INVALID: {
      why: "The Telegram webhook URL does not use HTTPS on port 443, 80, 88, or 8443.",
      fix: "Use an HTTPS origin on port 443, 80, 88, or 8443 for the Telegram webhook, such as `--url https://app.example.com`.",
    },
    CHANNEL_TELEGRAM_WEBHOOK_URL_MISSING: {
      why: "Telegram webhook sync has no URL for the webhook.",
      fix: "Pass `vitehub channels sync --url <https-origin>`, or set `vitehub({ publicUrl })`, so that the Telegram webhook gets a URL.",
    },
    CHANNEL_TRIGGER_FAILED: {
      why: ({ channel, trigger }: { channel: string, trigger: string }) => `The trigger "${trigger}" of Channel "${channel}" could not start.`,
      fix: "Read `error.cause`. Name a trigger or an `on` handler of the Channel, and call from the persistent server that hosts the Channel, with SQLite or libSQL Agent State and `agent: true`.",
    },
    CHANNEL_WEBHOOK_ACK_TIMEOUT_INVALID: {
      why: "The webhook `ackTimeout` is not 0 or more.",
      fix: "Set `ackTimeout` of the webhook, or `ackTimeoutMs` of an Agent webhook registration, to 0 or more, or to `false` to wait for admission.",
    },
    CHANNEL_WEBHOOK_INVALID_BODY: {
      why: ({ channel }: { channel: string }) => `Channel "${channel}" received a webhook whose body is not JSON.`,
      fix: "Send a JSON body, or a GitHub form body with a JSON `payload` field. Read `error.cause` for the parse error.",
    },
    CHANNEL_WEBHOOK_QUEUE_DELIVERY_INVALID: {
      why: "The webhook queue State holds a delivery that is not valid.",
      fix: "Delete the delivery from the webhook queue State. A different ViteHub version or another process wrote it.",
    },
    CHANNEL_WEBHOOK_QUEUE_STOPPED: {
      why: "The webhook queue stopped while a delivery ran.",
      fix: "No change is needed when the app stops: the queue runs the delivery again. Set VITEHUB_SHUTDOWN_DRAIN_MS to let running deliveries finish first.",
    },
    CHANNEL_WEBHOOK_SECRET_UNSET: {
      why: ({ channel }: { channel: string }) => `The webhook of Channel "${channel}" has a \`secret\`, but it resolved to no value.`,
      fix: "Set the server variable that `secret` names, or make the `secret` function return the value. Only `secret: false` accepts requests without verification.",
    },
    CHANNEL_WEBHOOK_UNVERIFIED: {
      why: ({ channel, header }: { channel: string, header: string }) => `Channel "${channel}" received a webhook whose \`${header}\` header does not match its secret.`,
      fix: "Check that the provider signs with the secret that the server variable holds, and that `signature` matches the provider. During a secret rotation, set the variable to both secrets, separated by a comma.",
    },
  },
})

/** The errors of the Bluesky adapter, returned as the `cause` of a Channel error. */
export const blueskyErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/channels/diagnostics",
  codes: {
    BLUESKY_CONNECTIONS_LOAD_FAILED: {
      why: "The Bluesky adapter could not load Connections.",
      fix: "Install `@vite-hub/connections`. If it is already installed, read `error.cause` for the load error.",
    },
    BLUESKY_NOT_CONNECTED: {
      why: ({ connection }: { connection: string }) => `The Connection "${connection}" has no Bluesky account yet.`,
      fix: "Set the app password with `vitehub connections set-key <name>`, then send again.",
    },
    BLUESKY_POST_INVALID: {
      why: ({ detail }: { detail: string }) => detail,
      fix: "Send text of at most 300 graphemes and 3,000 UTF-8 bytes, with one link card or up to 4 images, each with `alt` text and at most 1 MB. Labels are `porn`, `sexual`, `nudity`, or `graphic-media`.",
    },
    BLUESKY_PULL_CURSOR_INVALID: {
      why: "The cursor is not a Bluesky notification timestamp.",
      fix: "Pass the cursor from the last successful Bluesky pull, or omit it to start from the newest page.",
    },
    BLUESKY_PULL_INCOMPLETE: {
      why: ({ pages }: { pages: number }) => `The Bluesky pull did not cover the reconciliation window in ${pages} pages.`,
      fix: "Keep the last successful cursor and retry with a larger page limit (up to 100).",
    },
    BLUESKY_REPLY_NOT_ALLOWED: {
      why: ({ did }: { did: string }) => `The adapter does not reply to ${did}, because it is not in \`replyTo.dids\`.`,
      fix: "Reply only to accounts that you list in `bluesky({ replyTo: { dids } })`. Anyone can mention a public account, so list only the DIDs that you trust.",
    },
  },
})

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const channelsErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/channels/diagnostics",
  codes: {
    CHANNELS_C0001: {
      ...dynamicError,
      fix: "Pass an object with an `adapter` to `defineChannel()`, such as `export default defineChannel({ adapter: stripe() })` in server/channels/<name>.ts.",
    },
    CHANNELS_C0007: {
      ...dynamicError,
      fix: "Give `defineChannel({ adapter })` an adapter with a non-empty `kind`: `stripe()`, `webhook()`, or `slack()` from `vite-hub/channels/adapters`, or your own `{ kind, send }`.",
    },
    CHANNELS_C0008: {
      ...dynamicError,
      fix: "Make `send` and `receive` of the adapter in `defineChannel({ adapter })` functions, or remove them from the adapter.",
    },
    CHANNELS_C0009: {
      ...dynamicError,
      fix: "Pass `defineChannel({ on })` an object that maps each non-empty event name to a function or to a trigger from `defineChannelTrigger()`.",
    },
    CHANNELS_C0011: {
      ...dynamicError,
      fix: "Set both `signature` and `secret` in `webhook()`. `secret` names the server variable that holds the secret, such as `webhook({ signature: 'github', secret: 'PREFECT_WEBHOOK_SECRET' })`, or is a function that returns it. `signature` is `'bearer'`, `'token'` with a `header`, `'github'`, `'stripe'`, `{ type: 'hmac-sha256' }`, `{ type: 'stripe', tolerance: '5m' }`, or `{ verify }`. To accept unsigned requests, set `secret: false` and no `signature`.",
    },
    CHANNELS_R0002: {
      ...dynamicError,
      fix: "Add a Channel Definition in `server/channels/<name>.ts` whose file name is the name that the message names, or pass the name of an existing Channel to `useChannel()`.",
    },
    CHANNELS_R0003: {
      ...dynamicError,
      fix: "Pass a nonempty Channel name to `useChannel()`, such as `useChannel(\"alerts\")`.",
    },
    CHANNELS_ROUTE_TAKEN: {
      why: ({ route, first, second }: { route: string, first: string, second: string }) => `The Channels "${first}" and "${second}" both declare the webhook route ${route}.`,
      fix: "Give each Channel its own `path` and `aliases`.",
    },
    CHANNELS_ROUTE_UNREADABLE: {
      ...dynamicError,
      fix: "Write `path` and `aliases` of the adapter as string literals, or `const` values in the same module that hold string literals. ViteHub reads them from the source without running the module.",
    },
    CHANNELS_WEBHOOK_NEEDS_AGENT: {
      why: ({ channel, options }: { channel: string, options: string }) => `The webhook of Channel "${channel}" sets ${options}, which only the Agent host honors.`,
      fix: "Install `@vite-hub/agent` so that Agent hosts the route, or remove the option from the adapter.",
    },
  },
})
