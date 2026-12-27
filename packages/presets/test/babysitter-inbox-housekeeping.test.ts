import { describe, expect, it, vi } from "vitest";
import { detectChangedPullRequests, probeChangedSnapshots } from "../src/babysitter/inbox/snapshot-sync.ts";
import { openInbox, openPullRequestsReply, sampleGraphqlPullRequest, samplePullRequest } from "./support/inbox.ts";

const repository = "acme/app";
const head = "a".repeat(40);
const baseHead = "b".repeat(40);

function samplePr(repo = repository, number = 12, patch: Record<string, unknown> = {}) {
  return samplePullRequest(number, {
    node_id: `PR_${number}`,
    draft: false,
    title: `PR ${number}`,
    body: "Fix issue.",
    user: { login: "developer" },
    author_association: "MEMBER",
    labels: [],
    head: { sha: head, ref: `fix-${number}`, repo: { full_name: repo } },
    base: { sha: baseHead, ref: "main", repo: { full_name: repo, default_branch: "main", owner: { login: "acme" } } },
    html_url: `https://github.com/${repo}/pull/${number}`,
    mergeable: true,
    mergeable_state: "clean",
    updated_at: "2026-10-01T00:00:00Z",
    ...patch,
  });
}

describe("Babysitter snapshot housekeeping", () => {
  it("skips probing leased PRs unless change detection saw them closed", async () => {
    const now = 1_000_000;
    const inbox = openInbox({ repositories: [repository], clock: () => now });
    await inbox.seed(repository, samplePr(repository, 1));
    await inbox.seed(repository, samplePr(repository, 2));
    const [leased] = await inbox.claim(1);
    expect(leased?.snapshot.number).toBe(1);
    await inbox.setMeta(`snapshot-changed:${repository}:1`, { fingerprint: "fp-1", retryAt: 0, settled: true, markedAt: now });
    await inbox.setMeta(`snapshot-changed:${repository}:2`, { fingerprint: "fp-2", retryAt: 0, settled: true, markedAt: now });
    let state1 = "open";
    const read = vi.fn(async (path: string) => {
      if (path === `repos/${repository}/pulls/1`) return [samplePr(repository, 1, { state: state1 })];
      if (path === `repos/${repository}/pulls/2`) return [samplePr(repository, 2)];
      return [];
    });
    expect(await probeChangedSnapshots(inbox, read, now)).toBe(1);
    expect(read).not.toHaveBeenCalledWith(`repos/${repository}/pulls/1`, ".", undefined);
    expect(read).toHaveBeenCalledWith(`repos/${repository}/pulls/2`, ".", undefined);
    expect(await inbox.meta(`snapshot-changed:${repository}:1`)).toBeDefined();

    await inbox.setMeta(`snapshot-changed:${repository}:1`, { fingerprint: "closed", retryAt: 0, settled: true, markedAt: now });
    state1 = "closed";
    expect(await probeChangedSnapshots(inbox, read, now)).toBe(1);
    expect(read).toHaveBeenCalledWith(`repos/${repository}/pulls/1`, ".", undefined);
    expect((await inbox.get(repository, 1))?.status).toBe("terminal");
  });

  it("keeps a leased change until release and discards a missing PR", async () => {
    const inbox = openInbox({ repositories: [repository] });
    await inbox.seed(repository, samplePr(repository, 1));
    const [claim] = await inbox.claim(1);
    const key = `snapshot-changed:${repository}:1`;
    const missing = `snapshot-changed:${repository}:2`;
    const change = { fingerprint: "changed", retryAt: 0 };
    await inbox.setMeta(key, change);
    await inbox.setMeta(missing, change);
    const read = vi.fn(async (path: string) => path === `repos/${repository}/pulls/1` ? [samplePr(repository, 1)] : []);

    expect(await probeChangedSnapshots(inbox, read)).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(await inbox.meta(key)).toEqual(change);
    expect(await inbox.meta(missing)).toBeUndefined();

    expect(await inbox.release(claim!)).toBe(true);
    expect(await probeChangedSnapshots(inbox, read)).toBe(1);
    expect(await inbox.meta(key)).toBeUndefined();
  });

  it("caps repository concurrency in detectChangedPullRequests", async () => {
    const repos = Array.from({ length: 8 }, (_, index) => `owner-${index + 1}/app`);
    const inbox = openInbox({ repositories: repos, clock: () => 200_000 });
    let active = 0;
    let peak = 0;
    const seen = new Set<string>();
    const graphql = () => async (_query: string, variables: Record<string, string | number | null>) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
      return openPullRequestsReply(variables as Record<string, string | null>, repo => { seen.add(repo); return { nodes: [sampleGraphqlPullRequest(repo, 1)] }; });
    };
    await detectChangedPullRequests(inbox, graphql, repos, 200_000);
    expect(seen.size).toBe(8);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
  });
});
