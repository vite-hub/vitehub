import { mapWithLimit } from "@vite-hub/internal/concurrency";
import type { GitHubAppRepository } from "@vite-hub/forge";
import { hasRuntimeType, isRuntimeRecord } from "../internal/runtime-type.ts";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import { sharedBabysitterRead } from "./shared-read.ts";

const installationRepositoriesTtlMs = 10 * 60_000;

const repositoryName = /^[\w.-]+\/[\w.-]+$/;

const repositoryIndexes = new WeakMap<readonly string[], ReadonlySet<string>>();

/** Only snapshots owned by Babysitter are indexed. Custom sources can mutate their lists in place. */
export function hasRepository(repositories: readonly string[], name: string): boolean {
  return repositoryIndexes.get(repositories)?.has(name) ?? repositories.includes(name);
}

/** The repositories that one Babysitter serves, as lowercase `owner/name`. */
export interface BabysitterRepositories {
  /** `"allow"` for `filter.repository.allow`, `"installations"` for every repository the GitHub App can access. */
  readonly source: "allow" | "installations";
  /** The list without a GitHub read. */
  known(): readonly string[];
  /** The list, read again from the App installations when it is stale. A failed read keeps the last list and rejects. */
  current(signal?: AbortSignal): Promise<readonly string[]>;
  /**
   * Notes a signed delivery. Installation events update the list and make it stale. An event from a
   * repository the list does not have yet adds it, because GitHub sends only events of installed repositories.
   * Returns whether the list changed.
   */
  observe(event: string, payload: unknown): boolean;
}

export function mainRepairWatchFilter(source: BabysitterRepositories, repositories?: readonly string[]): (repository: string) => boolean {
  const watched = repositories && new Set(repositories.map(repository => repository.toLowerCase()));
  return (repository) => {
    const name = repository.toLowerCase();
    return (!watched || watched.has(name)) && hasRepository(source.known(), name);
  };
}

function lowercaseNames(values: unknown): string[] {
  return Array.isArray(values) ? values.filter((value): value is string => hasRuntimeType(value, "string")).map(value => value.toLowerCase()) : [];
}

/**
 * Resolves `filter.repository`. A non-empty `allow` list is used as given. Without one, the Babysitter
 * serves every repository that `read` returns, except archived ones and those in `deny`.
 */
export function babysitterRepositories(
  filter: unknown,
  read: (signal?: AbortSignal) => Promise<readonly GitHubAppRepository[]>,
  { ttlMs = installationRepositoriesTtlMs, now = Date.now }: { ttlMs?: number; now?: () => number } = {},
): BabysitterRepositories {
  const rules = isRuntimeRecord(filter) && isRuntimeRecord(filter.repository) ? filter.repository : undefined;
  const allow = Array.isArray(rules?.allow) ? rules.allow : [];
  if (allow.length) {
    const repositories = allow.filter((value): value is string => hasRuntimeType(value, "string") && repositoryName.test(value)).map(value => value.toLowerCase());
    if (!repositories.length) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_REPOSITORIES_INVALID();
    repositoryIndexes.set(Object.freeze(repositories), new Set(repositories));
    return { source: "allow", known: () => repositories, current: async () => repositories, observe: () => false };
  }
  const deny = new Set(lowercaseNames(rules?.deny));
  const accepted = (repository: string) => repositoryName.test(repository) && !deny.has(repository);
  let repositories: string[] = [];
  let loadedAt: number | undefined;
  let installationEvents = 0;
  const set = (next: Iterable<string>) => {
    const index = new Set(next);
    const sorted = [...index].sort();
    repositoryIndexes.set(Object.freeze(sorted), index);
    const changed = sorted.length !== repositories.length || sorted.some((repository, index) => repository !== repositories[index]);
    repositories = sorted;
    return changed;
  };
  const refresh = sharedBabysitterRead(async signal => {
    const events = installationEvents;
    const installed = await read(signal);
    signal.throwIfAborted();
    if (events !== installationEvents) return repositories;
    set(installed.filter(item => !item.archived).map(item => item.repository.toLowerCase()).filter(accepted));
    loadedAt = now();
    return repositories;
  });
  return {
    source: "installations",
    known: () => repositories,
    async current(signal) {
      signal?.throwIfAborted();
      if (loadedAt !== undefined && now() - loadedAt < ttlMs) return repositories;
      return await refresh(signal);
    },
    observe(event, payload) {
      if (!isRuntimeRecord(payload)) return false;
      if (event === "installation" || event === "installation_repositories") {
        loadedAt = undefined;
        installationEvents++;
        const names = (value: unknown) => Array.isArray(value) ? lowercaseNames(value.map(item => isRuntimeRecord(item) ? item.full_name : undefined)) : [];
        const removed = new Set([...names(payload.repositories_removed), ...(["deleted", "suspend"].includes(String(payload.action)) ? names(payload.repositories) : [])]);
        const added = [...names(payload.repositories_added), ...(["created", "unsuspend"].includes(String(payload.action)) ? names(payload.repositories) : [])].filter(accepted);
        return set([...repositories.filter(repository => !removed.has(repository)), ...added]);
      }
      const repository = isRuntimeRecord(payload.repository) ? payload.repository : undefined;
      const name = hasRuntimeType(repository?.full_name, "string") ? repository.full_name.toLowerCase() : undefined;
      if (!name || !isRuntimeRecord(payload.installation) || repository?.archived === true || !accepted(name) || hasRepository(repositories, name)) return false;
      return set([...repositories, name]);
    },
  };
}

export async function bootstrapRepositoriesWithLimit(repositories: readonly string[], step: (name: string, subject?: string) => void, run: (repository: string) => Promise<void>): Promise<void> {
  const active = new Set<string>();
  const report = () => step("bootstrap", active.size === 1 ? active.values().next().value : undefined);
  await mapWithLimit(repositories, 8, async repository => {
    active.add(repository);
    report();
    try {
      await run(repository);
    } finally {
      active.delete(repository);
      report();
    }
  });
}
