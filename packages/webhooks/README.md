# @vite-hub/webhooks

`@vite-hub/webhooks` sends your app's events to a URL outside the app: a new comment, a form submit, a blob upload, a Content publish, or an Auth event. Each delivery is signed, stored, retried, and can wait for a debounce, on every host.

## Define a webhook

```ts [server/webhooks/t3.ts]
import { defineWebhook } from "@vite-hub/webhooks"

export default defineWebhook({
  url: "T3_WEBHOOK_URL",
  secret: "T3_WEBHOOK_SECRET",
  signature: "github",
  debounce: "30 minutes",
})
```

## User reference

- [Webhooks configuration](https://vitehub.dev/docs/webhooks/configure) for `defineWebhook()` options, `debounce`, `queue`/`database` requirements, and `retention`.
- [Webhooks server API](https://vitehub.dev/docs/webhooks/server-api) for `sendWebhook()`, delivery headers, delivery lifecycle, runtime delivery functions, and `installWebhooks()`.
- [Failure alerts](https://vitehub.dev/docs/webhooks/failure-alerts) for `events` (`invocation.failed`, `workflow.failed`, `schedule.failed`, `@queue.failed`, `@payment.failed`) and host limits.
- [Member endpoints](https://vitehub.dev/docs/webhooks/member-endpoints) for `createMemberEndpoint()`, `sendToMemberEndpoint()`, `checkWebhookUrl()`, `VITEHUB_WEBHOOKS_KEY`, ownership, and `vitehub.webhooks`.
- [Limits and errors](https://vitehub.dev/docs/webhooks/limits-and-errors) for timeouts, retries, limits, and `WEBHOOKS_*` codes.

## Contributor contracts and package notes

- **Server Env declarations**: The build declares each `url` and `secret` string literal in the default webhook definition as optional secret fields under `env.server.webhooks.<name>.url` and `.secret` (the group key is the file name without extension, including dashes), so the Console Env section, `inspectServerEnv()`, and `vitehub env push` list them. Override a field in `env.server` with the same variable name (using `env.source(..., { canonical: false })`) to change its description or make it required; the override replaces the whole Server Env field, not the variable name that delivery reads.
- **Member pairing and delivery reads**: `sendToMemberEndpoint(owner, body, { event, key, address?, endpointId? })` sends only to `endpointId` with no fallback when set. Only the endpoint owner can redeliver or send a member delivery now: an app user whose id is `owner`, or a ViteHub Console account whose verified email matches `ownerEmail` and still resolves to `owner` in the app's Auth. `listMemberDeliveries(owner, { address?, endpointId?, limit?, before? })` returns the selected endpoint and its deliveries newest first or `null` (inbox agents should pass the `endpointId` from pairing so reads never switch endpoints; an empty `address` prefers the unaddressed endpoint). `getMemberDelivery(id)` returns `state` and `inbox` (true while waiting in an inbox, staying true even after the member removes the endpoint) or `undefined`, never the body. `startMemberPairing(owner)`, `pairMemberEndpoint(input, { hosts? })`, `allowMemberPairing(owner, code, { name, ownerName?, ownerEmail?, hosts? })`, `getMemberPairing`, `cancelMemberPairing`, and `refuseMemberPairing` pair a member's agent with a one-use code valid for 10 minutes: `start` returns `code` and `secret`, a route passes `{ code, url, thread? }` or `{ code, inbox }` to `pairMemberEndpoint`, and Allow creates the endpoint with the agent's T3 thread link as its `address`.
- **Pruning**: A wake or member send prunes up to 100 old deliveries. After a full batch, the next wake or send continues pruning. Otherwise the store waits one minute.
- **Operations and test helper**: `testWebhook(name, { body? })` from `@vite-hub/webhooks/runtime` sends a test delivery now without debounce using event `webhooks.test`. `@vite-hub/webhooks/operations` exports `webhooksOperations` for the Console, `vitehub webhooks` CLI (`list`, `deliveries`, `pending`, `get`, `test`, `flush`, `cancel`, `redeliver`, `endpoints`, `disable-endpoint`, `enable-endpoint`), and MCP (`list`, `deliveries`, `pending`, `get`, and `endpoints` are read-only; output shows only the URL host, never path, query, or secret).
- **Inbound verification**: `@vite-hub/webhooks/verify` exports `checkInboundWebhook(sources, request, { context })` (resolves each secret as a server variable name, function, or sealed secret with comma-separated rotated secrets, reads the header, and returns the matching source or failure reason; unsigned requests fail unless `allowUnsigned: true` is passed) and `verifyInboundWebhook({ signature, secret, header, rawBody })` (checks bearer, token, GitHub, Stripe, or HMAC signatures). Channels and Agent use both.
- **Vite plugin**: `@vite-hub/webhooks/vite` exports `hubWebhooks()`, which `vitehub()` adds, and `webhooksConsoleSection`. An app that adds `hubWebhooks()` to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040).
- **Terminal and Console**: The `webhooks.*` operations run from the terminal, the Console, and MCP on the app's operation RPC. `vitehub webhooks` reaches `vite dev`, or a deployed app with `--url`, and prints JSON, for example `vitehub webhooks deliveries --webhook t3 --state dead --limit 20`, `vitehub webhooks test t3 --body '{"thread":"thr_1"}'`, or `vitehub webhooks deliveries --owner user_ana` (also `list`, `pending`, `get`, `flush`, `cancel`, `redeliver`). The Webhooks section of the Console shows each webhook with its host, signature, debounce, and the names of its URL and secret variables, then the pending timers with a countdown and the delivery log. Its buttons run Send test, Send now, Cancel, and Redeliver through the same operations. Set the variables in the Env section.

In a ViteHub app, import the same functions from `vite-hub/webhooks`.
