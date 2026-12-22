# Workspace (`packages/workspace`)

Read [README.md](README.md) for the purpose of this doc and its rules. Paths are relative to `packages/workspace/`.

## Invariants

**One path check for every Workspace path.** Each path goes through `normalizeSafeWorkspacePath` (`src/internal/path.ts:16-34`). It refuses absolute paths, drive letters, NUL, and `.` or `..` in Windows spellings such as `.. ` and `..:stream` (`src/internal/path.ts:9-14`). It reserves `.git` and its 8.3 short name `git~1` at every depth, and `.vitehub` at the root (`src/internal/path.ts:24-32`). Windows removes trailing dots and spaces from a name and reads `GIT~1` as `.git`, so a check of the exact string `.git` is not sufficient. `resolveInside` checks the resolved path again against the root (`src/core/path.ts:31-42`). Add new path inputs through these two functions, not through a new check.

**Filesystem access follows no symbolic link.** The Local Store runs `lstat` on each path component from the root before it reads or writes (`src/storage/local.ts:1202-1218`). A checkout does the same (`src/checkout.ts:468-484`), and it writes through a temporary file opened with `O_EXCL | O_NOFOLLOW`, then renames it (`src/checkout.ts:287-300`). The flags also refuse a link that another process creates after the check. A link in a checkout folder fails with `WORKSPACE_CHECKOUT_SYMLINK` (#3665).

**Git metadata stays private.** Listings skip `.git` at every depth, also in nested repositories, because `git ls-files --ignored` does not report them (`src/storage/local.ts:830-833`). On Windows the name compare ignores case (`src/storage/local.ts:646-648`).

**Checkout paths must be portable.** `validateCheckoutPaths` refuses Windows device names, trailing dots and spaces, and two paths that differ only in case (`src/checkout.ts:96-121`). Windows and macOS file systems ignore case (`src/checkout.ts:81-84`), so two such files would overwrite each other on a pull. It also refuses the file names `__proto__`, `constructor`, and `prototype`, because the `workspace.commit` schema drops these keys and the put would be lost (`src/checkout.ts:99-101`).

**A failed unit of work drops its staged writes.** The GitHub and Cloudflare Artifacts Stores keep writes staged until `snapshot()`. `trackStagedWrites` records which request staged each write (`src/core/request-scope.ts:52-73`). When the request throws, a Store that only this request wrote to drops its staged writes (`src/core/request-scope.ts:79-95`). Before #4766, the next request's snapshot committed the writes of a failed request. Schedule runs and Queue jobs use the same scope through `registerRunScope` (`src/core/request-scope.ts:97-98`, #4787). Writes outside a request, such as at startup, are never dropped (`src/core/request-scope.ts:21-22`).

**Process state lives on `globalThis` under `Symbol.for` keys.** One process can load two copies of this package, for example one for the app and one for Realtime. The Store cache (`src/core/workspace-cache.ts:3-19`, #3683), keyed by Definition and partition, and the request storage (`src/core/request-scope.ts:17-20`) use `globalThis`, so both copies share one Store for each Definition. A module-level `Map` gives each copy its own Store for the same branch, each with its own staged writes.

**A read never creates a partition.** On the Blob + Database Store, `#readKey()` computes the namespace of a partition without a Database write, and every read path uses it (`src/storage/blob-database.ts:242-244`). Only a commit, a snapshot, or `setMeta` calls `#key()`, which records the partition with `claimPartition` (`src/storage/blob-database.ts:203-223`, `src/storage/history-index-sqlite.ts:67-77`). A partitioned Workspace mounts no Definition Sources (`src/core/workspace.ts:42`): a lazy or startup Source would call `setMeta` on the first read, and the Definition sync would snapshot every partition that a request reads. A partition is hashed apart from the Workspace name, under `<parent>/partitions/` (`src/storage/blob-database.ts:140`), so two (name, partition) pairs cannot meet, and the unpartitioned identity stays as it was (`test/partitions.test.ts`). The partition row outlives `deletePartition`, so a deleted partition stays deleted. `delete()` of the unpartitioned Store deletes all its partitions, and a claim under a deleted parent fails; the claim checks the parent before and after it writes, so a concurrent delete cannot miss a new partition (`src/storage/blob-database.ts:211-223`, `:611-613`). Partitions live in their own table, not in new columns of `workspace_history_workspaces`, so an unpartitioned Store works on a Database that has not migrated; its `delete()` reads a missing table as no partitions.

**Partition Stores are cached with a limit.** Each Store holds the files at its head in memory, and partition names come from request data, so the cache keeps the 64 most recently used partition Stores of a Definition (`src/core/workspace-cache.ts:36-47`). The unpartitioned Store is never evicted. A handle that holds an evicted Store keeps working, like a second server. `deletePartition` deletes through the cached Store, so the delete waits in its write queue behind a running snapshot (`src/core/workspace.ts:119-124`).

**A snapshot retries once on a moved branch.** When another writer moved the branch, the GitHub Store moves the staged writes onto the new head and commits again one time (`src/providers/github/store.ts:580-606`). A path that changed on both sides, or a second move, fails with `WORKSPACE_CONFLICT` (`src/providers/github/store.ts:498-499`, `:607`, #4724).

**Rules compose from the least to the most specific rule.** A more specific rule changes only the fields that it sets, and the validators of all matching rules run (`src/core/rules.ts:119-140`). Before #4298, a `maxBytes` rule on `docs/**` replaced a broader `write: false`.

**Appends keep every write.** `appendFile` runs one append at a time for each Workspace and path, and retries a conflicting write up to 20 times (`src/fs-ops.ts:77-96`, `:105-122`, #5984). A write hook that calls `appendFile` on the same path fails instead of waiting for itself (`src/fs-ops.ts:78-81`).

**A Store does not share mutable values with callers.** The Memory Store copies bytes and metadata on read and on write (`src/storage/memory.ts:56-66`, `:230-243`, #5332). The GitHub Store gives each materialization its own copy of the archive, because a host can transfer the buffer it receives (`src/providers/github/store.ts:305-309`, #5396).

## Easy to break

- **Materialization after a merge.** A merge of main once dropped seven fixes from `src/sources/materialization.ts` and `src/sources/view.ts` without a conflict (#5510). After a merge that touches these files, run `test/lazy-sources.test.ts`.
- **The generated Nitro plugin path.** Register it by absolute path. Nitro resolves a relative plugin from its own `rootDir`, which is not the project root when `projectRoot` is set (`src/hosts/vite/plugin.ts:675-677`, #4950).
- **`root: ""` on the GitHub Store.** An empty `root` is the repository root, not a missing option. The runtime config for Cloudflare removed it once (`src/hosts/vite/plugin.ts:767-768`, #5006).
- **Replacing a local file.** The Local Store keeps the mode and the group of the file that it replaces, for example an executable script (`src/storage/local.ts:1180-1185`, #5983). A checkout keeps the mode (`src/checkout.ts:288-289`).
- **Git hooks.** `vitehub hooks install` writes a hook only when the file is missing or is the exact script it wrote. It leaves other hooks, and with a hook manager such as Husky it only prints the commands (`src/hooks-cli.ts:91-120`). The pre-push hook pushes the checkout folders only when Git pushes the default branch. It fails the Git push when the Workspace push changed `vitehub.lock` or pulled files, because the Git push cannot contain them (`src/hooks-cli.ts:259-278`).
- **Hooks and committed locks.** A committed `vitehub.lock` can name a folder outside the project, or a link can point there. The hooks read nothing outside the project (`src/hooks-cli.ts:190-201`, `test/hooks.test.ts:313-357`).

## Rejected designs

- **Skip symbolic links in a checkout walk.** A skipped link looks like a deleted file, and the next push deletes the file on the remote. The walk fails instead (`src/checkout.ts:453-454`).
- **Run commands in a login shell.** A profile, such as Debian's `/etc/profile`, sets `PATH` again and drops the session's `PATH`. Commands run with `sh -c` (`src/ai.ts:295-296`, `src/server.ts:395-396`, #4849).
- **Find Cloudflare by its bindings.** The Node dev shim also installs a Cloudflare env, so Node development moved to the Memory Store. The Store default reads the `Cloudflare-Workers` user agent (`src/storage/provider.ts:186`, #5727).
- **A `read` key in Workspace rules.** Rules accepted `read: false` but never limited reads. A rule with `read` now fails with `WORKSPACE_R0075`, so a rule never looks like a protection that it is not (`src/core/rule-keys.ts:9-14`, #4298).
- **Drop the cached Store after a failed request.** A Workspace that lives longer than one request still held the staged writes. The Store drops them itself (#4766).
- **Reset the Store cache before each request.** Apps did this to avoid conflicts after another isolate committed. The snapshot retry replaces it (#4724).
- **Find Artifacts Stores with a text or Babel walk of the Definition source.** A comment that named `cloudflare-artifacts` failed the build. The build reads the loaded Definitions (#3994).

## Fast check

| Command (from the repository root) | Time |
| --- | --- |
| `corepack pnpm --dir packages/workspace test test/path.test.ts test/local-paths.test.ts test/checkout.test.ts test/hooks.test.ts test/rules.test.ts test/github-store.test.ts test/append-concurrent.test.ts test/memory-metadata.test.ts test/workspace-store-cache.test.ts test/partitions.test.ts` | About 30 s with a cached build |

Before you push, also run the package `typecheck` and the full `test` script, as [CONTRIBUTING.md](../CONTRIBUTING.md) says.
