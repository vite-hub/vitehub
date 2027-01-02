# Agent (`packages/agent`)

Read [README.md](README.md) for the purpose of this doc and its rules. Paths are relative to `packages/agent/`.

## Module map of `src/server/`

`routes.ts` was one file of about 11,100 lines. Three pull requests moved closed groups of declarations out of it, with no change to a function body (#6165, #6174, #6175). Each new module starts with a contract comment: what it owns, what its callers rely on, and what it does not do. Read that comment before you change the module.

| File | Owns | From |
| --- | --- | --- |
| `routes.ts` | The webhook route handler (`src/server/routes.ts:3546`), the Chat SDK message handler and its admission (`:1422`, `:1586`), the Channel Chat (`:2885`), the Telegram polling and Discord Gateway handlers (`:4560`, `:4648`), and the Workflow delivery resolvers (`:484-488`) | Before #6165 |
| `chat-messages.ts` | Chat SDK messages to the UI messages of a chat trigger (`src/server/chat-messages.ts:1-2`) | #6165 |
| `channel-history.ts` | The bounded history export and the parts of the conversation reader (`src/server/channel-history.ts:1-2`) | #6165 |
| `route-support.ts` | Route errors, error logs, request copies, tokens (`src/server/route-support.ts:1-2`) | #6174 |
| `channel-delivery-evidence.ts` | The delivery events for the Console and the CLI (`src/server/channel-delivery-evidence.ts:1-2`) | #6174 |
| `chat-state.ts` | Chat options, webhook registrations, the Chat State of a Channel (`src/server/chat-state.ts:1-2`) | #6174 |
| `chat-transcripts.ts` | The transcript recorder (`src/server/chat-transcripts.ts:1-2`) | #6174 |
| `chat-delivery.ts` | Posts of Agent output to a chat thread, the error fallback, the chat Invocation timeout (`src/server/chat-delivery.ts:1-2`) | #6174 |
| `webhook-queue.ts` | The queued webhook delivery executor (`src/server/webhook-queue.ts:1-2`) | #6174 |
| `durable-steer.ts` | The State queue of steer messages for a running Workflow (`src/server/durable-steer.ts:1-2`) | #6175 |
| `interrupted-chat.ts` | Inline chat Invocations and their recovery after a restart (`src/server/interrupted-chat.ts:1-2`) | #6175 |
| `chat-http-route.ts` | The web chat route and its public option types (`src/server/chat-http-route.ts:1-2`) | #6175 |
| `route-handlers.ts`, `route-runtime.ts` | The lazy handlers and the declared webhook paths, without the routes module (`src/server/route-handlers.ts:1-3`, `src/server/route-runtime.ts:1-2`) | #3241 |

**No server module imports `routes.ts`.** The only value import is the lazy `import()` in `src/server/route-handlers.ts:26`. Other files import only types from it (`src/server/route-handlers.ts:13`, `src/server/internal.ts:65`). A declaration that needs `createChannelChat` or `handleChatSdkMessage` stays in `routes.ts`, for example `postDurableSteerErrorFallback` and `resumeInterruptedChatInvocations` (`src/server/routes.ts:1067`, `:1517`). `routes.ts` re-exports `createChannelChatRouteHandler` and `drainInlineChatInvocations` (`src/server/routes.ts:132-133`), because the lazy handlers call them on the routes module (`src/server/route-handlers.ts:108`, `:164`).

## Invariants

**The routes module loads on the first route call.** The routes module and `chat` are about 1 MB. The handlers that generated host code creates import them on their first call, and the declared webhook paths resolve without them (`src/server/route-handlers.ts:1-3`, #3241). `route-runtime.ts` runs on every request, so it must not import the routes module or `chat` (`src/server/route-runtime.ts:1-2`). A failed import clears the cached promise, so the next request tries again (`src/server/route-handlers.ts:23-33`).

**A request that cannot be a webhook does not load the Agents when the build knows every webhook path.** The declared webhook middleware runs on every request. When only `routes.aliases` adds paths, the middleware compares the path before it imports the Agents (`src/vite.ts:2344`, `test/declared-webhook-output.test.ts:84`). One Agent with a custom path, `chat()`, or a Capability that is not in the list of built-in Capabilities without triggers keeps the full middleware (`src/discovery.ts:454`). A webhook of a listed Capability gets no answer, so `test/capabilities-without-webhooks.test.ts` fails when a listed Capability declares a trigger or a new export is in neither group.

**The routes module installs the Workflow delivery resolvers when it loads** (`src/server/routes.ts:1064-1065`). A host that has not loaded the routes installs lazy resolvers instead (`src/server/route-handlers.ts:182-186`).

**A chat turn is interrupted only when no live run holds its journal claim.** Processes can share one journal and one State. A record that started before this process is interrupted only when the journal claim of its Invocation is not `held`. When the journal check fails, the start time decides (`src/server/interrupted-chat.ts:279-294`, #4049).

**A recovery sweep retries a chat turn only when that sweep failed its Invocation.** The sweep collects the Invocations that it fails under the recovery claim, then retries their records through the boot path (`src/server/routes.ts:4296-4308`). The durable `recoveryToken` lets one instance dispatch.

**An interrupted chat turn is retried at most once.** After a second restart, the thread gets the `exhausted` notice and no retry (`src/server/interrupted-chat.ts:247`). The drain waits `timeoutMs`, interrupts the rest, then waits `settleMs`, 15 seconds by default (`src/server/interrupted-chat.ts:196-215`).

**A durable steer error fallback is posted at least once.** The delivery is marked `reserved` before the post and `delivered` after it, and recovery posts a `reserved` delivery again, because adapters have no idempotency key (`src/server/durable-steer.ts:250-280`).

**A queued webhook delivery runs at most 3 leases**, and has 15 minutes unless a `timeout` is set (`src/server/webhook-queue.ts:173-175`). After the last lease, the failure is delivered once and the delivery is not retried (`src/server/webhook-queue.ts:879-892`). The webhook inbox admits a stored request at most 3 times (`src/server/webhook-inbox.ts:10-11`).

**A queued retry runs under its failed Invocation.** The retry reopens a `failed` record to `pending`. Completed, cancelled, and running records do not change (`src/invocations.ts:1748-1751`, `src/server/webhook-queue.ts:1169`, #3224).

**On Cloudflare, a chat Invocation gets 28 of the 30 seconds of background time**, so the error fallback has time to post (`src/server/chat-delivery.ts:980-984`).

**A payload fingerprint does not depend on the host locale.** Keys sort with a fixed `en-US` collator, then by code unit (`src/internal/channel-delivery.ts:169-173`, #5343).

**Record guards are shared.** Use `isRuntimeRecord` (`src/internal/runtime-type.ts:1`) or `isRecord` from `@vite-hub/internal/object` (`src/server/webhook-inbox.ts:1`). Do not add a local copy (#6142).

## Easy to break

- **The webhook inbox replay index.** One list per scope grew to 3.1 GB, because a list expires only after its last append. The index is now one list per hour (`src/server/webhook-inbox.ts:13-16`, #4475).
- **A client that leaves.** The route answers 499 when the client closed the request before the body was read (`src/server/request-body.ts:18-20`, #6061, `test/request-body.test.ts:135`). A web chat run that is not resumable stops when the client stops reading (`src/server/chat-http-route.ts:366`, `:535`, #5985, `test/chat-route-stop.test.ts:182`).
- **Simulated Discord Channels.** A Gateway listener that returns `null` has no Gateway and does not run again. Before #5212, the loop ran it again at once and starved the event loop (`src/server/discord-gateway-listeners.ts:9-13`).
- **Telegram batches.** Each queued or burst message settles its own delivery. The adapter keeps the update as `message.raw`, so the payload alias must be bound too (#4957).
- **Tests that load the routes by path.** `test/node-workflow-state.test.ts:29` imports `routes.ts` from a generated string, and `test/route-handlers-retry.test.ts:8` mocks it. A typecheck does not see these. When you move an export out of `routes.ts`, search the tests for `server/routes`.
- **Types in the declaration build.** `AgentChannelWebhookRouteOptions` lives in `route-runtime.ts` (`src/server/route-runtime.ts:43`). In `route-support.ts` it pulled `http-error.ts` into the declaration build, and `--isolatedDeclarations` failed (#6174).

## Rejected designs

- **Import the routes module when the server starts.** The generated webhook route loaded about 1 MB through the declared webhook middleware on every start (#3241).
- **Recover chat turns by the process start time alone.** On several instances with one journal, a new instance retried a turn that another instance still ran, and posted a restart notice (#4049).
- **Retry in the sweep each chat record with a free claim.** A live run releases its claim before it posts its error fallback and removes its record, so the sweep would retry a turn that failed for another reason (`src/server/routes.ts:2507-2512`).
- **Break an import cycle with a callback or late binding.** A declaration that needs `routes.ts` stays in `routes.ts` (#6165, #6174, #6175).
- **Split the large functions during a move.** `handleChatSdkMessage` and `createChannelWebhookRouteHandler` stay whole, so a review can check that each move changes only imports and `export` keywords (#6165, #6174).
- **Keep a failed Invocation immutable when its queued retry runs.** The journal dropped all that the retry wrote, and the retry ran with no claim and no cancel (#3224).
- **Sort payload keys in the host locale.** Teams keys such as `locale` and `localTimestamp` sorted differently than on English hosts, and the fingerprint changed (#5343).

## Fast check

| Command (from the repository root) | Time |
| --- | --- |
| `corepack pnpm --dir packages/agent exec vp test run test/route-handlers-lazy.test.ts test/route-handlers-retry.test.ts test/shared-journal-recovery.test.ts test/chat-route-stop.test.ts test/shutdown-drain.test.ts test/channel-delivery.test.ts test/request-body.test.ts` | About 27 s (7 files, 79 tests) |

Before you push, also run the package `typecheck`, and the test files that import the code you changed, as [CONTRIBUTING.md](../CONTRIBUTING.md) says.
