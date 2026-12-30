These TypeScript models are checked with [TLA-ts](https://tla-ts.com), which turns each `*.tla.ts` file into TLA+ and tries every ordering of its actions against the exported invariants.
They cover ordering bugs in locks, leases and queues that normal tests rarely hit.

Run `corepack pnpm exec vp run test:formal`. It checks every model here and fails when one is violated. CI runs it as `formal models`.

To add a model, put a `*.tla.ts` file here and list the source it covers below. Keep the types small, and add only a model that passes on `main`.

A model that imports real code, with a relative path to the source, checks that code. A hand model checks the protocol only and does not notice when the code drifts away from it.

Models: `blob-state` covers `packages/blob/src/runtime/state.ts`, `connections-lease` covers `packages/connections/src/runtime.ts` and `store.ts`, `gmail-sync` covers `packages/agent/src/internal/gmail-channel.ts`, and `local-fs-rwlock` and `local-process-lock` cover `packages/workspace/src/storage/local.ts`.
