---
title: Content limits and errors
description: Definition, path, collection, history, preview, and access limits for Content, and the errors they raise.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Definitions

- A project has one Content file. A second `content.ts` (or `.js`, `.mjs`, `.cjs`, `.mts`, `.cts`) in any server directory fails route generation with `SOURCE_B0007`. Use `export default defineContent({ ... })`; without a default export, route generation fails with `SOURCE_B0008`.
- Define `source` or `sources`, not both.
- `plugins` takes Comark Content plugins. A Comark parse plugin there throws an error. Pass it in `markdown.plugins`.
- Each of these throws an error with its own code: `collections` without `workspace` when `@vite-hub/cms` is not installed, `store` with `workspace`, `extends` (`CONTENT_EXTENDS_REMOVED`), a collection not made by `documents()`, a collection named like a Source, a `route` other than `true` or `false` (`route: 'public'` names `access: 'public'` in its message), an `access` other than `'public'`, or a `github()` Source without `authorize` that `/api/content/**`, an SEO route other than `robots`, or `previews` would serve, unless `access` is `'public'`.
- `documents()` paths are relative globs with `*`, `**`, and `?` that end in one extension, such as `posts/**/*.md`. `path` can be a list of globs with that extension. An empty list, a repeated glob, mixed extensions, or a glob without a wildcard throws an error. `content.resolve()` throws for a path that is not a string. Every field is a Standard Schema validator.
- `defineContent()` needs `AsyncLocalStorage` from `node:async_hooks` in the runtime.
- Generated Content HTTP routes require Nitro 3, which Nuxt 4.7 with the `nitro` package and Nuxt 5 run. Routes expose `fetch(request)` with a Web `Request`; Markdown middleware reads `event.req`.

## Sources

- Public paths stay inside the Source root. ViteHub rejects absolute paths, `.` and `..` segments, Windows drive paths, and paths that start with `.git` or `.vitehub` (`CONTENT_R0001`).
- Two items with one public path fail the load (`CONTENT_R0003`).
- An item without `content` or `data` fails to parse (`CONTENT_R0002`).
- Raw media uses the newest Source revision that finished enumeration.
- The full-text index of `sqlite()` from `vite-hub/content/sqlite` lives in each server instance's memory. Each instance parses its Sources and builds the index on its first Content request. After `content.update()`, Comark's full-text search plugin does not see the change until the instance loads the Source again.
- A build ships the parsed documents of `glob()` and `files()` Sources in the server bundle, next to the files. With gzip they add a little more than the gzipped Markdown, so check the bundle size against the host limit, such as the Cloudflare Workers limit. Cloudflare Workers compile every module when an isolate starts, so the parsed pages also add to startup time: in local workerd, the 1.5 MB of the ViteHub docs added about 45 ms. See [Sources parsed at build](/docs/content/configure#sources-parsed-at-build).

## Collections

- Collections need a Workspace Store that keeps history, such as the Blob + Database Store. Other Stores fail on first use with `CONTENT_R0007`.
- The [GitHub store](/docs/cms/configure#github-store) keeps history in Git. It has no schedules (`schedule()` throws `CONTENT_R0016`) and no trash: `remove()` and `restore(id, revision)` work, while `trash()`, `restore(id)` without a revision, `purge()`, and `purgeTrash()` throw `CONTENT_TRASH_UNSUPPORTED`. With `publish: 'pr'`, `publish()` returns a pending result with a `pullRequest`, and documents stay pending until it merges. Digests are Git blob shas. Reads and writes use the GitHub API, so rate limits apply. Enable KV so new server instances share what they read ([Reads on serverless hosts](/docs/cms/configure#reads-on-serverless-hosts)).
- Content owns its Workspace's `draft`, `published`, `schedules`, and `trash` refs. Other writers can commit to them, and the validation hook checks their files, but `revisions()` credits only commits made through Content. The `trash` ref holds one JSON file per removed document, without its text: `restore(id)` reads the last draft revision that held it, and a purge drops only the record.
- Only the draft accepts fields that fail validation. `status()` reads each draft file once per digest to count issues.
- Validation starts when `server/content.ts` loads, so an earlier writer, for example in a fresh server instance, is not checked. `publish()` validates every file, so invalid files never reach `published`.
- A file on `published` can stop validating when `fields` change, or when a Git commit writes it. `published` reads leave it out. [`vitehub content check`](/docs/content/cli#check) lists each one as an error, and a `reference()` value with no target as a warning. The check reads every document of every collection into memory.
- `list()` reads a revision's documents into memory. Content caches parsed documents by digest, and up to 32 MB of file text per runtime, so later revisions reread only changed files. Keep collections small enough for memory.
- Each read checks the `published` head with one Database query, so it sees publishes from other instances.
- `updatedAt` walks the ref back once per revision per runtime, with one Database query per 100 revisions plus one per outside commit. It stops at a cached answer, and reports `null` past 5,000 revisions.
- Frontmatter is YAML, and values must survive a JSON round trip. A `Date` is stored as an ISO string.
- When the frontmatter of one Markdown file does not parse, every read of its Source fails with `CONTENT_R0060`, which names the file. Run [`vitehub content check`](/docs/content/cli#check) to list files that do not parse. For a `github()` Source, the check stops at the first parse failure. A live `github()` head keeps serving its last good commit.
- A field without a Standard JSON Schema, such as an async Valibot schema, shows as `{}` in `schema`, and `defineContent()` warns once per field. Content converts synchronous Valibot schemas itself.
- `/api/content/**` serves published documents, or drafts with a valid [preview cookie](/docs/content/preview). With a policy, it, the SEO routes except `/robots.txt`, and preview URLs ask `authorize` for `read` first, and a denied request gets `401` or `403`. Content has no write routes, and runtime methods do not call `authorize`.
- When a read fails, `/api/content/**` answers `500` with `{ error: "internal_error", message }`. A ViteHub error also gives its `code`, `fix`, and `docs` link, such as `WORKSPACE_R0072` for a GitHub Store without a token.
- Without `authorize`, `content.can()` denies every action, and the Content readers serve everyone.
- The Store retains every revision. There is no pruning.
- Without `--url`, [`vitehub content`](/docs/content/cli) reaches only a local Vite + Nitro Development Server. With `--url`, it calls a deployed app that has the [Console](/docs/console) on.

## Preview

- `VITEHUB_CONTENT_KEY` signs preview tokens. Without it, preview works only when `NODE_ENV` is `development` or `test`, with a key that changes on restart.
- A token lives 60 seconds to 24 hours (default one hour) and previews every collection. It is not bound to a user, and the server cannot revoke one token early. Rotating the key ends all of them.
- Preview covers requests through Nitro 3, in Vite, in Nuxt 4.7 with the `nitro` package, and in Nuxt 5. The preview plugin throws on an app without Nitro 3's fetch entry. Elsewhere, wrap reads in `content.preview.run(event, callback)`.
- Nitro's response and function cache skips preview requests. A CDN cannot see the cookie, so make it skip its cache for preview requests. See [Caching](/docs/content/preview#caching).

## Sessions

- `content.sessions` needs the `vitehub_content_sessions` table from `contentSessionsSchema` in the Workspace history Database, or on the GitHub store, the Store's `database`. The `cms` preset sets both up. Without it, `content.sessions` throws `CONTENT_R0012`, and writes skip the lease check, looking again each minute.
- A session is present for 45 seconds after a report. A lease lasts 5 minutes after `acquire()`, a renewing report, or a save with `session`. It stops blocking others after 15 minutes without reported input. Times use the Database clock.
- Session tokens are 8 to 128 letters, digits, `-`, or `_`. User names keep their first 256 characters, images their first 2,048.
- `save()`, `remove()`, and `restore()` run one more Database query for the lease check, except with `editing: { lease: false }` or `lease: 'override'`. It runs once before the commit, so a lease taken during the commit does not stop that write.
- Workspace commits to the draft, such as `vitehub push` or raw history commits, check leases with one Database query per document in a collection with leases. Workspace `fs` writes to the working tree do not check leases.

## Tenants

- [Tenants](/docs/cms/tenants) need the Blob + Database store. `tenants` with the GitHub store throws `CONTENT_TENANTS_STORE_UNSUPPORTED` when `defineContent()` runs.
- Tenant ids are 1 to 63 lower-case letters, digits, dots, and dashes. They start and end with a letter or digit, and have no `..`. Other ids throw `CONTENT_TENANT_ID_INVALID`.
- A runtime keeps up to 64 tenant runtimes and drops the least recently used one. A tenant runtime that your code still holds keeps reading and writing, but its `onChange` listeners no longer hear writes made through the runtime that replaced it.
- Live rooms belong to the tenant of the request: editors of one tenant share a room, and a room of another tenant gets 403. A preview, a preview frame, or a share link works only on the tenant that signed it. With `tenants`, `content.base.publishDue()` publishes the schedules of the base content only. Call `content.tenant(id).publishDue()` for a tenant.
- With `tenants`, a read or write on `content` itself, such as `content.list()`, throws `CONTENT_TENANT_REQUIRED`. Use `await content.forRequest(request)`, `content.tenant(id)`, or `content.base`.
- `content.tenants.remove(id)` keeps the tenant's rows in `vitehub_content_sessions` until they expire.

## Errors

For stale draft digests or conflicts when you publish, see [Workspace conflicts](/docs/workspace/diagnostics/workspace_conflict#content-and-cms).

| Code | Cause | What to do |
| --- | --- | --- |
| `CONTENT_B0001` | The build cannot read `store` in `server/content.ts`, or a `store` key is not valid. | Write `store` as an object of literal values, or remove it. See [CMS errors](/docs/cms/limits-and-errors#errors). |
| `CONTENT_B0002` | Workspace, Database, or Blob is set to `false` in `vitehub()`, a Blob store or Database that the default store needs does not exist, or the Database choice is ambiguous. | Set the `vitehub()` setting or `store` key that the message names. |
| `CONTENT_INVALID` | `publish()` or `schedule()` found a draft with field issues, `get()` read an invalid document on `published`, a writer put an invalid file outside the draft, or a file cannot be parsed as an object of fields. `save()` throws it only for input that cannot become a file. `details.issues` lists `{ field, path, message }`; from `publish()` and `schedule()`, `details.documents` names every invalid document. | Fix the listed fields, save, and publish again. |
| `CONTENT_LEASE_HELD` | Another session holds the edit lease of the document, from `save()`, `remove()`, or `restore()`, or from a Workspace commit to the draft such as `vitehub push`. `details` carry `collection`, `id`, and `holder: { user, since, expiresAt }`; a Workspace commit adds `documents` with every held document. The Console and `workspace.commit` return it as `409`. | Wait for the holder to finish, take the lease with `content.sessions.acquire({ takeover: true })`, or pass `lease: 'override'` (`--override-lease` for [`vitehub content edit`](/docs/content/cli#edit-leases) and `vitehub push`, `metadata: { lease: 'override' }` for `history.commit()`). See [Editing together](/docs/content/editing-together). |
| `CONTENT_NOT_FOUND` | `remove()`, `restore()`, `publish({ ids })`, or `content.share` named a document that does not exist, `content.share` named a document that is deleted on the draft, or `unschedule()` named a schedule that already ran or is gone. | Check the id, ref, or revision. |
| `CONTENT_R0004` | A Comark Source read a file that is not in its revision. | Refresh the instance. |
| `CONTENT_R0007` | The collection Workspace has no retained history. | Use the Blob + Database Store. |
| `CONTENT_R0009` | Bad `publish()` options, such as `ids` without `collection`, `expect` with `collection` or `ids`, an empty or repeated `expect` entry, or a bad digest. | Pass `collection` with `ids`, or `expect` alone with one entry per document, and `ifHead` as a revision id or `null`. |
| `CONTENT_R0010` | `content.preview.enable()` has no signing key outside development and tests, or `VITEHUB_CONTENT_KEY` is not 32 bytes. | Set `VITEHUB_CONTENT_KEY` to `openssl rand -base64 32` on each instance. |
| `CONTENT_R0011` | Bad `schedule()` options: `at` not in the future or without a time zone, a bad `expect`, every document already published as reviewed, or a document with a pending schedule. | Pass a future time with a zone, and `unschedule()` the old schedule first. See [Scheduling](/docs/content/scheduling). |
| `CONTENT_R0012` | `content.sessions` cannot reach its table. The Workspace history Database has no `vitehub_content_sessions` table, or the Store has no Database (use the Blob + Database Store, or the GitHub Store with a `database`). | Use the `cms` preset, or add `contentSessionsSchema` from `vite-hub/content/database` (SQLite) or `vite-hub/content/database/postgres` (Postgres) to the Store's Database. Then run `vitehub database generate` and `vitehub database migrate`. |
| `CONTENT_R0013` | A writer other than `publish()`, such as a raw history commit, deleted a document from `published`. | `remove()` it from the draft, then publish the deletion with `content.publish()`. |
| `CONTENT_R0014` | Bad [`vitehub content`](/docs/content/cli) arguments, such as a missing collection, `--id` without `--collection`, `schedule` without `--at`, or `edit` without `--file` or an interactive terminal. | Run the command with `--help`. |
| `CONTENT_R0016` | `schedule()` ran on the GitHub store, which keeps no schedules. | Use `content.publish()`, or the Blob + Database store. See [GitHub store](/docs/cms/configure#github-store). |
| `CONTENT_R0017` | `publish()` on the GitHub store with `publish: 'pr'` named a document that an open publish pull request covers. | Merge or close the named pull request, then publish again. See [Pull request mode](/docs/cms/configure#pull-request-mode). |
| `CONTENT_R0018` | SQLite WASM for `sqlite()` from `vite-hub/content/sqlite` could not start on Cloudflare Workers, usually because only a file other than `server/content.ts` imports it. | Import `sqlite` from `vite-hub/content/sqlite` in `server/content.ts`. See [Providers](/docs/content/configure#providers). |
| `CONTENT_R0075` | `content.sources.previewLinks()` or `vitehub content previews comment` named a pull request that GitHub does not have. | Check the number. A private repository needs `VITEHUB_GITHUB_TOKEN` with read access to pull requests. |
| `CONTENT_R0076` | A publish with `publish: 'pr'` opened its pull request, but Content could not sign its preview links, so the result has no `previews`. Content logs it as a warning. | Set `VITEHUB_CONTENT_KEY`. `vitehub content previews comment --pr <number>` prints the links later. |
| `CONTENT_R0077` | `vitehub content previews comment --post` has no `VITEHUB_GITHUB_TOKEN`. | Set a token that can write pull request comments, or leave out `--post` to print the comment. |
| `CONTENT_R0078` | GitHub refused to list, create, or update the preview comment. | Check that the token can write issues and pull requests of the repository. |
| `CONTENT_R0079` | `content.sources.previewLinks()` ran without `defineContent({ previews: true })`. | Set `previews: true`, so the app serves `/pr/<number>/<path>`. |
| `CONTENT_UNDEFINED` | `vitehub content` found no default-exported `defineContent()` runtime. | Write `export default defineContent({ ... })` in `server/content.ts`. |
| `CONTENT_PUBLISH_UNCONFIRMED` | `vitehub content publish` or `schedule` ran without an interactive terminal or `--yes`. | Pass `--yes`, or `--dry-run` to only list changes. |
| `CONTENT_DEV_RUNTIME_UNAVAILABLE` | The Development Server does not run Nitro in the Vite process, as with Nuxt or plain Vite. | Run the commands against a Vite + Nitro app. |
