# @vite-hub/source

<p>
  <a href="https://vitehub.dev"><img alt="ViteHub" src="https://img.shields.io/static/v1?label=ViteHub&amp;message=vitehub.dev&amp;color=blue"></a>
  <img alt="TypeScript" src="https://img.shields.io/static/v1?label=TypeScript&amp;message=ready&amp;color=blue">
  <img alt="Sources" src="https://img.shields.io/static/v1?label=Source&amp;message=typed+retrieval&amp;color=blue">
</p>

`@vite-hub/source` loads files, globs, markdown, GitHub content, or custom data before something else places it in a workspace.

## Install

```sh
pnpm add @vite-hub/source
```

## Open a Source

```ts
import { glob, useSource } from "@vite-hub/source"

export const docs = glob({ cwd: "docs", include: "**/*.md" })

const reader = useSource(docs, { rootDir: process.cwd() })
const [revisionError, revision] = await reader.revision()
const [keysError, keys = []] = await reader.keys()
const [readError, first] = await reader.read(keys[0]!)
```

`mcpResources()` tries `server/discover` for new HTTP connections and uses `initialize` for older servers. Existing sessions and SSE connections keep their transport.

See [Source server API](https://vitehub.dev/docs/source/server-api#source-reader-api) for the `[error, value]` reader methods, `capabilities`, `loadCapabilities()`, and `list()`. See [Source configuration](https://vitehub.dev/docs/source/configure#source-loader-options) for `glob()`, `files()`, `file()`, `markdown()`, `github()`, `mcpResources()`, `defineSource()`, key caching, path separators, and build-time bundling. See [Source limits and errors](https://vitehub.dev/docs/source/limits-and-errors#production-checks) for path and symlink rules.

### GitHub Source helpers for other packages

`github()` loads `@vite-hub/forge` on the first read. `authenticated()` tells whether reads send a token. Content serves a `github()` Source from a validated head commit only when it does.

`history(key, { sha, page, perPage })` lists the commits that changed one file,
newest first, from the commit `sha` back. It reads GitHub's commits endpoint with
`path`, so it does not follow renames. Each commit has `sha`, `date`, `author`,
the first line of `message`, and `url`. `content.history()` uses it.

`latest(keys, { sha })` returns the latest commit of many files at once, as a
`Map` from key to commit. It sends one GitHub GraphQL request per 150 files, 4
at a time, so 2,600 files cost 18 requests. When GitHub stops a request after 10
seconds (502), it asks again with half the files. `changes(base, head)` returns
the keys that a commit from one commit to a later one changed, with a file that
one commit edits and a later one reverts. It sends one compare request, plus one
commit request per commit when there is more than one. It returns undefined when
GitHub cannot list them all or more than 20 commits lie between them. The Content sitemap and RSS feed
use both to date Source pages. `pullChanges(number)` returns the keys that a pull
request adds or changes, from its file list, with the new key of a renamed file
and without removed files. GitHub lists at most 3,000 files of a pull request.
`vitehub content previews comment` uses it.

`resolveRef()` returns the commit that a ref of the repository points to now:
`{ sha }` for `{ sha }` or `{ branch }`, and `{ sha, pull }` for `{ pull: 12 }`.
`pull` has the state, the head and base branches, `fork`, and the label names. A
branch must match its full name, and a SHA must be a full commit SHA. It returns
undefined when the repository has no such ref. Content uses it for
`content.sources.at()`.

## Ownership and reuse

Workspace owns paths, materialization, sync, and access rules. Source owns
retrieval. Content owns parsed documents, navigation, queries, and search.
Content accepts Source definitions directly and opens a new reader on each
refresh, so overlapping loads keep separate revisions. See [Source Binding options](https://vitehub.dev/docs/workspace/configure#source-binding-options) for Workspace bindings.

User reference for file-named Sources, splitting, and caching lives in the docs:

- [Name Sources with files](https://vitehub.dev/docs/source/server-api#name-sources-with-files)
- [Split items into parts](https://vitehub.dev/docs/source/server-api#split-items-into-parts)
- [Cache a Source reader](https://vitehub.dev/docs/source/server-api#cache-a-source-reader) (`cachedSource()` loads `nitro/cache` on the first `get()`, so the app must run on Nitro) and [Cache options](https://vitehub.dev/docs/source/configure#cache-options)

## Collections

See [Expose a typed Collection](https://vitehub.dev/docs/source/server-api#expose-a-typed-collection), [Collections over an array](https://vitehub.dev/docs/source/server-api#collections-over-an-array), [Protect a Collection](https://vitehub.dev/docs/source/server-api#protect-a-collection), and [Inspect Collections](https://vitehub.dev/docs/source/server-api#inspect-collections) for `defineCollection()`, `array()`, `table()`, `useCollection()`, access rules, and CLI inspection.

Package contracts for contributors:

- A Collection exposes `querySchema` so tools such as `vitehub channels replay` can describe the accepted query keys.
- `access: "public"` combined with `authorize` throws `SOURCE_COLLECTION_ACCESS_CONFLICT`.
- For `array()` Collections, keyed lookups (`collection.get(key)`) do not compute a digest.
- Pass `{ signal }` to `collection.get(key, { signal })` to cancel a direct read. Cancelled reads reject with the signal's reason, including when a loader or transform returns after cancellation.
- Keep binary assets behind the Blob boundary and store a serializable reference in the record.
- Source contributes Collection inspection through `vitehub.inspect`. `@vite-hub/source/vite` exports `inspectCollectionDefinitions({ projectRoot, serverDirs })` and `hubSource()` (which `vitehub()` adds; an app that adds it to `plugins` gets Doctor rule [VHUB0040](https://vitehub.dev/docs/reference/doctor-rules#vhub0040)).

## Used by

[`@vite-hub/workspace`](../workspace/README.md) materializes Source output into workspace files. Use this package directly when you only need typed source loading and not a workspace file tree.

Built on [tinyglobby](https://github.com/SuperchupuDev/tinyglobby), [picomatch](https://github.com/micromatch/picomatch), and [mrmime](https://github.com/lukeed/mrmime).

Learn more at [vitehub.dev](https://vitehub.dev).
