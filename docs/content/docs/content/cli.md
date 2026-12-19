---
title: Content CLI
description: List, read, edit, rename, delete, restore, publish, and schedule Content documents with pinned digests. Check field issues, infer fields, and import drafts.
navigation.title: CLI
navigation.order: 13
icon: i-lucide-terminal-square
---

`vitehub content` reads, edits, renames, deletes, restores, publishes, and schedules the [collections and singletons](/docs/content/configure#document-collections) of a running app. Start the app's dev server, then run the commands in another terminal. Each command runs a `content.*` [operation](/docs/console/operations) with the app's `server/content.ts`, so it uses the same storage as the app.

```bash [Terminal]
pnpm vitehub content collections
pnpm vitehub content list posts
pnpm vitehub content get posts hello
pnpm vitehub content edit posts hello
pnpm vitehub content status
pnpm vitehub content diff posts hello
pnpm vitehub content publish --collection posts --id hello
pnpm vitehub content schedule --collection posts --id hello --at 2026-10-20T09:00:00+02:00
```

The commands appear when the app has a Content file. Without `--url`, they call the running dev server. With `--url https://app.example.com`, they target a deployed app with the [Console](/docs/console) on. The [transfer commands](#move-published-content) can use your Console membership. Other commands call the app directly and [sign each call](/docs/console/signed-requests) with `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`.

## Commands

| Command | Use it for |
| --- | --- |
| `vitehub content collections` | List collections and singletons with path, fields, and document count per state. |
| `vitehub content export <file>` | Create an archive of published collections and referenced Blob files. |
| `vitehub content load <file>` | Check an archive against this app. Add `--yes` to copy missing files and publish documents. |
| `vitehub content tenants` | List the tenants that have content and that you may read the drafts of. |
| `vitehub content schema <collection>` | Print the fields of one collection with type, required, default, and description, then its paths, format, and URL pattern. |
| `vitehub content list <collection>` | List one collection's documents with state, title, and field issue count. |
| `vitehub content get <collection> [id]` | Print one document's stored file and field issues. |
| `vitehub content status [collection] [id]` | Print the state of all documents, one collection, or one document, with field issues and schedules. |
| `vitehub content diff <collection> [id]` | Print a unified diff of one document from `published` to `draft`, with frontmatter. |
| `vitehub content share <collection> [id]` | Print the link that opens the draft of one document on its page. |
| `vitehub content revisions <collection> [id]` | List the revisions that saved, removed, restored, or published one document, newest first. |
| `vitehub content edit <collection> [id]` | Edit the draft of one document in your editor, or save it from a file. |
| `vitehub content delete <collection> [id]` | Delete one document from the draft. The next publish removes it from the site. |
| `vitehub content rename <collection> <id> <to>` | Move one document and its translations to a new id on the draft. The site keeps the old URL until you publish. |
| `vitehub content trash [collection]` | List the documents deleted from the draft and not restored. |
| `vitehub content restore <collection> [id] [--revision <id>]` | Save one document's version from an earlier revision as its draft, or without `--revision` its last version from the trash. |
| `vitehub content revert <collection> <id>` | In a tenant, drop the tenant's change to a base document from the draft. |
| `vitehub content rebase <collection> <id>` | In a tenant, merge the base changes into the tenant's change to a base document. |
| `vitehub content purge [collection] [id] [--older-than <time>]` | Drop the trash record of one document, or of every document deleted longer ago than `--older-than`. |
| `vitehub content publish` | Publish the listed drafts, exactly as listed, in one revision. |
| `vitehub content schedule --at <time>` | Publish the listed drafts, exactly as listed, later. |
| `vitehub content scheduled [collection] [id]` | List pending, overdue, and failed schedules. |
| `vitehub content unschedule <schedule>` | Cancel a pending schedule, or dismiss a failed one. |
| `vitehub content sitemap` | Print the sitemap URLs of published documents. |
| `vitehub content previews comment --pr <number>` | Print, or post with `--post`, the comment with the preview link of each page that a pull request changes. |
| `vitehub content head [source]` | Show the commit that each `github()` Source serves, and what holds it back. |
| `vitehub content advance [source]` | Move the head to the latest commit of the branch when every document parses and `check` finds no error. |
| `vitehub content pin <sha> [source]` | Serve one commit until `unpin`, for example to roll back. |
| `vitehub content unpin [source]` | Remove the pin and move to the latest valid commit. |
| `vitehub content check [source]` | Check frontmatter, links, titles, and descriptions, and each collection document against its fields. With `--dir`, check a folder without an app. |
| `vitehub content infer <pattern>` | Read existing files and print the `documents()` call that describes their fields. It needs no app and writes no file. |
| `vitehub content import <collection> <dir>` | Save every file of a folder as a draft. It skips files that the draft already holds. |

Omit the id for a [singleton](/docs/content/configure#singletons-and-data-files): `vitehub content edit settings` edits `settings.json`.

Every command takes `--json`, `--url <url>`, and `--timeout <ms>`. With [tenants](/docs/cms/configure#tenants), every command except `tenants`, `infer`, and `check --dir` also takes `--tenant <id>`, which runs it on the content of that tenant. Without it, the app uses the tenant of the request. Without `--url`, it finds this project's dev server through `.vitehub/dev-server.json` or `VITEHUB_DEV_SERVER_URL` (see [Run any operation](/docs/cli/inspect#run-any-operation)). Errors go to stderr. With `--json`, they go to stdout as `{ "error": { "code", "message", "details"? } }`. Failed commands exit with status 1.

## Move published Content

Run the same app code and collection schemas on both servers. Copy static assets with the code. For a starter with sample data, remove the `seed` option and its import in `server/content.ts` before the new server starts. If it already created examples, use a fresh destination or review and remove only the examples in Console. Keep real edits.

For a deployed server that uses Console membership, [link the app](/docs/cli/project#link-the-app-in-the-console) and run `pnpm vitehub login`. Use the exact linked URL with `--url`. Both the Console and the app must support [CLI forwarding](/docs/console/signed-requests). Choose the right team with `VITEHUB_CONSOLE_TEAM` if needed.

Run the commands in a shell without `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`. A configured private key takes precedence and signs as the CLI. A missing link or unavailable forwarding also sends the request directly to the app. A direct request carries no member identity, so a member-only Content policy refuses it.

Run these commands from the source project. The first command reads the local dev server. The next one checks the destination without writing. Review the counts, then add `--yes` to copy and publish.

```bash [Terminal]
pnpm vitehub content export site.json --media default:covers/
pnpm vitehub content load site.json --url https://app.example.com --media default:covers/
pnpm vitehub content load site.json --url https://app.example.com --media default:covers/ --yes
```

Omit `--media` if no documents reference Blob files. Repeat it on each command for each public file or folder you allow. Use `default:cover.png` for one file or `default:covers/` for a folder. Only top-level `image()` and `file()` fields select files. A body link, component prop or static path stays as text. Use a public folder dedicated to these files. Each file must fit the 8 MiB limit of the Blob operations.

The export reads one published revision. It excludes drafts, history, schedules and Sources. It refuses invalid published documents, localized collections and existing output files. Blob reads happen separately, so pause media edits during the transfer. Keep the archive private. Its SHA-256 checksum detects accidental changes. Only load archives you trust.

Both servers must grant access to read all collections and referenced Blob stores. The destination also needs Content write and publish access and Blob write access. A conflicting file or document stops the check. Each document save and the complete list of publish digests must fit the 1,088 KiB request limit. The CLI checks these sizes before it writes anything. The load copies missing files first and saves drafts before it publishes them together. If interrupted, retry the same command. It skips matching published documents and files, and can publish matching drafts. Unrelated drafts stay private.

## Schema

```bash [Terminal]
pnpm vitehub content schema posts
pnpm vitehub content schema posts --json
```

`schema` prints one line for each field of the collection, with its type, whether it is required, its default, and its description. Then it prints the collection: kind, format, paths, page URL pattern, title field, default sort, and locales. It reads the collection from the running app, so it works with `--url` on a deployed app. It needs `read-draft` access to the collection and, for a singleton, to its document.

```txt [Output]
title        string    required
date         string    required
category     string    optional, default "story"
tags         string[]  optional, default []
featured     boolean   optional, default false
summary      string    optional

posts  documents  markdown
  Path: posts/**/*.md
  URL: /blog/:id
  Title field: title
```

A [reference](/docs/content/configure#references) field ends with `references <collection>`. `--json` prints `{ name, label, kind, format, path, paths, titleField?, sort?, url?, locales?, fields, schema, components? }`, and a reference field has `references`. For Markdown, `components` lists the registered [component tags, props and defaults](/docs/cms/markdown-components). `fields` is the list shown above, and `schema` is the JSON Schema of the frontmatter. Agents call the same data with the `content.schema` operation.

## List and show

```txt [Output]
draft      broken   (1 issue)
changed    hello    Hello world
published  launch   Launch day
```

`list` reads the `draft` ref (the branch that holds drafts). Pass `--ref published` for published documents. Each line shows the [state](/docs/content/server-api#status), the id, the [title field](/docs/content/configure#define-collections) value, and the draft's field issue count. A singleton shows its label. `--search <text>` matches the search fields. `--limit` defaults to 50, maximum 100. Stderr prints the `--cursor` value for the next page.

`get` prints the stored file as written, with frontmatter, so it works even when fields no longer validate. It reads `draft` unless you pass `--ref published`. Field issues go to stderr:

```txt [Output]
posts/broken has 1 field issue on draft:
  title: Too small: expected string to have >=1 characters
```

`--json` prints `{ collection, id, path, ref, text, digest, issues?, status, references?, usedIn? }`. Pass the `digest` to `edit --if-digest`. `references` lists the documents that this document [references](/docs/content/configure#references), each with `missing`. `usedIn` lists the documents that reference this one. Both read the same ref as `get`.

## Edit

```bash [Terminal]
pnpm vitehub content edit posts hello
pnpm vitehub content edit posts hello --file ./hello.md --message "Fix the title"
cat settings.json | pnpm vitehub content edit settings --file -
```

Without `--file`, `edit` opens the draft in `$VISUAL` or `$EDITOR` (else `vi`). A new document starts from a template with every field. When you close the editor, it saves the file to `draft` with [`save()`](/docs/content/server-api#save-and-remove), unless the file did not change.

The save pins the draft digest you opened. If someone saves the document while you edit, nothing is saved. The command keeps your edit in a file and names it:

```txt [Output]
Nothing was saved. posts/hello changed after you opened it (draft is now 7be5d20c13fa).
Your edit is kept in /tmp/vitehub-content-x1/hello.md. Save it with `vitehub content edit posts hello --file /tmp/vitehub-content-x1/hello.md`.
```

`--file <path>` saves a file without an editor. `--file -` reads standard input. It overwrites the draft unless you pass `--if-digest <digest>`. Without an interactive terminal, `edit` needs `--file`.

Drafts accept unfinished fields. The command saves them and prints each [issue](/docs/content/configure#drafts-in-progress). `publish` and `schedule` refuse the document until you fix it:

```txt [Output]
Saved posts/hello to the draft as 82f83f5e822e.
The draft has 1 field issue. Publishing refuses it until they are fixed:
  title: Too small: expected string to have >=1 characters
```

### Edit leases

`edit` honours [edit leases](/docs/content/editing-together#writes-and-leases) (a lock that says who is editing). While another session, such as a Console tab or a live room, holds the lease, nothing is saved:

```txt [Output]
Nothing was saved. Ana holds the edit lease since 2026-10-15T09:12:03.000Z on posts/hello.
Wait until they finish, or pass --override-lease to write anyway.
```

With `--json`, the error is `CONTENT_LEASE_HELD` with `details.holder`. `--override-lease` saves with `lease: 'override'`. `rm` and `restore` honour leases too.

## Delete and restore

```bash [Terminal]
pnpm vitehub content delete posts hello
pnpm vitehub content revisions posts hello
pnpm vitehub content restore posts hello --revision 01JB8Z7Q4M3T5V2X9K6N8P1R0S
```

`rm` reads the draft, asks `Delete? [y/N]`, and deletes it pinned to the digest it read. If someone saves in between, nothing is deleted. `--yes` skips the prompt and is required without a terminal. The document stays on the site until you publish. `status` shows it as `deleted`, and `publish` lists it as a `delete`.

`restore` saves the `--revision` version as the draft and publishes nothing. It also brings back a deleted draft. Like `edit`, it fails if the draft changed after the read. Get revision ids from `vitehub content revisions`, with `--ref published` for a published version.

### The trash

`delete` also records the document in the trash, and the record stays after the deletion is published. `trash` lists the records, and `restore` without `--revision` saves the last version of one as the draft:

```bash [Terminal]
pnpm vitehub content trash
pnpm vitehub content restore posts hello
pnpm vitehub content purge posts hello
pnpm vitehub content purge --older-than 30d
```

`purge` drops the record, so `restore` without `--revision` then answers `CONTENT_NOT_IN_TRASH`. The revisions keep the text. It needs the permission to publish the document. With the GitHub store, which keeps no trash, `trash` and `purge` fail with `CONTENT_TRASH_UNSUPPORTED`.

## Base documents in a tenant

In a collection with [`tenants: 'override'`](/docs/cms/configure#base-documents-in-every-tenant), the commands act on the `--tenant` tenant, or on the tenant that the request resolves to, or on the base content when there is none.

```bash [Terminal]
pnpm vitehub content status pages
pnpm vitehub content rebase pages about
pnpm vitehub content revert pages about
```

`status` and `list` note `base`, `override`, or `own` for each document, `hidden` for a base document the tenant hides, and `base changed` when the base changed since the tenant's change started. `delete` on a base document hides it for the tenant and asks `Delete? [y/N]` after `Hide pages/about for this tenant on the draft.` `revert` drops the tenant's change or hide, so the draft shows the base document. `rebase` merges the base changes into the tenant's change. When both changed the same field or words, it prints them, saves nothing, and exits 1; `--json` prints the `conflicts`. Both fail if the draft changed after the read.

## Rename

```bash [Terminal]
pnpm vitehub content rename posts old-id new-id
pnpm vitehub content status posts
```

`rename` reads the draft and moves the document to the new id in one draft revision, pinned to the digest it read. In a collection with [locales](/docs/content/configure#locales), it moves every locale. The site keeps the old URL until you publish. `status` shows the move, and `publish` shows a rename for each locale when you select both ids:

```txt [Output]
rename  posts/old-id to posts/new-id
```

It fails with [`CONTENT_RENAME_TARGET_EXISTS`](/docs/content/diagnostics/content_rename_target_exists) when the draft has the new id, and with [`CONTENT_RENAME_SCHEDULED`](/docs/content/diagnostics/content_rename_scheduled) while a schedule for the old id is pending: run `vitehub content unschedule` first. `revisions` of the new id also lists the revisions of the old id.

## Status

```txt [Output]
published  posts/2026/kept
changed    posts/hello  (scheduled 2026-10-20T07:00:00.000Z)
draft      posts/new  (2 issues)
deleted    posts/old
```

Each line is a [`status()` state](/docs/content/server-api#status), `collection/id`, the draft's field issue count, and its schedule. `--json` prints `{ "documents": [{ "collection", "id", "state", "draft", "published", "issues"?, "schedule"? }] }`, where `draft` and `published` are the digests on each ref, or `null`. A document on neither ref fails with `CONTENT_NOT_FOUND`.

A [reference](/docs/content/configure#references) to a document that does not exist on the draft is a warning, not a field issue. `status` prints one line for each, and `--json` adds `warnings: [{ collection, id, field, target: { collection, id } }]`:

```txt [Output]
warning  posts/hello  author: authors/grace does not exist on draft
```

## Diff

```txt [Output]
--- published/posts/hello.md
+++ draft/posts/hello.md
@@ -1,5 +1,5 @@
 ---
-title: Hello
+title: Hello again
 ---

 Hi.
```

The diff compares stored files, so it shows frontmatter keys without a field and works for invalid documents. An unpublished document diffs from `/dev/null`, a deleted one to `/dev/null`. When both sides match, stdout is empty and stderr says so. `--json` adds `path`, `state`, both raw texts with digests, and the `diff` string.

## Share

```txt [Output]
https://example.com/_vitehub/site?kind=preview&section=content&collection=posts&id=blog%2Fhello
```

`share` prints a link to the draft of one document: the `/_vitehub/site` route of the app with `kind=preview` and the document. The link holds no token, and it works for a published, unpublished, or moved page. A recipient who is signed in to the Console goes to the draft on its page with no Console page in between, and must have draft read access. See [Draft and Published on the page](/docs/content/preview#draft-and-published-on-the-page). The command needs the same `read-draft` access as the other draft reads, and `--json` prints `{ "url" }`.

The document must exist on the draft, and its collection must have a page `url`. The link uses the request origin and app base path, or `seo.site` when there is no request. If the app URL cannot be built, the command fails with [`CONTENT_PAGE_URL_MISSING`](/docs/content/diagnostics/content_page_url_missing). A missing or deleted document fails with `CONTENT_NOT_FOUND`.

## Revisions

`revisions` reads `draft`. Pass `--ref published` for publishes. Each line shows the revision id, time, Content action, and message. `--limit` defaults to 20, maximum 100. When more may exist, stderr prints the `--cursor` for the next page. Pass a revision id to [`get()` or `restore()`](/docs/content/server-api#revisions) to read or restore it. CLI revisions have `metadata.source: 'cli'`.

## Publish

```bash [Terminal]
pnpm vitehub content publish --dry-run
pnpm vitehub content publish --collection posts --id hello --id 2026/launch --message "Ship launch posts"
pnpm vitehub content publish --collection settings
pnpm vitehub content publish --yes --json
```

```txt [Output]
Publish 2 documents:
  add     posts/hello        4f1c2a9be07d
  update  posts/2026/launch  9a03d1c4e8b2
Publish? [y/N] y
Published 2 documents in revision 3f1c…:
  add     posts/hello
  update  posts/2026/launch
```

Without `--collection`, `publish` publishes every collection and singleton. `--id` picks documents of `--collection` and is repeatable. The command lists each change with the first 12 characters of its draft digest (`deleted` for a deletion), asks you to confirm, then calls [`content.publish({ expect })`](/docs/content/server-api#publish-what-was-reviewed) with those digests. Without an interactive terminal, it fails with `CONTENT_PUBLISH_UNCONFIRMED` unless you pass `--yes`. `--dry-run` only lists changes. `--json` prints `{ "dryRun", "revision", "documents" }`. In a dry run, each document has its full draft `digest` and `issues` count. When a deleted document is still [referenced](/docs/content/configure#references) on the draft, the line ends with `(still used by posts/hello)`, and `--json` adds `usedIn` to the document.

`publish` includes translations of the selected ids. To publish a rename with `--id`, pass both the old and new ids. If you select only one, the plan shows an add or a deletion. `schedule` still includes only the source locale.

`publish` publishes exactly the drafts it listed, also with `--yes`. If a draft changes in between, nothing is published and the command exits with status 1:

```txt [Output]
Nothing was published. 1 draft changed after you confirmed:
  posts/hello  draft is now 7be5d20c13fa (you confirmed 4f1c2a9be07d)
Review them with `vitehub content diff <collection> <id>`, then run the publish again.
```

With `--json`, the error is `WORKSPACE_CONFLICT`, and `details.documents` lists `{ collection, id, expected, actual }` per changed draft. When nothing differs from `published`, it exits with status 0 and makes no revision.

One draft with field issues fails the whole publish, so the command does not ask. It names each issue:

```txt [Output]
Nothing was published. 1 draft has invalid fields:
  posts/broken
    title: Too small: expected string to have >=1 characters
Fix them with `vitehub content edit <collection> <id>`, then run the command again.
```

With `--json`, the error is `CONTENT_INVALID` and `details.documents` lists `{ collection, id, path, issues }`.

The operations call `content.can()` with the user of the call: the person that the Console signed, or no user for the CLI. One exception: under `vite dev` without signed calls (the default `local` access, or `console: { auth: false }`), the CLI has no user and skips the policy. This applies only to a dev server, which serves only loopback requests (`localhost`, `127.0.0.1`, `[::1]`). A deployed app always applies `authorize`. Publishing does not check edit leases, because it does not change drafts.

## Schedule

```bash [Terminal]
pnpm vitehub content schedule --collection posts --id hello --at 2026-10-20T09:00:00+02:00
pnpm vitehub content scheduled
pnpm vitehub content unschedule 3b9c6a1e-5f2d-4c8a-9e7b-1d2f3a4b5c6d
```

`schedule` picks and lists drafts like `publish`, asks you to confirm, and calls [`content.schedule({ at, expect })`](/docs/content/scheduling) with the listed digests. `--at` takes a future ISO timestamp with a time zone. A Schedule Definition that calls `content.publishDue()` publishes at that time. If a draft is saved after scheduling, the run fails and publishes nothing.

```txt [Output]
pending  2026-10-20T07:00:00.000Z  3b9c6a1e-5f2d-4c8a-9e7b-1d2f3a4b5c6d  posts/hello
failed   2026-10-18T07:00:00.000Z  8e7d6c5b-4a39-4281-b7c6-d5e4f3a2b1c0  posts/launch
  WORKSPACE_CONFLICT: Content changed on the draft after it was reviewed, so publish() published nothing:
```

`scheduled` lists [pending, overdue, and failed](/docs/content/scheduling#statuses) schedules, earliest first. Filter by collection, document, or `--status`. `unschedule` cancels a pending schedule or dismisses a failed one. For a schedule that already ran, it fails with `CONTENT_NOT_FOUND`.

## Sitemap

```bash [Terminal]
pnpm vitehub content sitemap
pnpm vitehub content sitemap --xml --site https://example.com
```

`sitemap` prints the URL and last change time of each published, indexable document in a collection with a [`url`](/docs/content/seo#document-urls). `--xml` prints the `/sitemap.xml` XML. `--site` sets the origin. It defaults to `defineContent({ seo: { site } })`, else URLs are paths.

## GitHub Source heads

::copy-prompt
Check why the GitHub Content Source in this app is not advancing with `vitehub content head`, then fix the reported issue and run `vitehub content advance`. Follow https://vitehub.dev/docs/content/cli#github-source-heads
::

A `github()` Source with a GitHub token and a KV store serves one validated commit, the head. These commands call [`content.sources`](https://github.com/vite-hub/vitehub/tree/main/packages/content#live-github-sources) in the app, so they read and move the same head as the app.

```bash [Terminal]
pnpm vitehub content head
pnpm vitehub content advance docs
pnpm vitehub content pin 9d1c4e2a7b3f5c8d0e6a1b4f7c2d9e3a5b8f0c1d docs
pnpm vitehub content unpin docs
```

```txt [Output]
docs stays on 978e88bf21f94b93237cfa6e11b6e1277758dc61.
docs
  Head:      978e88bf21f94b93237cfa6e11b6e1277758dc61 on main, moved 2026-11-11T12:38:12.512Z
  Checked:   2026-11-11T12:38:12.525Z
  Rejected:  062822c8aa1dc2530d98426a6e9f40b856f75579 at 2026-11-11T12:38:12.525Z
  CONTENT_R0019: Commit 062822c8aa1dc2530d98426a6e9f40b856f75579 of Content source "docs" failed validation, so Content keeps commit 978e88bf21f94b93237cfa6e11b6e1277758dc61: broken.md: unexpected end of the stream within a flow collection (1:17)
  Fix: Fix the document in the repository and push a new commit, then run `vitehub content advance` or call `content.sources.advance()`. `vitehub content head` and `content.sources.head()` show the rejected commit and the reason.
```

`head` without a name shows every `github()` Source. The others take the Source name, and need it only when the app has more than one `github()` Source. Each head shows the commit, the branch, the pin, the last branch check, the rejected commit, and the last [push webhook](https://github.com/vite-hub/vitehub/tree/main/packages/content#github-push-webhook) delivery. When the head does not follow the branch, it shows the diagnostic and its fix:

| Code | Why |
| --- | --- |
| [`CONTENT_R0020`](/docs/content/diagnostics/content_r0020) | The Source has no GitHub token, so it has no head. |
| [`CONTENT_R0021`](/docs/content/diagnostics/content_r0021) | The app has no KV store, so the Source has no head. |
| [`CONTENT_R0019`](/docs/content/diagnostics/content_r0019) | The newest commit has a document that does not parse. The head stays on the last valid commit. |
| [`CONTENT_R0035`](/docs/content/diagnostics/content_r0035) | GitHub answered 403 or 429 to the branch lookup, as it does when the rate limit is hit. The head did not move. This server instance shows it until a lookup succeeds. |

`advance` and `unpin` exit with status 1 when the head is held back, so a CI step fails on a broken push. A pinned head does not move and exits with status 0. `pin` needs the full 40-character SHA and checks that every document of the commit parses. `--json` prints the [`ContentSourceHead`](https://github.com/vite-hub/vitehub/tree/main/packages/content#live-github-sources), with the diagnostic in `diagnostic: { code, message, fix, docs }`. `head --json` prints `{ "heads": [...] }`.

`head` needs the `content` section of the Console access, read-only is enough. `advance`, `pin`, and `unpin` need the whole section. `defineContent({ authorize })` does not apply, because Sources are read-only and public.

## Pull request previews

`previews comment` prints a Markdown comment with the [preview link](/docs/content/preview#branch-commit-and-pull-request-previews) of each page that a pull request adds or changes. It needs `previews: true` in `server/content.ts`.

```bash [Terminal]
pnpm vitehub content previews comment --pr 12 --url https://docs.example.com
```

```md [Output]
<!-- vitehub-content-previews -->
**Preview** of commit `9d1c4e2`

- [/docs/kv](https://docs.example.com/pr/12/docs/kv?vitehub-content-token=v1.1794407400.WyJkb2NzIiwicHIvMTIiXQ.…)
- [/docs/queue](https://docs.example.com/pr/12/docs/queue?vitehub-content-token=v1.1794407400.WyJkb2NzIiwicHIvMTIiXQ.…)

The pull request is private, so each link has a signed token. Anyone with a link can open the preview until 2026-11-11T14:30:00.000Z. Run `vitehub content previews comment --pr 12` again for new links.
```

A pull request from the same repository gets plain links and no note. A private one, such as a CMS publish, gets links with a token that works for one hour, or `--max-age` seconds up to 86400. A fork pull request without the `preview:enabled` label gets plain links that open after a maintainer adds the label. `--site` sets the origin of the links; without it, they use `seo.site`, else they are paths.

`--post` creates the comment on the pull request, or updates the comment that starts with `<!-- vitehub-content-previews -->`, so each run keeps one comment. It uses `VITEHUB_GITHUB_TOKEN` from the environment of the command, which must be able to write pull request comments. Without it, the command fails with [`CONTENT_R0077`](/docs/content/diagnostics/content_r0077). The command signs links, so it needs the whole `content` section of the Console access. To post from CI, see [Comment preview links from GitHub Actions](/docs/content/preview#comment-preview-links-from-github-actions).

## Infer fields

```bash [Terminal]
pnpm vitehub content infer 'posts/**/*.md'
```

```txt [Output]
documents({
  path: "posts/**/*.md",
  titleField: "title",
  fields: {
    date: z.coerce.date(),
    tags: z.array(z.string()).optional(),
    title: z.string(),
    views: z.number().optional(),
  },
})
```

`infer` reads the frontmatter of Markdown files, or the fields of JSON and YAML files, that match a glob relative to the working folder. It uses the same glob rules as `documents()`: `*`, `**`, and `?`, with one extension. With `@vite-hub/content` installed, it needs no project config, running app, or collection. It writes no file. Paste the block into `defineContent({ collections })`. A glob that matches no file fails with [`CONTENT_INFER_NO_MATCH`](/docs/content/diagnostics/content_infer_no_match).

A field takes the most common non-null type. A key that some files lack is `.optional()`. An explicit `null` makes a field `.nullable()`, or `z.null()` if all its values are null. Empty lists do not count as evidence for a list of strings. `titleField` is set when a string `title`, `name`, `label`, or `heading` key exists. On stderr, the command names each field whose files disagree on a type, and each file that does not parse. `--json` prints the fields, the `block`, the files for each conflicting type, and the skipped files.

## Import a folder

```bash [Terminal]
pnpm vitehub content import posts ./posts --dry-run
pnpm vitehub content import posts ./posts
```

```txt [Output]
  new       guide/setup
  new       hello
  new       draft  1 field issue
      title: Too small: expected string to have >=1 characters

Saved 3 drafts of posts, 0 unchanged, 0 failed.
```

`import` saves each Markdown, JSON, or YAML file of the folder, below sub folders too, as a draft of the collection, through the same operation as `edit --file`. The id is the path of the file below the folder, without the extension, so `./posts/guide/setup.md` becomes `guide/setup`. A file with field issues is still saved as a draft, and its line lists the issues, because publishing refuses it until you fix them. A file whose content equals the stored draft is skipped, so a second run changes nothing.

`--dry-run` lists what would be saved and reports files that cannot be read or parsed. It writes nothing. `--publish` publishes the saved drafts in one revision when the import succeeds. With `publish: 'pr'`, it opens a pull request and the drafts go live when it merges. The command exits 1 if it cannot find the collection or read the folder, if a file fails to import, or if publishing fails. `--json` prints each file with its outcome and issues, and includes the pull request number and URL when publishing opens one. To import files from a repository for good, follow [Import existing Markdown](/docs/cms/configure#import-existing-markdown).

## Check

```bash [Terminal]
pnpm vitehub content check
pnpm vitehub content check docs --sha 9d1c4e2a7b3f5c8d0e6a1b4f7c2d9e3a5b8f0c1d
pnpm vitehub content check --ref draft
pnpm vitehub content check --dir content --site https://acme.dev --ignore "/learn" --title-template "%s · Acme"
```

```txt [Output]
docs/kv/configure.md:41  error  CONTENT_R0062  /docs/kv/configure links to /docs/kv/drivers, which is no page of Source "docs". Fix the link, or add the path to `check.ignoreLinks` when another route serves it.
docs/kv/index.md:2  warning  CONTENT_R0065  /docs/kv has a title of 2 characters, "KV". Keep it between 10 and 60, with `seo.title` when the heading must stay.
posts/launch.md:3  error  CONTENT_DOCUMENT_FIELDS_INVALID  date: Invalid input: expected date, received string
posts/hello.md:4  warning  CONTENT_REFERENCE_MISSING  author: no authors document has the id "ghost". Create it, or change the reference.

357 pages in docs, 24 documents in posts on published, 3 documents in authors on published: 2 errors, 2 warnings.
```

`check` reads the parsed documents, not built HTML, and makes no network calls. A `github()` Source is checked at `--sha`, or at the latest commit of its branch. The head does not move. `advance` runs the same error rules before it moves a head.

Without a Source name, `check` also reads each collection of `defineContent({ collections })` on `published` and validates every document against the `fields` of its collection. `--ref draft` checks the drafts instead. A document that does not validate is an error, so a change of `fields` that breaks published documents fails the check. A `reference()` value whose target does not exist is a warning: the document stays valid. The path of a collection finding is the Workspace path of the file.

On the [GitHub store](/docs/cms/configure#github-store), when the app has no `github()` Source, `--sha` checks the collections at one commit. A CI step can then fail on a content pull request before it merges:

```bash [Terminal]
pnpm vitehub content check --sha "$GITHUB_SHA" --url https://acme.dev
```

Links can target pages and headings in any configured Source. A check of one Source and a head change use the published heads of the other Sources, or their branch commits when no head exists. A check of all Sources uses their checked commits. Pages removed from a checked commit cannot resolve against its previous head.

| Code | Severity | Finds |
| --- | --- | --- |
| [`CONTENT_R0060`](/docs/content/diagnostics/content_r0060) | error | A document that does not parse. |
| [`CONTENT_R0061`](/docs/content/diagnostics/content_r0061) | error | Frontmatter that does not match the Source `schema`. |
| [`CONTENT_R0062`](/docs/content/diagnostics/content_r0062) | error | A link to a missing page below a first path segment that holds pages, such as `/docs/kvv`. |
| [`CONTENT_R0063`](/docs/content/diagnostics/content_r0063) | warning | A link to a path that no page serves, such as `/learn`. Another route may serve it. |
| [`CONTENT_R0064`](/docs/content/diagnostics/content_r0064) | warning | A link to a heading that the target page does not have. |
| [`CONTENT_R0065`](/docs/content/diagnostics/content_r0065) | warning | No title, or a title outside 10 to 60 characters. |
| [`CONTENT_R0066`](/docs/content/diagnostics/content_r0066) | warning | No description, or one outside 70 to 160 characters. |
| [`CONTENT_R0067`](/docs/content/diagnostics/content_r0067) | warning | Pages with the same title or description. |
| [`CONTENT_R0068`](/docs/content/diagnostics/content_r0068) | warning | A heading that skips a level. |
| [`CONTENT_DOCUMENT_FIELDS_INVALID`](/docs/content/diagnostics/content_document_fields_invalid) | error | A collection document that does not match the `fields` of its collection. |
| [`CONTENT_REFERENCE_MISSING`](/docs/content/diagnostics/content_reference_missing) | warning | A `reference()` value whose target document does not exist. |

Warnings do not hold a head back. Errors do, and `check` exits with status 1 on them. Against the app, the options come from [`defineContent({ check })`](https://github.com/vite-hub/vitehub/tree/main/packages/content#check-documents). With `--dir`, `check` needs no app, so a CI step can run it on a content pull request. It parses the folder as one Source with the default Content Markdown, and these options replace the app config:

| Option | Use it for |
| --- | --- |
| `--page-url <pattern>` | The page URL of each document, such as `/blog/:id`. Defaults to the document path. |
| `--schema <file>` | A JSON Schema file that the frontmatter must match. |
| `--site <url>` | The site origin. Absolute links to it are checked too. |
| `--ignore <path>` | A link target that another route serves: a path or a glob such as `/docs/*/diagnostics/**`. Repeatable. |
| `--title-template <pattern>` | The `<title>` pattern, such as `%s · Acme`, for the title length rule. |

`--json` prints `{ ok, errors, warnings, sources, collections, findings }`. Each finding has `source`, `path`, `url`, `line`, `rule`, `code`, `severity`, and `message`. A finding of a collection document also has `collection`, and its `source` is the collection name. `check` against the app needs `content:read`.

## How it reaches storage

`vitehub content` sends each `content.*` call to `POST /_vitehub/rpc/<operation>`, the same route the Console uses. The app plugin `@vite-hub/content` contributes the `content.*` operations. The Console editor, the CLI, and agents run the same code. See [Operations](/docs/console/operations).

`vitehub inspect definitions --kind content` lists the Content file without starting a server.
