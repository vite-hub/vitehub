import { describe, expect, it, vi } from "vitest";
import { detectChangedPullRequests, probeChangedSnapshots } from "../src/babysitter/inbox/snapshot-sync.ts";
import { PullRequestInbox } from "../src/babysitter/inbox/store.ts";


const repository = "acme/app";
const head = "a".repeat(40);
const baseHead = "b".repeat(40);

function samplePr(repo = repository, number = 12, patch: Record<string, unknown> = {}) {
  return {
    number,
    node_id: `PR_${number}`,
    state: "open",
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
  };
}

function openNode(repo: string, number: number) {
  return {
    number,
    title: `PR ${number}`,
    isDraft: false,
    headRefOid: head,
    headRefName: `fix-${number}`,
    baseRefName: "main",
    baseRefOid: baseHead,
    mergeable: "MERGEABLE",
    updatedAt: "2026-10-01T00:00:00Z",
    url: `https://github.com/${repo}/pull/${number}`,
    authorAssociation: "MEMBER",
    totalCommentsCount: 0,
    author: { login: "dev" },
    headRepository: { nameWithOwner: repo },
    labels: { nodes: [] },
    commits: { nodes: [] },
    latestReviews: { nodes: [] },
    reviewThreads: { nodes: [] },
  };
}

describe("Babysitter snapshot housekeeping", () => {
  it("skips probing leased PRs unless change detection saw them closed", async () => {
    let now = 1_000_000;
    const inbox = new PullRequestInbox({ path: ":memory:", repositories: [repository], clock: () => now });
    try {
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
    } finally {
      await inbox.close();
    }
  });

  it("caps repository concurrency in detectChangedPullRequests", async () => {
    const repos = Array.from({ length: 8 }, (_, index) => `acme/r-${index + 1}`);
    const inbox = new PullRequestInbox({ path: ":memory:", repositories: repos, clock: () => 200_000 });
    let active = 0;
    let peak = 0;
    const seen = new Set<string>();
    const graphql = (repo: string) => async () => {
      active++;
      peak = Math.max(peak, active);
      seen.add(repo);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
      return { data: { repository: { pullRequests: { nodes: [openNode(repo, 1)], pageInfo: { hasNextPage: false, endCursor: null } } } } };
    };
    try {
      await detectChangedPullRequests(inbox, graphql, repos, 200_000);
      expect(seen.size).toBe(8);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(4);
    } finally {
      await inbox.close();
    }
  });

});
