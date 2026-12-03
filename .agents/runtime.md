# Runtime

Area: `packages/runtime`. Read this file before you change `src/response.ts`, `src/core.ts`, or
`src/internal/runtime-type.ts`, or before you add a check for a Web object in another package.

## Invariants

- `isResponse` and `isRequest` are the only general recognizers for Web objects.
  Each one uses `instanceof`, or else the `Object.prototype.toString` tag for a value from another
  realm or another Fetch implementation (`packages/runtime/src/response.ts:167`, `:175`).
  Other packages import them from `@vite-hub/runtime/internal/response`
  (`packages/runtime/src/internal/response.ts:1`).
- Auth keeps a Request from another realm as the Better Auth input and does not clone it
  (`packages/auth/src/internal/server.ts:113`; tests `packages/auth/test/server-errors.test.ts:205`, `:231`).
- `isRuntimeResponse` is strict on purpose. It accepts only a Response of this runtime, because an
  `authorize` callback that returns a Response from another Fetch implementation must answer 403
  (`packages/runtime/src/internal/runtime-type.ts:75`; tests `packages/auth/test/access-handler.test.ts:341`, `:413`).
- `toResponse` answers an `Error` that is not a diagnostic with `RUNTIME_HIDDEN_ERROR` and status 500.
  It never sends the message, `stack`, `cause`, or `data` (`packages/runtime/src/response.ts:111`;
  test `packages/runtime/test/response.test.ts:257`; #4964).
- Trace payload checks recognize values from another realm through an internal slot, not through a tag:
  `Date.prototype.toISOString` (`packages/runtime/src/core.ts:360`), `WebAssembly.Module.exports`
  (`packages/runtime/src/core.ts:427`), and the `SharedArrayBuffer` `byteLength` getter
  (`packages/runtime/src/core.ts:441`, `:458`).
- A public trace payload is a `structuredClone` snapshot. Shared memory, `CryptoKey`, and
  `WebAssembly.Module` values make the payload private (`packages/runtime/src/core.ts:689`;
  tests `packages/runtime/test/runtime.test.ts:815`, `:1031`, `:1294`).
- `getCapability` keeps a structural `{ kind, value }` handle from an external host. It reads only own
  data properties and does not call getters (`packages/runtime/src/core.ts:1225`;
  tests `packages/runtime/test/runtime.test.ts:308`, `:322`).
- The package declares `"sideEffects": false` (`packages/runtime/package.json:27`). A value that a
  module computes at import time must have a `/* @__PURE__ */` call, so that a bundle drops it when it
  is not used (test `packages/runtime/test/tree-shaking.test.ts:34`).

## Easy to break

- Auth tests resolve `@vite-hub/runtime` through its `dist` export map, not through `src`
  (`packages/auth/vitest.config.ts:6`). After you change runtime, run
  `corepack pnpm exec vp run -t @vite-hub/runtime#build` before you run auth tests. If you do not,
  the auth tests use the old runtime code.
- Do not replace `isRuntimeResponse` with `isResponse` in the Auth guards. The tag check accepts a
  Response from `undici`, and the guard then sends a status and headers that the runtime does not own
  (`packages/auth/test/access-handler.test.ts:341`).
- Do not add a local `isRequestLike` or `isResponseLike` in a package. Import the runtime recognizer.
  The `no-realm-probes` rule rejects a `Object.prototype.toString.call` outside `packages/runtime/src` (#6140).
- `Object.prototype.toString.call` can throw for a revoked Proxy or a throwing `Symbol.toStringTag`
  getter. That is accepted: such a value is a forged object, and no caller produces it (`AGENTS.md:77`).

## Rejected designs

- Deep realm probes for forged objects. The old Auth `isRequestLike` walked prototypes, called getters
  on `Object.create(null)` to read brand errors, matched Happy DOM private symbols, and checked
  `Headers` and `AbortSignal` brands. The old `core.ts` checked `Function.prototype.toString` output,
  captured `WebAssembly.Module.exports` at import, and used `node:util` `isProxy` for capability
  handles. Auth `hasNativePromiseBrand` redefined `constructor` and `Symbol.species` on the value that
  `authorize` returned, where a plain `await` gives the same result. They only defended against fake objects, Proxies, throwing getters, and patched globals.
  #6164 deleted them, together with their tests, because such a case is not a finding (`AGENTS.md:77`, #6138).
- A structural check that reads `status`, `headers`, or `url` to recognize a Response or Request.
  It calls getters of the value and still accepts a plain object that copies the shape. The tag check
  is shorter and gives the same answer for every real value (`packages/runtime/src/response.ts:167`).

## Fast check

| Command (from the repository root) | Proves |
| --- | --- |
| `heavy corepack pnpm --dir packages/runtime exec vp test run test/response.test.ts test/runtime.test.ts test/response.property.test.ts` | Recognizers, `toResponse`, trace payload checks, and capability handles |
