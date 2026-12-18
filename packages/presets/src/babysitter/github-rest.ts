/**
 * GitHub REST operations for the inbox and host-created PRs. Each request uses the installation
 * for its repository. Reads can retry transient failures. Writes must be reconciled before retry.
 */
import { forgeErrorStatus, type GitHubProvider } from "@vite-hub/forge";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import { isRuntimeRecord } from "../internal/runtime-type.ts";
import type { MainRepairGitHub } from "./main-repair.ts";
import { retryTransient } from "./transient.ts";

interface PullQuery { state: "open" | "all"; base?: string; head?: string; limit: number }

interface GitHubRest {
  readPull(repository: string, number: number, signal?: AbortSignal): Promise<unknown>;
  readPulls(repository: string, query: PullQuery, signal?: AbortSignal): Promise<unknown[]>;
  readRest(path: string, projection?: string, signal?: AbortSignal): Promise<unknown[]>;
  readOnePage(path: string, signal?: AbortSignal): Promise<unknown>;
  repairGitHub(repository: string, signal: AbortSignal): MainRepairGitHub;
}

export function createGitHubRest(forge: (repository: string, signal?: AbortSignal) => Promise<{ provider: GitHubProvider }>): GitHubRest {
  async function readPull(repository: string, number: number, signal?: AbortSignal): Promise<unknown> {
    const { provider } = await forge(repository, signal);
    return (await retryTransient(() => provider.request<unknown>("GET", `/repos/${repository}/pulls/${number}`, { signal }), signal)).data;
  }

  async function readPulls(repository: string, query: PullQuery, signal?: AbortSignal): Promise<unknown[]> {
    const { provider } = await forge(repository, signal);
    const pulls: unknown[] = [];
    for (let page = 1; pulls.length < query.limit; page++) {
      const perPage = Math.min(100, query.limit);
      const response = await retryTransient(() => provider.request<unknown>("GET", `/repos/${repository}/pulls`, { query: { state: query.state, base: query.base, head: query.head, per_page: perPage, page }, signal }), signal);
      if (!Array.isArray(response.data)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_LIST_MISSING({ path: `/repos/${repository}/pulls` });
      pulls.push(...response.data);
      if (response.data.length < perPage) break;
    }
    return pulls.slice(0, query.limit);
  }

  async function readRest(path: string, projection = ".[]", signal?: AbortSignal): Promise<unknown[]> {
    const repository = path.split("/").slice(1, 3).join("/");
    const { provider } = await forge(repository, signal);
    const items: unknown[] = [];
    let next: string | undefined = `/${path}`;
    while (next) {
      const path = next;
      const response: { data: unknown; headers: Headers } = await retryTransient(() => provider.request<unknown>("GET", path, { signal }), signal);
      if (projection === ".") {
        items.push(response.data);
        break;
      }
      const key = /^\.(\w+)\[\]$/.exec(projection)?.[1];
      const list = key ? (isRuntimeRecord(response.data) ? response.data[key] : undefined) : response.data;
      if (!Array.isArray(list)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_GITHUB_LIST_MISSING({ path });
      items.push(...list);
      next = response.headers.get("link")?.split(",").map(part => /<([^>]+)>\s*;\s*rel="next"/.exec(part)?.[1]).find(Boolean);
    }
    return items;
  }

  async function readOnePage(path: string, signal?: AbortSignal): Promise<unknown> {
    const repository = path.split("/").slice(1, 3).join("/");
    const { provider } = await forge(repository, signal);
    return (await retryTransient(() => provider.request<unknown>("GET", `/${path}`, { signal }), signal)).data;
  }

  function repairGitHub(repository: string, signal: AbortSignal): MainRepairGitHub {
    return {
      async read(path, query) {
        const { provider } = await forge(repository, signal);
        try {
          return (await retryTransient(() => provider.request<unknown>("GET", `/${path}`, { query, signal }), signal)).data;
        } catch (error) {
          if (forgeErrorStatus(error) === 404) return undefined;
          throw error;
        }
      },
      async write(path, body, method = "POST") {
        const { provider } = await forge(repository, signal);
        return (await provider.request<unknown>(method, `/${path}`, { body, signal })).data;
      },
    };
  }

  return { readPull, readPulls, readRest, readOnePage, repairGitHub };
}
