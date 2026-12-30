import { defineDiagnostics } from "nostics"

export const contentErrorDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/content/diagnostics",
  codes: {
    CONTENT_FORBIDDEN: {
      why: ({ action, target }: { action?: "edit" | "publish" | "read drafts of", target?: "collection" | "document" }) => action === undefined
        ? "An Agent may not take over a document that a person is editing."
        : `You cannot ${action} this ${target}.`,
      fix: "Ask for access, or allow the action in `defineContent({ authorize })`. Without `authorize`, nobody can use Content outside `vite dev`. An Agent waits until the person who edits a document finishes, unless the app allows it with `operations({ overrideLeases: true })`.",
    },
    CONTENT_SCHEDULE_CANCELLED: {
      why: "Content schedule was cancelled while publishing.",
      fix: "No change is needed. `unschedule()` cancelled the schedule while it published, so the schedule runner skips it.",
    },

    // Published numbered errors.
    CONTENT_R0001: {
      fix: "Use a relative path inside the Content Source root, as a string, without `.` or `..` segments, absolute or drive paths, or a first segment of `.git` or `.vitehub`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0002: {
      fix: "Give each item of the `contentSource()` input that the message names a `content` string or bytes, or `data` that JSON can store.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0003: {
      fix: "Give each item of the `contentSource()` input its own path, so no two items map to the path that the message names.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0004: {
      fix: "Pass an id or path that exists in the collection or Source that the message names on that ref. The `list()` method of the collection shows its ids.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0007: {
      fix: "Use the Blob + Database Store for the Workspace that the message names, because Content collections need its retained history.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0009: {
      fix: "Change the options of `content.publish()` as the message says, for example one `expect` entry `{ collection, id, digest }` for each document and no `collection` or `ids` next to it.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0010: {
      fix: "Set `VITEHUB_CONTENT_KEY` in the Server Env to 32 random bytes as base64 or hex, such as from `openssl rand -base64 32`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0011: {
      fix: "Change the options of `content.schedule()`, or the `--at` option of `vitehub content`, as the message says, for example an ISO `at` time in the future with a time zone.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0012: {
      fix: "Use the Blob + Database Store for the Workspace that the message names, and add `contentSessionsSchema` from `vite-hub/content/database` to its Database.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0013: {
      fix: "Remove the document from the draft with `remove()`, then publish the deletion with `content.publish()`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0014: {
      fix: "Run `vitehub content <command> --help`, then pass the option or argument that the message names with a valid value.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0015: {
      fix: "Start the dev server in this project (`nuxt dev` or `vite dev`), or pass `--url <origin>` of a running or deployed app. `VITEHUB_DEV_SERVER_URL` also names a server.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0016: {
      fix: "Use the Blob + Database Store for the Workspace that the message names, or publish now with `content.publish()`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0017: {
      fix: "Merge or close the open pull request that the message names, then publish again.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0018: {
      fix: "Import `sqlite` from `vite-hub/content/sqlite` in `server/content.ts`, so ViteHub loads SQLite WASM while the Worker starts. Cloudflare Workers compile WebAssembly only at startup.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0019: {
      fix: "Fix the document in the repository and push a new commit, then run `vitehub content advance` or call `content.sources.advance()`; for the rejection reason, use `vitehub content head` or `content.sources.head()`.",
      why: ({ source, sha, reason, head }: { source: string, sha: string, reason: string, head: string | null }) => `[vitehub] Commit ${sha} of Content source ${JSON.stringify(source)} failed validation, so Content keeps ${head ? `commit ${head}` : "no head"}: ${reason}`,
    },
    CONTENT_R0020: {
      fix: "Set `VITEHUB_GITHUB_TOKEN` in the Server Env, or pass `github({ auth })`. Content then serves one validated commit at a time from ViteHub KV.",
      why: ({ source }: { source: string }) => `[vitehub] Content source ${JSON.stringify(source)} reads GitHub without a token, so it has no head commit. Each load reads the latest commit of its branch without validation.`,
    },
    CONTENT_R0021: {
      fix: "Remove `kv: false` from `vitehub()`, or install `@vite-hub/kv`. ViteHub turns KV on when `server/content.ts` imports `github()`. If `server/content.ts` gets its Sources from another file, enable KV yourself. Content keeps the head commit in the `default` KV store.",
      why: ({ source }: { source: string }) => `[vitehub] Content source ${JSON.stringify(source)} has a GitHub token, but the app has no KV store, so it has no head commit. Each load reads the latest commit of its branch without validation.`,
    },
    CONTENT_R0022: {
      fix: "Check the `default` KV store of the app. On Cloudflare, bind a KV namespace as `KV`. On Vercel, set `KV_REST_API_URL` and `KV_REST_API_TOKEN`. `vitehub kv get <key>` reads the head.",
      why: ({ source, key, reason }: { source: string, key: string, reason: string }) => `[vitehub] The KV store failed on ${JSON.stringify(key)} for Content source ${JSON.stringify(source)}: ${reason}. Reads do not fail: they serve the commit that this server already serves, or the latest commit of the branch without validation, and try KV again after 5 seconds.`,
    },
    CONTENT_R0023: {
      fix: "Check the `default` KV store. A host can limit the size of one value: Cloudflare KV takes up to 25 MiB. `content.sources.head()` shows the cache key and how many reads missed.",
      why: ({ source, key, reason }: { source: string, key: string, reason: string }) => `[vitehub] Content could not store ${key} of Content source ${JSON.stringify(source)} in KV: ${reason}`,
    },
    CONTENT_R0024: {
      fix: "Set the webhook secret in GitHub to the value of `VITEHUB_GITHUB_WEBHOOK_SECRET` in the Server Env, and set the content type to `application/json`. GitHub shows the failed delivery under Settings, Webhooks, Recent Deliveries.",
      why: ({ delivery }: { delivery: string | null }) => `[vitehub] The GitHub webhook delivery ${delivery ?? "without an id"} has no valid X-Hub-Signature-256 signature, so Content ignored it.`,
    },
    CONTENT_R0025: {
      fix: "Point the webhook at the app whose `server/content.ts` reads this repository with `github({ repo })`, or remove the webhook from the repository.",
      why: ({ repo, heads }: { repo: string, heads: string }) => `[vitehub] Content received a GitHub push for ${repo}, but no github() Source reads that repository. Sources with a head: ${heads}.`,
    },
    CONTENT_R0026: {
      fix: "Set `VITEHUB_GITHUB_WEBHOOK_SECRET` in the Server Env to the secret of the GitHub webhook. Without it, the head of each `github()` Source moves at most once per hour.",
      why: () => "[vitehub] The Content GitHub webhook route answers 404, because the Server Env has no VITEHUB_GITHUB_WEBHOOK_SECRET.",
    },
    CONTENT_R0027: {
      fix: "Pass a full 40-character commit SHA, `pr/<number>` such as `pr/12`, or a branch name with letters, digits, and `. _ - /`, up to 200 characters.",
      why: ({ ref, reason }: { ref: string, reason: string }) => `[vitehub] content.sources.at() cannot open ref ${JSON.stringify(ref)}: ${reason}.`,
    },
    CONTENT_R0028: {
      fix: "Check the ref on GitHub. A branch must match its full name, and a SHA must be a full commit SHA. A private repository needs `VITEHUB_GITHUB_TOKEN` with read access.",
      why: ({ source, ref }: { source: string, ref: string }) => `[vitehub] The repository of Content source ${JSON.stringify(source)} has no ref ${JSON.stringify(ref)}.`,
    },
    CONTENT_R0029: {
      fix: "Set `VITEHUB_GITHUB_TOKEN` in the Server Env for a higher GitHub rate limit, then try again. `content.sources.at()` holds each branch and pull request lookup for 30 seconds.",
      why: ({ source, ref, reason }: { source: string, ref: string, reason: string }) => `[vitehub] Content could not look up ref ${JSON.stringify(ref)} of Content source ${JSON.stringify(source)} on GitHub: ${reason}`,
    },
    CONTENT_R0030: {
      fix: "Fix the document on the branch or pull request and push a new commit. The next `content.sources.at()` call after 30 seconds reads the new commit.",
      why: ({ source, ref, sha, reason }: { source: string, ref: string, sha: string, reason: string }) => `[vitehub] Commit ${sha} of ref ${JSON.stringify(ref)} in Content source ${JSON.stringify(source)} failed validation: ${reason}`,
    },
    CONTENT_R0031: {
      fix: "A ref renders publicly when the published branch contains its commit, or when it is the head of an open or merged pull request from the same repository, or from a fork with the `preview:enabled` label. Other refs need the preview cookie of `content.preview.enable()` or a link from `content.sources.sign()`.",
      why: ({ source, ref, reason }: { source: string, ref: string, reason: string }) => `[vitehub] Content source ${JSON.stringify(source)} does not serve ref ${JSON.stringify(ref)} to this request: ${reason}.`,
    },
    CONTENT_R0032: {
      fix: "Set `VITEHUB_GITHUB_TOKEN` in the Server Env for a higher GitHub rate limit, then try again. `content.sources.allow()` holds each decision for 10 minutes.",
      why: ({ source, ref, reason }: { source: string, ref: string, reason: string }) => `[vitehub] Content could not check on GitHub whether ref ${JSON.stringify(ref)} of Content source ${JSON.stringify(source)} is public: ${reason}`,
    },
    CONTENT_R0035: {
      fix: "Wait until the GitHub rate limit resets, then run `vitehub content advance`. Check that the token in `VITEHUB_GITHUB_TOKEN` or `github({ auth })` can read the repository: GitHub also answers 403 when it cannot.",
      why: ({ source, head }: { source: string, head: string | null }) => `[vitehub] GitHub refused the branch lookup of Content source ${JSON.stringify(source)} with 403 or 429, as it does when the rate limit is hit, so Content keeps ${head ? `commit ${head}` : "no head"}.`,
    },
    CONTENT_R0040: {
      fix: "Set `VITEHUB_GITHUB_TOKEN` in the Server Env, or pass `github({ auth })`. Content then reads the commits of each page from GitHub and caches them per head commit.",
      why: ({ source }: { source: string }) => `[vitehub] content.history() returned no entries for Content source ${JSON.stringify(source)} because it reads GitHub without a token.`,
    },
    CONTENT_R0045: {
      fix: "Set `previews: true` with one `github()` Source in `sources`, or name the Source with `previews: { source: \"docs\" }`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0060: {
      fix: "Fix the file that the message names so it parses. Run `vitehub content check` to check for more parse errors.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0061: {
      fix: "Change the frontmatter field that the finding names so it matches the schema, or change the schema.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0062: {
      fix: "Fix the link. When another route serves the path, add it to `defineContent({ check: { ignoreLinks } })` or pass `--ignore` to `vitehub content check`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0063: {
      fix: "When another route of the app serves the path, add it to `defineContent({ check: { ignoreLinks } })` or pass `--ignore` to `vitehub content check`. Otherwise fix the link.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0064: {
      fix: "Link to the id of an existing heading. Content makes the id from the heading text, such as `#configure-the-store`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0065: {
      fix: "Set `title` in the frontmatter, between 10 and 60 characters with the site's title pattern. Use `seo.title` when the heading must stay.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0066: {
      fix: "Set `description` in the frontmatter, between 70 and 160 characters.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0067: {
      fix: "Give each page its own title and description, or its own `seo.title` and `seo.description`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0068: {
      fix: "Go down one heading level at a time. The page title counts as the `h1`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0069: {
      fix: "Name a Source from `defineContent({ sources })`, pass `sha` only for a `github()` Source or for collections on the GitHub store, and check that GitHub can serve the commit. In local mode, pass a folder that exists.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0070: {
      fix: "Pass a page path such as `/blog/hello` to `content.page()`, and a whole `offset` of 0 or more and a `limit` from 1 to 1000 to `content.pages()`.",
      why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
    },
    CONTENT_R0075: {
      fix: "Check the pull request number on GitHub. A private repository needs `VITEHUB_GITHUB_TOKEN` with read access to pull requests.",
      why: ({ source, pull, reason }: { source: string, pull: number, reason: string }) => `[vitehub] Content source ${JSON.stringify(source)} has no preview links for pull request #${pull}: ${reason}.`,
    },
    CONTENT_R0076: {
      fix: "Set `VITEHUB_CONTENT_KEY` to 32 random bytes as base64 or hex, such as from `openssl rand -base64 32`. The pull request is open; `vitehub content previews comment --pr <number>` prints its links later.",
      why: ({ pull, reason }: { pull: number, reason: string }) => `[vitehub] Content opened pull request #${pull} but returned no preview links: ${reason}`,
    },
    CONTENT_R0077: {
      fix: "Set `VITEHUB_GITHUB_TOKEN` to a token that can write pull request comments, such as `${{ secrets.GITHUB_TOKEN }}` in a GitHub Action with `pull-requests: write`. Without --post, the command only prints the comment.",
      why: () => "[vitehub] `vitehub content previews comment --post` needs VITEHUB_GITHUB_TOKEN.",
    },
    CONTENT_R0078: {
      fix: "Check that the token in `VITEHUB_GITHUB_TOKEN` can write issues and pull requests of the repository, and that the pull request exists.",
      why: ({ repo, pull, status, action }: { repo: string, pull: number, status: number, action: string }) => `[vitehub] GitHub answered ${status} when Content tried to ${action} the preview comment of ${repo}#${pull}.`,
    },
    CONTENT_R0079: {
      fix: "Set `previews: true` in `defineContent()`, with one `github()` Source, so the app serves `/pr/<number>/<path>`.",
      why: () => "[vitehub] content.sources.previewLinks() needs defineContent({ previews: true }): without it, the app serves no /pr/<number> URLs.",
    },
    // Named errors. Keep these codes in alphabetical order.
    CONTENT_ACCESS_INVALID: {
      fix: "Set `defineContent({ access: \"public\" })` to serve Content to everyone, or remove `access`.",
      why: ({ access }: { access: unknown }) => `[vitehub] defineContent({ access }) must be "public" when it is set, received ${JSON.stringify(access)}.`,
    },
    CONTENT_AUTHORIZE_INVALID: {
      fix: "Set `defineContent({ authorize })` to `\"console\"` or a function that gets `{ user, action }` and returns true to allow.",
      why: () => "[vitehub] defineContent({ authorize }) must be \"console\" or a function.",
    },
    CONTENT_BASE_REVISION_UNKNOWN: {
      fix: "Use a revision returned by the tenant's head() or list().",
      why: () => "[vitehub] The base revision is missing from published Content history.",
    },
    CONTENT_CACHE_KEY_UNKNOWN: {
      why: ({ key }: { key: string }) => `Unknown content cache key ${JSON.stringify(key)}.`,
      fix: "Pass `content.cache` a key that starts with the name of a Content source and a colon, such as `default:<path>`.",
    },
    CONTENT_CAN_INPUT_INVALID: {
      fix: "Pass `content.can()` `{ action: \"read\" }` without `collection` or `id`, or `{ collection, action, id? }` with `read-draft`, `write`, or `publish`. Set `user` to the Auth user or null, and `actor` to an Agent Actor with an `id`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_COLLECTIONS_UNDEFINED: {
      fix: "Add `collections` to `defineContent()` in `server/content.ts`, with `@vite-hub/cms` installed, or set `workspace` to a Workspace with retained history.",
      why: ({ method }: { method?: string }) => method === undefined ? "[vitehub] This Content runtime has no collections. Add defineContent({ collections })." : `[vitehub] content.preview.${method}() needs document collections. Add defineContent({ collections }).`,
    },
    CONTENT_COLLECTIONS_WORKSPACE_MISSING: {
      fix: "Install `@vite-hub/cms` (or run `vitehub add content`) so collections use the default store, or set `workspace` to the name of a Workspace with retained history.",
      why: ({ workspace }: { workspace: string }) => `[vitehub] defineContent({ collections }) stores in Workspace ${JSON.stringify(workspace)}, which is not registered. The default store comes from @vite-hub/cms. Install it, or set workspace to the name of a Workspace with retained history.`,
    },
    CONTENT_COLLECTION_DEFINITION_INVALID: {
      fix: "Define the collection with `documents()` or `singleton()` from `@vite-hub/content/collections`.",
      why: ({ name }: { name: string }) => `[vitehub] Content collection ${JSON.stringify(name)} must be defined with documents() or singleton() from @vite-hub/content/collections.`,
    },
    CONTENT_COLLECTION_NAME_TAKEN: {
      fix: "Rename the collection in `defineContent({ collections })` or the Source in `defineContent({ sources })`, so no collection has the name of a Source.",
      why: ({ name }: { name: string }) => `[vitehub] Content collection ${JSON.stringify(name)} has the same name as a Content source.`,
    },
    CONTENT_COLLECTION_PATHS_OVERLAP: {
      fix: "Change the `path` globs of the two collections that the message names, so no file matches both.",
      why: ({ name, path, other, otherPath }: { name: string, path: string, other: string, otherPath: string }) => `[vitehub] Content collection paths ${JSON.stringify(name)} (${path}) and ${JSON.stringify(other)} (${otherPath}) overlap.`,
    },
    CONTENT_COLLECTION_UNKNOWN: {
      fix: "Pass the name of a collection from `defineContent({ collections })`, or add the collection there.",
      why: ({ name }: { name: unknown }) => `[vitehub] Unknown Content collection ${JSON.stringify(name)}. Define it in defineContent({ collections }).`,
    },
    CONTENT_DIGEST_INVALID: {
      fix: "Pass `ifDigest` and `ifPublishedDigest` as the `digest` string of an earlier read, or as null.",
      why: ({ option }: { option: "ifDigest" | "ifPublishedDigest" }) => `[vitehub] Content ${option} must be a digest string or null.`,
    },
    CONTENT_DOCUMENTS_COMPONENTS_INVALID: {
      fix: "Set `components` to a record keyed by lowercase Comark tags, such as `{ alert: { kind: \"block\", props: { type: { type: \"string\" } } } }`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENTS_FIELDS_INVALID: {
      fix: "Set `fields` to a record of Standard Schema validators, such as `{ title: z.string() }`, and pass a validator to `optional()`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENTS_FIELD_RESERVED: {
      fix: "Rename the `derivedFrom` field: a collection with `locales` keeps that key for the source of each translation.",
      why: ({ path }: { path: string }) => `[vitehub] documents(${JSON.stringify(path)}) has locales, so derivedFrom is the reserved key where a translation records its source. Rename the field.`,
    },
    CONTENT_DOCUMENTS_LABEL_INVALID: {
      fix: "Set `label` to a non-empty string, or to `{ singular, plural }` for `documents()`, and set `titleField` to the name of one of the fields.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENTS_LOCALES_INVALID: {
      fix: "Set `locales` to a list of different locale tags, such as `['en', 'es']`, and put `{locale}` once in each path as a whole folder before the first wildcard, such as `docs/{locale}/**/*.md`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENTS_OPTIONS_INVALID: {
      fix: "Pass `{ path, fields }` to `documents()` or `singleton()`, with `search` as a list of field names and `editing` as `{ lease?: boolean }`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENTS_PATH_INVALID: {
      fix: "Set the `documents()` path to relative globs with `*`, `**`, or `?` that end in one shared extension, such as `posts/**/*.md`, and the `singleton()` path to one file, such as `settings.json`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENTS_SORT_INVALID: {
      fix: "Set `sort` to `{ field, direction? }`, where `field` is the name of one of the fields and `direction` is `asc` or `desc`, such as `{ field: \"date\", direction: \"desc\" }`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENTS_URL_INVALID: {
      fix: "Set `url` to a pattern that starts with `/` and names only `:id`, `:locale`, and fields, such as `/blog/:id`, or to a function that returns such a path or null. Set `markdown` to a function, and only with `url`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_DOCUMENT_FIELDS_INVALID: {
      fix: "Change the field that the finding names so it matches the `fields` of the collection, or change the `fields`. `vitehub content get <collection> <id>` shows the document.",
      why: "A document of a Content collection does not match the `fields` of its collection, so `published` reads leave it out and `publish()` refuses it.",
    },
    CONTENT_DOCUMENT_ID_INVALID: {
      fix: "Pass a document id as a relative path without an extension, such as `hello` or `2026/hello`.",
      why: ({ id }: { id: unknown }) => `[vitehub] Content document id must be a relative path such as "hello" or "2026/hello", received ${JSON.stringify(id)}.`,
    },
    CONTENT_DOCUMENT_OUTSIDE_COLLECTION: {
      fix: "Pass an id that a `path` glob of the collection matches, or add a glob for it in `documents({ path })`.",
      why: ({ id, collection, path }: { id: string, collection: string, path: string }) => `[vitehub] Content document ${JSON.stringify(id)} is outside collection ${JSON.stringify(collection)} (${path}).`,
    },
    CONTENT_EDITOR_FAILED: {
      why: ({ command, code }: { command: string, code: number | null }) => `The editor \`${command}\` exited with code ${code}.`,
      fix: "Set `$VISUAL` or `$EDITOR` to an editor command that waits until you close the file and then exits with code 0, such as `code --wait`. Or pass `--file <path>` to `vitehub content edit`.",
    },
    CONTENT_EXTENDS_REMOVED: {
      fix: "Remove `extends: cms` from `defineContent()`. Move the options of `extends: [cms, { ... }]` to `store: { ... }`, and rename the inner `store` option to `type`. Replace `roles: true` with `authorize: cmsContentAuthorize` from `vite-hub/cms/access`.",
      why: () => "[vitehub] defineContent({ extends }) was removed. Collections use the default store without it.",
    },
    CONTENT_HISTORY_CURSOR_INVALID: {
      fix: "Pass the `cursor` that the previous `content.history()` call returned, or no cursor for the first page.",
      why: ({ cursor }: { cursor: string }) => `[vitehub] content.history() received the cursor ${JSON.stringify(cursor)}, which is not a cursor of a Source page. Pass the cursor of the previous call.`,
    },
    CONTENT_HISTORY_INPUT_INVALID: {
      fix: "Call `content.history(path, { limit })` with an app path such as `/docs/guide`, an options object, and a whole `limit` from 1 to 100.",
      why: ({ problem }: { problem: string }) => `[vitehub] content.history() ${problem}`,
    },
    CONTENT_INFER_NO_MATCH: {
      fix: "Pass a glob such as `'posts/**/*.md'`, relative to the folder you run the command in, that matches at least one file. Quote it, so the shell does not expand it.",
      why: ({ pattern }: { pattern: string }) => `[vitehub] vitehub content infer found no file for ${JSON.stringify(pattern)}.`,
    },
    CONTENT_INVALIDATE_FAILED: {
      fix: "Check that the cache storage is reachable, then call `invalidateTag()` with the tags in `result.cache.failed`, or run `vitehub cache delete`. The documents are published.",
      why: ({ tags }: { tags: readonly string[] }) => `[vitehub] Content published, but defineContent({ invalidate }) failed twice, so these cache tags are still cached: ${tags.join(", ")}.`,
    },
    CONTENT_LIVE_DOCUMENT_HELD: {
      why: ({ holder }: { holder: string }) => `${holder} is editing this document alone. Live edits save once they stop or someone takes over.`,
      fix: "Wait until the person that the message names stops editing, or take over their edit lease. Then open the live document again.",
    },
    CONTENT_LIVE_INVALID: {
      fix: "Set `defineContent({ live })` to `\"auto\"` or `false`, or remove it.",
      why: () => "[vitehub] defineContent({ live }) must be 'auto' or false.",
    },
    CONTENT_LIVE_ROOM_UNKNOWN: {
      why: ({ documentId }: { documentId: string }) => `No Content Markdown document matches the live room ${JSON.stringify(documentId)}.`,
      fix: "Join the live room of a Markdown document of a Content collection: `<collection>/<id>`, or the collection name of a singleton.",
    },
    CONTENT_LOCALE_UNKNOWN: {
      fix: "Pass a locale from the `locales` of the collection, or no locale when the collection has none.",
      why: ({ collection, locale, locales }: { collection: string, locale: unknown, locales: readonly string[] | undefined }) => locales === undefined ? `[vitehub] Content collection ${JSON.stringify(collection)} has no locales, so it takes no locale. Received ${JSON.stringify(locale)}.` : `[vitehub] Content collection ${JSON.stringify(collection)} has the locales ${JSON.stringify(locales)}, received ${JSON.stringify(locale)}.`,
    },
    CONTENT_NOT_IN_TRASH: {
      fix: "Pass the collection and id of a document that `trash()` lists, or restore an earlier version with `restore(id, revision)`. A purged record is gone, but `revisions()` still lists the revisions that held the document.",
      why: ({ collection, id }: { collection: string, id: string }) => `[vitehub] Content document ${JSON.stringify(`${collection}/${id}`)} is not in the trash. It was never removed, is back on the draft, or was purged.`,
    },
    CONTENT_OVERRIDES_TENANTS_REQUIRED: {
      fix: "Add `tenants` to `defineContent()`, or remove `tenants: \"override\"` from the collection.",
      why: ({ name }: { name: string }) => `[vitehub] Content collection ${JSON.stringify(name)} has tenants: "override", but defineContent() has no tenants to override it.`,
    },
    CONTENT_OVERRIDE_BASE_MISSING: {
      fix: "Revert or rebase only a document that the published base content has. A document that only the tenant has is its own: remove it or save it instead.",
      why: ({ collection, id }: { collection: string, id: string }) => `[vitehub] The published base content has no document ${JSON.stringify(`${collection}/${id}`)} to revert or rebase to.`,
    },
    CONTENT_OVERRIDE_HIDDEN: {
      fix: "Revert the document to show the base document again, then edit it.",
      why: ({ collection, id }: { collection: string, id: string }) => `[vitehub] This tenant hides the base document ${JSON.stringify(`${collection}/${id}`)}, so it has no override to rebase.`,
    },
    CONTENT_PAGE_URL_MISSING: {
      fix: "Give the collection a page `url` in `defineContent()`, such as `url: \"/blog/:id\"`. When the call has no request origin, such as from an Agent, also set `defineContent({ seo: { site } })`.",
      why: ({ document, path }: { document: string, path?: string }) => path === undefined
        ? `[vitehub] Content document ${JSON.stringify(document)} has no page URL, so it has no share link.`
        : `[vitehub] Content document ${JSON.stringify(document)} has the page path ${JSON.stringify(path)}, and there is no site origin to make it a full URL.`,
    },
    CONTENT_PARSER_CYCLE: {
      fix: "Remove the circular document read from the Markdown hook.",
      why: ({ path }: { path: string }) => `[vitehub] A Markdown hook tried to read ${JSON.stringify(path)} while parsing it.`,
    },
    CONTENT_PARSER_DISPOSED: {
      fix: "Finish document reads before calling `content.dispose()`, or create a new runtime with `defineContent()`.",
      why: () => "[vitehub] The Content Markdown parser has been disposed.",
    },
    CONTENT_PIN_SHA_INVALID: {
      fix: "Pass a full 40-character commit SHA to `content.sources.pin()`. `content.history()` and GitHub show the SHA of each commit.",
      why: ({ sha }: { sha: unknown }) => `[vitehub] content.sources.pin() needs a full 40-character commit SHA, received ${JSON.stringify(sha)}.`,
    },
    CONTENT_PLUGINS_PARSE_PLUGIN: {
      fix: "Move the Comark parse plugin from `defineContent({ plugins })` to `defineContent({ markdown: { plugins } })`.",
      why: ({ name }: { name: string | undefined }) => `[vitehub] ${JSON.stringify(name)} is a Comark parse plugin, and defineContent({ plugins }) takes only Comark Content plugins. Pass it in defineContent({ markdown: { plugins } }).`,
    },
    CONTENT_PREVIEW_ASYNC_CONTEXT_MISSING: {
      fix: "Run Content on a host with `AsyncLocalStorage`. On Cloudflare Workers, add the `nodejs_als` compatibility flag to the Wrangler configuration.",
      why: () => "[vitehub] Content preview needs an async request context (AsyncLocalStorage). On Cloudflare Workers, enable the nodejs_als compatibility flag.",
    },
    CONTENT_PREVIEW_DOCUMENT_INVALID: {
      fix: "Pass `{ collection, id }` of the one document that the frame previews to `content.preview.sign()`, with a short collection name and id.",
      why: ({ tooLong }: { tooLong: boolean }) => tooLong ? "[vitehub] content.preview.sign() received a collection and id that are too long." : "[vitehub] content.preview.sign() requires { collection, id }: the one document the frame previews.",
    },
    CONTENT_PREVIEW_EVENT_INVALID: {
      fix: "Pass the H3 event of the route, or its `Request`, to the `content.preview` method.",
      why: ({ method }: { method: string }) => `[vitehub] content.preview.${method}() requires an H3 event or a Request.`,
    },
    CONTENT_PREVIEW_MAX_AGE_INVALID: {
      fix: "Pass `maxAge` as whole seconds from 60 to 86400, or omit it.",
      why: ({ option, min, max }: { option: string, min: number, max: number }) => `[vitehub] ${option} must be whole seconds from ${min} to ${max}.`,
    },
    CONTENT_PREVIEW_NITRO_REQUIRED: {
      fix: "Use `defineContentPreviewPlugin()` in a Nitro 3 app: Vite with Nitro, Nuxt 4.7 or newer with the `nitro` package, or Nuxt 5. Elsewhere, wrap reads in `content.preview.run(event, callback)`.",
      why: () => "[vitehub] defineContentPreviewPlugin() needs a Nitro 3 app.",
    },
    CONTENT_PREVIEW_PULL_INVALID: {
      fix: "Pass the pull request number, a whole number from 1, to `content.sources.previewLinks()`.",
      why: ({ pull }: { pull: unknown }) => `[vitehub] content.sources.previewLinks() needs a pull request number, received ${JSON.stringify(pull)}.`,
    },
    CONTENT_PREWARM_HEAD_NOT_VISIBLE: {
      fix: "Retry the prewarm job. If retries keep failing, check that the webhook and the Queue consumer use the same default KV store.",
      why: ({ source, sha, headVersion }: { source: string, sha: string, headVersion: number }) => `[vitehub] Content source ${JSON.stringify(source)} has not read published head ${sha} (version ${headVersion}) from KV.`,
    },
    CONTENT_PUBLIC_SOURCE_UNDECIDED: {
      fix: "Set `defineContent({ authorize })` to decide who reads, or `access: \"public\"` when the Content is public, or turn off the readers that the message names.",
      why: ({ readers, names, route }: { readers: string, names: string, route: boolean }) => `[vitehub] ${readers} would serve the potentially token-backed Source ${names} to everyone, and a github() Source or an opaque registered name, reader, or factory can read a private repository with a token. Set authorize to decide who may read (it gets action: "read"), or access: "public" when the content is public (or pass a direct non-GitHub Source definition).${route ? " route: false removes /api/content/**." : ""}`,
    },
    CONTENT_PUBLISH_PR_UNSUPPORTED: {
      fix: "Set `publish: \"pr\"` only for a Workspace on the GitHub store, such as `store: { repo, publish: \"pr\" }`, or remove it.",
      why: ({ workspace }: { workspace: string }) => `[vitehub] publish: 'pr' needs a Workspace Store with pull requests, but Workspace ${JSON.stringify(workspace)} has none. Use the GitHub store.`,
    },
    CONTENT_READ_REF_CONFLICT: {
      fix: "Pass `ref` or `revision` to the read, not both.",
      why: ({ method }: { method: string }) => `[vitehub] Content ${method}() takes ref or revision, not both.`,
    },
    CONTENT_REFERENCE_COLLECTION_UNKNOWN: {
      fix: "Pass the name of a collection from `defineContent({ collections })` to `reference()`, or add the collection there.",
      why: ({ name, field, collection, known }: { name: string, field: string, collection: string, known: string }) => `[vitehub] Field ${JSON.stringify(field)} of Content collection ${JSON.stringify(name)} references collection ${JSON.stringify(collection)}, which is not defined. Defined collections: ${known}.`,
    },
    CONTENT_REFERENCE_FIELD_INVALID: {
      fix: "Call `reference()` with a collection name and optional `{ many: true }`, such as `reference(\"authors\")`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_REFERENCE_MISSING: {
      fix: "Create the document that the reference names, or change the `reference()` field to the id of a document that exists. A missing target is a warning: the document stays valid.",
      why: "A `reference()` field names a document that does not exist on the ref that the check read.",
    },
    CONTENT_REF_INVALID: {
      fix: "Pass `ref: \"draft\"` or `ref: \"published\"`, or omit `ref`.",
      why: ({ ref }: { ref: unknown }) => `[vitehub] Content ref must be "draft" or "published", received ${JSON.stringify(ref)}.`,
    },
    CONTENT_RENAME_PUBLISH_PAIR_REQUIRED: {
      fix: "Review and publish the old id's deletion and the new id's draft together.",
      why: "Publishing one side of the rename would leave the rename incomplete. Nothing was published.",
    },
    CONTENT_RENAME_SCHEDULED: {
      fix: "Cancel the schedule with `content.unschedule(id)` or `vitehub content unschedule <schedule>`, rename the document, then schedule the new id again.",
      why: ({ collection, id, schedule }: { collection: string, id: string, schedule: string }) => `[vitehub] Content document ${JSON.stringify(`${collection}/${id}`)} cannot be renamed, because schedule ${JSON.stringify(schedule)} publishes it.`,
    },
    CONTENT_RENAME_TARGET_EXISTS: {
      fix: "Pick another id, or delete the document that has this id from the draft first. `vitehub content status` lists the ids on the draft.",
      why: ({ collection, id }: { collection: string, id: string }) => `[vitehub] Content document ${JSON.stringify(`${collection}/${id}`)} already exists on the draft, so nothing was renamed to it.`,
    },
    CONTENT_RENDER_NODES_MISSING: {
      fix: "Pass a document from `get()`: `renderContentHtml(await content.get(path))` or `renderContentHtml(await content.collection(name).get(id))`. `list()` items and JSON or YAML documents have no Markdown to render.",
      why: "[vitehub] renderContentHtml() got a document without `nodes`.",
    },
    CONTENT_RESOLVE_PATH_INVALID: {
      fix: "Pass an app path as a string, such as `/blog/hello`, to `content.resolve()`.",
      why: () => "[vitehub] Content resolve() requires an app path such as \"/blog/hello\".",
    },
    CONTENT_REVISIONS_LIMIT_INVALID: {
      fix: "Pass `limit` as a whole number from 1 to 100 and `scanLimit` from 1 to 1,000 to `revisions()`, or omit them.",
      why: ({ option }: { option: "limit" | "scanLimit" }) => option === "limit" ? "[vitehub] Content revisions() limit must be an integer from 1 to 100." : "[vitehub] Content revisions() scanLimit must be an integer from 1 to 1,000.",
    },
    CONTENT_REVISION_METADATA_INVALID: {
      fix: "Pass `metadata` as a plain object, or omit it.",
      why: () => "[vitehub] Content revision metadata must be an object.",
    },
    CONTENT_ROUTE_INVALID: {
      fix: "Set `defineContent({ route })` to `true` or `false`. To serve Content to everyone, set `access: \"public\"`.",
      why: ({ route }: { route: unknown }) => route === "public" ? '[vitehub] defineContent({ route: "public" }) is now defineContent({ access: "public" }). route only turns /api/content/** on or off.' : `[vitehub] defineContent({ route }) must be true or false, received ${JSON.stringify(route)}.`,
    },
    CONTENT_RUNTIME_EXPORT_INVALID: {
      why: "[vitehub] server/content.ts must default-export the defineContent() runtime.",
      fix: "Default-export the result of `defineContent({ ... })` from `server/content.ts`.",
    },
    CONTENT_SEED_INVALID: {
      fix: "Set `seed` to an object of collection paths and file text for an empty Blob + Database store.",
      why: ({ problem }: { problem: string }) => `[vitehub] Invalid defineContent({ seed }). ${problem}`,
    },
    CONTENT_SEO_FIELD_INVALID: {
      fix: "Pass an options object to `seo()`, with `image` as a Standard Schema validator, such as `seo({ image: image() })`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_SEO_OPTIONS_INVALID: {
      fix: "Change the `defineContent({ seo })` option that the message names to the shape that the message shows, such as `{ site: \"https://example.com\", sitemap: true }`.",
      why: ({ problem }: { problem: string }) => `[vitehub] defineContent({ seo }) ${problem}`,
    },
    CONTENT_SESSION_KIND_INVALID: {
      fix: "Pass `kind: \"edit\"` or `kind: \"live\"` to `content.sessions.acquire()`, and `kind: \"view\"` or `kind: \"edit\"` to `content.sessions.report()`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_SESSION_TOKEN_INVALID: {
      fix: "Pass `session` as a token of 8 to 128 letters, digits, `-`, or `_`, such as `crypto.randomUUID()`, one for each tab or client.",
      why: () => "[vitehub] content.sessions requires session: a token of 8 to 128 letters, digits, - or _, one per tab or client.",
    },
    CONTENT_SESSION_USER_INVALID: {
      fix: "Pass `user` as `{ id, name?, image? }` with strings, and an `id` of 1 to 256 characters.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_SINGLETON_ID_MISMATCH: {
      fix: "Omit the id when you call a singleton method, or pass the id of the singleton.",
      why: ({ name, id, path, received }: { name: string, id: string, path: string, received: unknown }) => `[vitehub] Content singleton ${JSON.stringify(name)} has the id ${JSON.stringify(id)} (${path}). Omit the id, or pass ${JSON.stringify(id)}; received ${JSON.stringify(received)}.`,
    },
    CONTENT_SITE_INVALID: {
      fix: "Pass `site` as an absolute http or https URL, such as `https://example.com`.",
      why: ({ site }: { site: unknown }) => `[vitehub] site must be an absolute http(s) URL such as https://example.com, received ${JSON.stringify(site)}.`,
    },
    CONTENT_SOURCE_CONFLICT: {
      why: "Define either source or sources, not both.",
      fix: "Keep `source` for one Content source, or move it into `sources` beside the others, in `defineContent()`.",
    },
    CONTENT_SOURCE_DIGEST_INVALID: {
      fix: "Pass `sourceDigest` only when you save a translation with its `locale`, and set it to `source.digest` of the `get()` that you translated.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_SOURCE_HEAD_UNVALIDATED: {
      fix: "Run `vitehub content advance` or call `content.sources.advance()`. `content.sources.head()` shows a rejected commit and the reason.",
      why: ({ source }: { source: string }) => `[vitehub] Content source ${JSON.stringify(source)} has no validated head. Resolve its GitHub commit, then call content.sources.advance().`,
    },
    CONTENT_SOURCE_MISSING: {
      why: ({ name }: { name: string }) => `Content source ${JSON.stringify(name)} is missing.`,
      fix: "Give the source that the message names a value in `defineContent({ sources })`, or remove its key.",
    },
    CONTENT_SOURCE_OPTIONS_INVALID: {
      fix: "Pass `contentSource(input, { url })` a path that starts with `/`, such as `/:id`, or a function, with `label` as text and `seo` and `markdown` as functions. `label`, `seo`, and `markdown` need `url`.",
      why: ({ problem }: { problem: string }) => `[vitehub] ${problem}`,
    },
    CONTENT_SOURCE_REFS_UNSUPPORTED: {
      fix: "Update `@vite-hub/source` to the version that `@vite-hub/content` depends on, such as with `pnpm update @vite-hub/source`.",
      why: ({ source, action }: { source: string, action: "open" | "check" }) => `[vitehub] Content source ${JSON.stringify(source)} cannot ${action} refs. Update @vite-hub/source.`,
    },
    CONTENT_SOURCE_UNKNOWN: {
      why: ({ name }: { name: string }) => `Unknown content source ${JSON.stringify(name)}.`,
      fix: "Pass `content.from()` the name of a source that `defineContent({ sources })` declares, or `default` for `defineContent({ source })`.",
    },
    CONTENT_SOURCE_VIEWS_DISPOSED: {
      fix: "Call `content.sources.at()` before `content.dispose()`, or create a new runtime with `defineContent()`.",
      why: () => "[vitehub] Content source views have been disposed.",
    },
    CONTENT_SOURCE_WITHOUT_HEAD: {
      fix: "Pass the name of a `github()` Source from `defineContent({ sources })`, or omit it for the `default` Source.",
      why: ({ source, heads }: { source: string, heads: string }) => `[vitehub] Content source ${JSON.stringify(source)} has no head. Only github() Sources have one. Sources with a head: ${heads}.`,
    },
    CONTENT_STORE_OPTION_INVALID: {
      fix: "Set each option of `defineContent({ store })` to a value that the message accepts. Use `repo`, `branch`, `draftBranch`, `root`, and `publish` only with the GitHub store, and `blob` only without it.",
      why: ({ problem }: { problem: string }) => `[vitehub] defineContent({ store }) ${problem}`,
    },
    CONTENT_STORE_WORKSPACE_CONFLICT: {
      fix: "Remove `workspace` from `defineContent()` to use a store, and name its Workspace with `store: { workspace }`. Or remove `store` to use your own Workspace.",
      why: () => "[vitehub] defineContent({ store, workspace }) sets both. `store` adds a Workspace, and `workspace` names your own.",
    },
    CONTENT_TENANTS_STORE_UNSUPPORTED: {
      fix: "Use the Blob + Database store, which keeps each tenant in its own Workspace partition. Or remove `tenants` from `defineContent()`.",
      why: () => "[vitehub] defineContent({ tenants }) needs a store with Workspace partitions. The GitHub store keeps all content in one repository.",
    },
    CONTENT_TENANTS_UNDEFINED: {
      fix: "Add `tenants` to `defineContent()` to keep content per tenant. Or call it without a tenant, on the base content.",
      why: () => "[vitehub] A Content call asked for a tenant, but defineContent() has no `tenants`.",
    },
    CONTENT_TENANT_ID_INVALID: {
      fix: "Pass a tenant id of 1 to 63 lower-case letters, digits, dots, and dashes that starts and ends with a letter or digit, such as `acme` or `acme.example-1`.",
      why: ({ id }: { id: unknown }) => `[vitehub] Content tenant id ${typeof id === "string" ? JSON.stringify(id) : `of type ${typeof id}`} is not valid.`,
    },
    CONTENT_TENANT_MISMATCH: {
      fix: "Open the preview, the link, or the live document again on the site of the tenant it is for. Each tenant signs its own preview grants, preview frames, and share links, and has its own live rooms.",
      why: ({ grant, request }: { grant: string | null, request: string | null }) => `[vitehub] A Content preview grant, link, or live room of ${grant === null ? "the base content" : `tenant ${JSON.stringify(grant)}`} was used on ${request === null ? "the base content" : `tenant ${JSON.stringify(request)}`}.`,
    },
    CONTENT_TENANT_REQUIRED: {
      fix: "Name the tenant of the call: `(await content.forRequest(request)).list()` in a request, or `content.tenant(id).list()` and `content.base.list()` anywhere, such as in a Schedule, a Queue job, or a cached function. `forRequest()` needs `defineContent({ tenants: { resolve } })`.",
      why: ({ member }: { member?: string }) => member === undefined
        ? "[vitehub] A Content read ran without a tenant. With defineContent({ tenants }), each read names its tenant, and Content never falls back to the base content."
        : `[vitehub] content.${member} does not exist with defineContent({ tenants }): each read names its tenant, and Content never falls back to the base content.`,
    },
    CONTENT_TRASH_UNSUPPORTED: {
      fix: "Use the Blob + Database Store for the Workspace that the message names. On the GitHub store, find a removed document in `revisions()` and restore it with `restore(id, revision)`.",
      why: ({ workspace }: { workspace: string }) => `[vitehub] Workspace ${JSON.stringify(workspace)} uses the GitHub store, which keeps no trash.`,
    },
    CONTENT_WRITE_LEASE_INVALID: {
      fix: "Pass `lease: \"override\"` to write over the edit lease of another tab, or omit `lease`.",
      why: () => "[vitehub] Content write lease must be 'override' or omitted.",
    },
    CONTENT_WRITE_SESSION_INVALID: {
      fix: "Pass `session` as the `content.sessions` token of the caller, or omit it.",
      why: () => "[vitehub] Content write session must be the content.sessions token of the caller.",
    },
  },
})
