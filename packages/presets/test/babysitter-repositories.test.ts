import { describe, expect, it, vi } from "vitest";
import { babysitterRepositories, hasRepository } from "../src/babysitter/repositories.ts";
import { deferred } from "./fixtures/deferred.ts";
import { createTestBabysitterRuntime, openInbox } from "./support/inbox.ts";

const installed = (repository: string, archived = false) => ({ repository, installationId: 1, archived });

describe("Babysitter repositories", () => {
  it("reads bootstrap deadlines together and only lists repositories that are due", async () => {
    const prefix = "bootstrap-rest-v1:";
    const repositories = Array.from({ length: 58 }, (_, i) => `acme/app-${i}`);
    const { runtime, calls } = await createTestBabysitterRuntime({
      runtime: { repositories: [...repositories, "acme/new", "ACME/NEW"], stallMs: 10_000 },
      route: call => call.path === "/repos/acme/app-1/pulls" ? undefined : [],
    });
    const now = Date.now();
    for (const repository of repositories) await runtime.inbox.setMeta(prefix + repository, { at: new Date(now).toISOString() });
    await runtime.inbox.setMeta(prefix + "acme/app-1", { at: new Date(now - 31 * 60_000).toISOString() });
    await runtime.inbox.setMeta(prefix + "acme/app-2", { at: new Date(now - 31 * 60_000).toISOString() });
    await runtime.inbox.setMeta(prefix + "acme/app-2:next", now + 60_000);
    await runtime.inbox.setMeta(prefix + "acme/removed", { at: new Date(0).toISOString() });
    await runtime.inbox.setMeta("change-detect-next", now + 60_000);
    const reads = vi.spyOn(runtime.inbox, "meta");
    const groups = vi.spyOn(runtime.inbox, "metaEntries");
    await runtime.reconcile("poll", { track: async work => await work });
    const listed = () => calls.filter(call => call.path.endsWith("/pulls")).map(call => call.path);
    expect(listed()).toEqual(["/repos/acme/app-1/pulls", "/repos/acme/new/pulls"]);
    expect(reads.mock.calls.filter(([key]) => key.startsWith(prefix))).toHaveLength(0);
    expect(groups.mock.calls.filter(([key]) => key === prefix)).toHaveLength(1);
    await runtime.reconcile("poll", { track: async work => await work });
    expect(listed()).toEqual(["/repos/acme/app-1/pulls", "/repos/acme/new/pulls"]);
  });

  it("keeps an explicit allow list and never reads installations", async () => {
    const read = vi.fn(async () => [installed("acme/other")]);
    const repositories = babysitterRepositories({ repository: { allow: ["Acme/App"] } }, read);
    expect(repositories.source).toBe("allow");
    await expect(repositories.current()).resolves.toEqual(["acme/app"]);
    expect(repositories.observe("pull_request", { repository: { full_name: "acme/other" }, installation: { id: 1 } })).toBe(false);
    expect(hasRepository(repositories.known(), "acme/app")).toBe(true);
    expect(hasRepository(repositories.known(), "acme/other")).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(() => babysitterRepositories({ repository: { allow: ["not a repository"] } }, read)).toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_REPOSITORIES_INVALID" }));
  });

  it("serves every installed repository except archived and denied ones", async () => {
    const read = vi.fn(async () => [installed("acme/app"), installed("Acme/Docs"), installed("acme/old", true), installed("acme/private")]);
    const repositories = babysitterRepositories({ repository: { deny: ["Acme/Private"] } }, read);
    expect(repositories.source).toBe("installations");
    await expect(repositories.current()).resolves.toEqual(["acme/app", "acme/docs"]);
    expect(hasRepository(repositories.known(), "acme/private")).toBe(false);
    expect(hasRepository(repositories.known(), "acme/old")).toBe(false);
  });

  it("replaces an aborted refresh and ignores its late result", async () => {
    const first = deferred<ReturnType<typeof installed>[]>();
    const read = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce([installed("acme/new")]);
    const repositories = babysitterRepositories({}, read);
    const controller = new AbortController();
    const refresh = repositories.current(controller.signal);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    controller.abort();
    await expect(refresh).rejects.toMatchObject({ name: "AbortError" });
    await expect(repositories.current()).resolves.toEqual(["acme/new"]);
    first.resolve([installed("acme/old")]);
    await first.promise;
    expect(repositories.known()).toEqual(["acme/new"]);
  });

  it("reads installations again after the TTL or an installation event", async () => {
    let now = 0;
    let list = [installed("acme/app")];
    const read = vi.fn(async () => list);
    const repositories = babysitterRepositories({}, read, { ttlMs: 1000, now: () => now });
    await repositories.current();
    list = [installed("acme/app"), installed("acme/docs")];
    now = 999;
    await expect(repositories.current()).resolves.toEqual(["acme/app"]);
    now = 1000;
    await expect(repositories.current()).resolves.toEqual(["acme/app", "acme/docs"]);
    expect(read).toHaveBeenCalledTimes(2);

    expect(repositories.observe("installation_repositories", { action: "removed", repositories_removed: [{ full_name: "acme/docs" }] })).toBe(true);
    expect(repositories.known()).toEqual(["acme/app"]);
    expect(repositories.observe("installation_repositories", { action: "added", repositories_added: [{ full_name: "acme/new" }] })).toBe(true);
    expect(repositories.known()).toEqual(["acme/app", "acme/new"]);
    list = [installed("acme/app"), installed("acme/new")];
    await expect(repositories.current()).resolves.toEqual(["acme/app", "acme/new"]);
    expect(read).toHaveBeenCalledTimes(3);
    expect(repositories.observe("installation", { action: "deleted", repositories: [{ full_name: "acme/app" }, { full_name: "acme/new" }] })).toBe(true);
    expect(repositories.known()).toEqual([]);
  });

  it("adds a repository whose signed delivery arrives before the list has it", () => {
    const repositories = babysitterRepositories({ repository: { deny: ["acme/private"] } }, async () => []);
    expect(repositories.observe("pull_request", { repository: { full_name: "Acme/App" }, installation: { id: 1 } })).toBe(true);
    expect(repositories.observe("pull_request", { repository: { full_name: "acme/app" }, installation: { id: 1 } })).toBe(false);
    expect(repositories.observe("pull_request", { repository: { full_name: "acme/private" }, installation: { id: 1 } })).toBe(false);
    expect(repositories.observe("pull_request", { repository: { full_name: "acme/old", archived: true }, installation: { id: 1 } })).toBe(false);
    expect(repositories.known()).toEqual(["acme/app"]);
  });

  it("keeps the last list when the installation read fails", async () => {
    let fail = false;
    const repositories = babysitterRepositories({}, async () => {
      if (fail) throw new Error("GitHub is down");
      return [installed("acme/app")];
    }, { ttlMs: 0 });
    await repositories.current();
    fail = true;
    await expect(repositories.current()).rejects.toThrow("GitHub is down");
    expect(repositories.known()).toEqual(["acme/app"]);
  });

  it("lets the inbox admit deliveries from a repository that joins later", async () => {
    const repositories = babysitterRepositories({}, async () => []);
    const inbox = openInbox({ repositories: () => repositories.known() });
    const delivery = { action: "opened", repository: { full_name: "acme/app" }, installation: { id: 1 }, pull_request: { number: 7, state: "open", head: { sha: "a".repeat(40), ref: "fix" }, base: { ref: "main" }, user: { login: "octocat" } } };
    await expect(inbox.ingest("before", "pull_request", delivery)).resolves.toMatchObject({ ignored: true, reason: "repository not configured" });
    repositories.observe("pull_request", delivery);
    await expect(inbox.ingest("after", "pull_request", delivery)).resolves.toMatchObject({ queued: [7] });
    expect((await inbox.all()).map(snapshot => `${snapshot.repository}#${snapshot.number}`)).toEqual(["acme/app#7"]);
    repositories.observe("installation_repositories", { repositories_added: [{ full_name: "acme/docs" }], repositories_removed: [delivery.repository] });
    await expect(inbox.ingest("removed", "pull_request", delivery)).resolves.toMatchObject({ ignored: true, reason: "repository not configured" });
    await expect(inbox.all()).resolves.toEqual([]);
  });

  it("reads in-place changes from custom repository sources", async () => {
    const names = ["acme/app"];
    const inbox = openInbox({ repositories: () => names });
    const delivery = { repository: { full_name: "acme/app" }, issue: { number: 7 }, comment: { body: "test" } };
    await expect(inbox.ingest("initial", "issue_comment", delivery)).resolves.not.toMatchObject({ reason: "repository not configured" });
    names[0] = "acme/docs";
    await expect(inbox.ingest("removed", "issue_comment", delivery)).resolves.toMatchObject({ reason: "repository not configured" });
  });
});
