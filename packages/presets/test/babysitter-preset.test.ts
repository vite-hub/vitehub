import * as buildRevisions from "../src/internal/build-revision.ts";
import { createCheckWait } from "../src/babysitter/wait.ts";
import { babysitterActivity } from "../src/babysitter/inbox/status-delivery.ts";
import { babysitterBudgetWindows, resolveBabysitterAdmissionLimits, type BabysitterAdmissionResult } from "../src/babysitter/admission.ts";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { fixtureSession, type OpenFixtureOptions } from "../../agent/test/fixtures/harness-session.ts";

const openSession = vi.hoisted(() => vi.fn());
const inspectProvider = vi.hoisted(() => vi.fn());
function quotaTurn(reason: string) {
  return {
    id: "quota-turn",
    events: { async *[Symbol.asyncIterator]() {
      yield { type: "terminal", outcome: "failed", reason };
    } },
  };
}

const threadComment = { databaseId: 501, body: "Review feedback", author: { login: "reviewer", __typename: "User" }, createdAt: "2026-11-07T00:00:00Z", url: "https://github.com/acme/app/pull/12#discussion_r501" };
vi.mock("../../agent/src/internal/driver-harness.ts", () => ({ driverHarness: () => ({ open: openSession, inspect: inspectProvider }) }));
vi.mock("../../agent/src/internal/provider-runtime-packages.ts", () => ({
  resolveInstalledProviderExecutable: () => "/bin/true",
}));

vi.mock("../src/github/repair.ts", async importOriginal => ({
  ...await importOriginal<typeof import("../src/github/repair.ts")>(),
  prepareGitHubRepairBase: vi.fn(async () => {}),
}));
const sandboxDefinitions = vi.hoisted(() => vi.fn());
const remoteSandboxes = vi.hoisted(() => new Map<string, { path: string; closed: boolean }>());
vi.mock("@vite-hub/sandbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vite-hub/sandbox")>();
  const useSandbox: typeof actual.useSandbox = (id, options = {}) => {
    sandboxDefinitions(options);
    const sandbox = actual.useSandbox(id, options);
    let copied: ReturnType<typeof actual.useSandbox> | undefined;
    const remote = async () => {
      const [, plan] = await sandbox.plan();
      const target = remoteSandboxes.get(plan?.workspace.path ?? "");
      if (target) copied ??= actual.useSandbox(id, { ...options, cwd: target.path });
      return target;
    };
    return {
      ...sandbox,
      async plan() {
        const target = await remote();
        if (!target || !copied) return await sandbox.plan();
        const [error, plan] = await copied.plan();
        return error ? [error, undefined] : [undefined, { ...plan, runtime: "crabbox" }];
      },
      async open(openOptions) {
        const target = await remote();
        if (!target || !copied) return await sandbox.open(openOptions);
        const [error, session] = await copied.open(openOptions);
        if (error) return [error, undefined];
        return [undefined, { ...session, async close() { target.closed = true; await session.close(); } }];
      },
      async close() {
        await sandbox.close();
        await copied?.close();
      },
    };
  };
  return { ...actual, useSandbox };
});

import { type AgentDriverCapacityOptions, agentWithColocatedInstructions, codexDriver, defineAgent, defineCapability, loadAgent } from "@vite-hub/agent";
import { babysitter, codeReviewInstructions, resolveBabysitterLifecycleFilter } from "../src/babysitter.ts";
import { BabysitterPlacementCapacityError, type BabysitterPlacement } from "../src/babysitter.ts";
import { babysitterRepositories, type BabysitterRepositories } from "../src/babysitter/repositories.ts";
import { codeReviewMissing, recordCodeReview } from "../src/babysitter/code-review.ts";
import { boundedMergeReady } from "../src/babysitter/merge-ready.ts";
import { createBabysitterRuntime, isProviderRateLimit } from "../src/babysitter/server.ts";
import { createPullRequestWorkspaces, type PullRequestWorkspaces } from "../src/babysitter/pr-workspaces.ts";
import { agentDiagnostics } from "../../agent/src/agent-diagnostics.ts";
import { agentSettings } from "@vite-hub/agent";
import { github as githubChannel } from "@vite-hub/channels/adapters"
import { agentForgeChannel } from "@vite-hub/agent/channels"
;
import { readForgeAccess } from "../../agent/src/internal/forge-access.ts";
import { approvedIfOutside, feedbackFingerprints, liveMergeReadiness, mergeReviewEvidenceKey, resolveBabysitterMerge } from "../src/babysitter/merge.ts";
import * as githubRuns from "../src/github/pull-requests.ts";
import { commitGitHubPullRequestWorkspace, prepareGitHubRepairBase } from "../src/github/repair.ts";
import * as githubInstalls from "../src/github/install.ts";
import { agentInvocationId } from "@vite-hub/agent";
import type { GitHubHost } from "../src/github/index.ts";
import { RateLimitedError } from "@vite-hub/forge";
import { githubError, githubForge, type GitHubTestRequest } from "./fixtures/github-forge.ts";

const hostedConsoleLink = (project: string, path: string): string => `https://console.vitehub.dev/open?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`;

const roots: string[] = [];
afterEach(async () => {
  vi.clearAllMocks();
  inspectProvider.mockReset();
  remoteSandboxes.clear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const testHostLogin = "repair-bot";

async function fixture(autoMerge = false, discovered = false, preset: { number?: number; resolveAfterPush?: string; operationInputs?: Record<string, unknown>[]; expectedOperationErrorAt?: number; operationCount?: number; inboxPath?: string; activityBarrier?: Promise<void>; verifyHostIdentity?: boolean; allowOperationAfterAdmission?: boolean; remoteSandbox?: boolean; sandboxCheckout?: boolean; sandbox?: boolean; actionsDenied?: boolean; admission?: () => Promise<Pick<BabysitterAdmissionResult, "accepting" | "hostOnly" | "reason" | "retryAt" | "detail">>; agentName?: string; result?: Record<string, unknown>; merge?: unknown; driver?: string; mergeableState?: string; title?: string; draft?: boolean; authorAssociation?: string; baseBranchHead?: string; base?: string; parents?: unknown[]; stack?: unknown; postPushGraceMs?: number; providerRetryDelayMs?: number; mentionAllowlist?: string[]; options?: Record<string, unknown>; driverEnv?: Record<string, string>; gitWorkspace?: boolean; placement?: BabysitterPlacement; workspaces?: PullRequestWorkspaces; providerResumes?: boolean; repositories?: BabysitterRepositories; localPaused?: () => boolean; hostCapacity?: Parameters<typeof createBabysitterRuntime>[0]["hostCapacity"]; concurrency?: number; workerCapacity?: AgentDriverCapacityOptions } = {}) {
  const number = preset.number ?? 12;
  const others = new Map<number, string>();
  const root = await mkdtemp(join(tmpdir(), "vitehub-babysitter-preset-"));
  roots.push(root);
  let placedSandbox = false;
  const placement = preset.placement && {
    ...preset.placement,
    place: async (pullRequest: { repository: string; number: number }) => {
      const lease = await preset.placement!.place(pullRequest);
      placedSandbox = Boolean(lease.sandbox);
      return lease;
    },
  };
  const checkout = join(root, "checkout");
  await mkdir(checkout);
  await writeFile(join(checkout, "source.ts"), "export const value = 1\n");
  let head = "a".repeat(40);
  let baseHead = "c".repeat(40);
  let compareStatus = "behind";
  const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)("git", ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args])).stdout.trim();
  let remoteSandbox: { path: string; closed: boolean } | undefined;
  if (preset.remoteSandbox) {
    await git(checkout, "init");
    await git(checkout, "add", ".");
    await git(checkout, "commit", "-m", "base");
    head = await git(checkout, "rev-parse", "HEAD");
    remoteSandbox = { path: join(root, "remote"), closed: false };
    await git(root, "clone", checkout, remoteSandbox.path);
    remoteSandboxes.set(checkout, remoteSandbox);
  }
  let pushed = false;
  let checkoutFailure: Error | undefined;
  const checkoutController = new AbortController();
  let abortOperation = false;
  let onAdmission: (() => void | Promise<void>) | undefined;
  let onCheckout: (() => void) | undefined;
  let onRepair: (() => void | Promise<void>) | undefined;
  let beforeResult: (() => void | Promise<void>) | undefined;
  let openPullRequests = true;
  const extraCheckRuns: Record<string, unknown>[] = [];
  const pr = (n = number) => ({
    number: n,
    node_id: `PR_${n}`,
    state: "open",
    draft: preset.draft ?? false,
    title: preset.title ?? "Fix value",
    body: "Repair the exported value.",
    user: { login: "developer" },
    author_association: preset.authorAssociation ?? "MEMBER",
    labels: [{ name: "repair" }],
    head: { sha: head, ref: "fix", repo: { full_name: "acme/app" } },
    base: { sha: baseHead, ref: preset.base ?? "main", repo: { full_name: "acme/app", default_branch: "main", owner: { login: "acme" } } },
    html_url: `https://github.com/acme/app/pull/${n}`,
    mergeable_state: others.get(n) ?? preset.mergeableState ?? "clean",
    ...preset.stack ? { stack: preset.stack } : {},
  });
  const pageInfo = { hasNextPage: false, endCursor: null };
  const graphSnapshot = (n = number) => ({
    repository: {
      autoMergeAllowed: true,
      squashMergeAllowed: true,
      mergeCommitAllowed: true,
      rebaseMergeAllowed: true,
      deleteBranchOnMerge: false,
      pullRequest: {
        id: `PR_${n}`,
        number: n,
        state: "OPEN",
        isDraft: preset.draft ?? false,
        headRefOid: head,
        headRefName: "fix",
        baseRefName: "main",
        baseRefOid: baseHead,
        title: preset.title ?? "Fix value",
        body: "Repair the exported value.",
        author: { login: "developer", __typename: "User" },
        authorAssociation: preset.authorAssociation ?? "MEMBER",
        isCrossRepository: false,
        headRepository: { nameWithOwner: "acme/app" },
        labels: { nodes: [{ name: "repair" }], pageInfo },
        reviewDecision: "APPROVED",
        autoMergeRequest: null,
        latestOpinionatedReviews: { nodes: [], pageInfo },
      },
    },
  });
  const command = vi.fn(async (args: string[], request?: { signal?: AbortSignal }) => {
    const text = args.join(" ");
    const requested = Number(/(?:^| )number=(\d+)(?: |$)/.exec(text)?.[1] ?? /repos\/acme\/app\/(?:pulls|issues)\/(\d+)/.exec(text)?.[1] ?? number);
    if (preset.actionsDenied && text.includes("/actions/runs/")) throw new Error("HTTP 403: Actions permission denied");
    if (text.includes("enablePullRequestAutoMerge"))
      return {
        stdout: JSON.stringify({
          data: { enablePullRequestAutoMerge: { pullRequest: { id: `PR_${number}`, state: "OPEN", headRefOid: head, autoMergeRequest: { enabledAt: "2026-09-13T00:00:00Z" } } } },
        }),
        stderr: "",
      };
    if (args.includes("graphql")) {
      if (text.includes("ReviewThreadOutcomeComments")) return { stdout: JSON.stringify({ data: { viewer: { login: "repair-bot" }, node: { comments: { nodes: [], pageInfo } } } }), stderr: "" };
      if (abortOperation && !text.includes("reviewThreads")) {
        checkoutController.abort(new DOMException("Checkout cancelled", "AbortError"));
        request?.signal?.throwIfAborted();
      }
      if (text.includes("BabysitterOpenPullRequests")) {
        const nodes = [number, ...others.keys()].map(n => pr(n)).map(current => ({
          number: current.number, title: current.title, isDraft: current.draft, headRefOid: current.head.sha, headRefName: current.head.ref,
          baseRefName: current.base.ref, baseRefOid: current.base.sha, mergeable: "MERGEABLE", updatedAt: "2026-10-01T00:00:00Z", url: current.html_url,
          authorAssociation: preset.authorAssociation ?? "MEMBER", totalCommentsCount: 0, author: current.user, headRepository: { nameWithOwner: "acme/app" },
          labels: { nodes: current.labels }, commits: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { nodes: [] },
        }));
        return { stdout: JSON.stringify({ data: { r0: { pullRequests: { nodes: openPullRequests ? nodes : [], pageInfo } } } }), stderr: "" };
      }
      const data = text.includes("reviewThreads")
        ? { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo } } } }
        : graphSnapshot(requested);
      if (!text.includes("reviewThreads")) await onAdmission?.();
      return { stdout: JSON.stringify({ data }), stderr: "" };
    }
    if (text.includes("-X PUT") && text.includes("/merge")) return { stdout: JSON.stringify({ status: "merged", details: { sha: "b".repeat(40) } }), stderr: "" };
    if (text.includes("/rules/branches/")) {
      const rule = {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "test" }] },
      };
      return {
        stdout: `${JSON.stringify(rule)}\n${JSON.stringify(rule)}`,
        stderr: "",
      };
    }
    if (text.includes("-X PATCH")) return { stdout: JSON.stringify(pr(requested)), stderr: "" };
    const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
    if (/\/comments\/\d+\/replies$/.test(path)) return { stdout: JSON.stringify({ id: 900, body: args.find(arg => arg.startsWith("body="))?.slice(5) ?? "", user: { login: "repair-bot", type: "Bot" }, created_at: "2026-11-07T00:00:00Z", html_url: "https://github.com/acme/app/pull/12#discussion_r900" }), stderr: "" };
    if (/^repos\/acme\/app\/branches\/[^/]+$/.test(path)) return { stdout: JSON.stringify({ name: pr().base.ref, protected: false }), stderr: "" };
    if (path.includes("pulls?state=all&head="))
      return { stdout: (preset.parents ?? []).map((value) => JSON.stringify(value)).join("\n"), stderr: "" };
    if (path === "repos/acme/app")
      return { stdout: JSON.stringify({ id: 1, node_id: "R_1", name: "app", full_name: "acme/app", owner: { login: "acme", type: "Organization" }, private: false, default_branch: "main", html_url: "https://github.com/acme/app", delete_branch_on_merge: false, allow_squash_merge: true, allow_merge_commit: true, allow_rebase_merge: true }), stderr: "" };
    if (path.startsWith("repos/acme/app/compare/"))
      return { stdout: JSON.stringify({ status: compareStatus, behind_by: compareStatus === "ahead" ? 0 : 1 }), stderr: "" };
    if (path.startsWith("repos/acme/app/git/ref/heads/"))
      return { stdout: JSON.stringify({ ref: `refs/heads/${pr().base.ref}`, object: { type: "commit", sha: preset.baseBranchHead ?? pr().base.sha } }), stderr: "" };
    const data =
      path.includes("pulls?state") ? [number, ...others.keys()].map(n => pr(n))
        : path === `repos/acme/app/pulls/${requested}`
        ? [pr(requested)]
        : path.includes("/reviews?")
          ? preset.merge ? [] : [
              {
                id: 41,
                body: "Fix value",
                user: { login: "new-review-bot[bot]", type: "Bot" },
                state: "COMMENTED",
                commit_id: head,
              },
            ]
          : path.includes("check-runs")
            ? [
                {
                  id: 1,
                  name: "test",
                  head_sha: head,
                  status: pushed ? "in_progress" : "completed",
                  conclusion: pushed ? null : preset.actionsDenied ? "failure" : "success",
                  ...(preset.actionsDenied ? { app: { slug: "github-actions" }, html_url: "https://github.com/acme/app/actions/runs/1/job/1" } : {}),
                },
                ...extraCheckRuns,
              ]
            : [];
    return { stdout: data.map((value) => JSON.stringify(value)).join("\n"), stderr: "" };
  });
  let workerDirectory: string | undefined;
  const prepare = vi.fn(async (directory: string, _options?: { complete?: boolean; restoreInstructions?: boolean }) => {
    workerDirectory = directory;
    if (preset.gitWorkspace) await promisify(execFile)("git", ["init", "--quiet", directory]);
  });
  const commit = vi.fn(async (directory: string, input: { message: string; paths: string[] }) => remoteSandbox
    ? await commitGitHubPullRequestWorkspace(directory, input, { expectedHead: head })
    : head);
  const push = vi.fn(async (_target?: string, _options?: { signal?: AbortSignal, beforePush?: (head?: string) => void | Promise<void>, afterPush?: (head: string) => void | Promise<void> }) => {
    pushed = true;
    if (remoteSandbox) {
      expect(remoteSandbox.closed).toBe(false);
      head = await git(remoteSandbox.path, "rev-parse", "HEAD");
      expect(await git(checkout, "rev-parse", "HEAD")).toBe(head);
      expect(await git(checkout, "show", "HEAD:source.ts")).toContain("value = 2");
    } else head = "b".repeat(40);
    return head;
  });
  const singleRecord = /^repos\/[^/]+\/[^/]+(?:\/pulls\/\d+(?:\/merge(?:-async(?:\/[^/]+)?)?)?|\/git\/ref\/.+|\/git\/trees\/.+|\/git\/blobs\/.+|\/contents\/.+|\/issues\/\d+|\/collaborators\/[^/]+\/permission|\/actions\/runs\/\d+|\/actions\/jobs\/\d+|\/issues\/comments\/\d+|\/branches\/.+|\/compare\/.+)?$/;
  const { provider } = await githubForge(async (request: GitHubTestRequest) => {
    const path = `${request.path.slice(1)}${request.url.search}`;
    const input = request.path === "/graphql" ? request.variables : request.body;
    const fields = typeof input === "object" && input !== null
      ? Object.entries(input).map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
      : [];
    const args = request.path === "/graphql"
      ? ["api", "graphql", request.query ?? "", ...fields]
      : ["api", ...(request.method === "GET" ? [] : ["-X", request.method]), path, ...fields];
    try {
      const result = await command(args, { signal: request.signal });
      if (request.path.endsWith("/logs")) return result.stdout;
      const values: unknown[] = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
      if (request.path === "/graphql") {
        const first = values[0];
        return typeof first === "object" && first !== null && "data" in first ? first.data : first;
      }
      const [only] = values;
      if (values.length === 1 && typeof only === "object" && only !== null && "total_count" in only) return only;
      if (request.path.endsWith("/check-runs")) return { total_count: values.length, check_runs: values };
      if (request.path.endsWith("/jobs")) return { total_count: values.length, jobs: values };
      if (request.path.endsWith("/status")) return { state: "success", total_count: values.length, statuses: values };
      if (request.method !== "GET" || singleRecord.test(request.path.slice(1))) return values[0] ?? {};
      return values;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message === "rate limited") return Response.json({ message }, { status: 429, headers: { "retry-after": "60" } });
      const status = Number(/HTTP\s+(\d{3})/i.exec(message)?.[1] ?? 500);
      const body = typeof error === "object" && error !== null && "stdout" in error && typeof error.stdout === "string" ? error.stdout : undefined;
      return body ? new Response(body, { status, headers: { "content-type": "application/json" } }) : githubError(status, message);
    }
  });
  const github: GitHubHost = {
    identity: () => testHostLogin,
    forge: async () => provider,
    channel: (options) => {
      const channel = agentForgeChannel(githubChannel({ ...options, app: { token: async (_context, scope) => (await github.access(scope)).token } }));
      if (!channel) throw new Error("github() returns a forge Channel");
      expect(readForgeAccess(channel)).toBeDefined();
      if (preset.activityBarrier) channel.activity = { update: async () => { await preset.activityBarrier; } };
      return channel;
    },
    environment: async () => {
      throw new Error("Worker must not resolve GitHub credentials");
    },
    access: async () => {
      throw new Error("Worker must not resolve GitHub credentials");
    },
    rateLimit: () => undefined,
    withPullRequestCheckout: async (_pr, run) => {
      onCheckout?.();
      const result = await run({
        path: checkout,
        prepareWorkspace: prepare,
        commitRepair: commit,
        push,
        signal: checkoutController.signal,
        env: { GIT_AUTHOR_NAME: "Repair bot", GIT_AUTHOR_EMAIL: "repair@example.test", GIT_COMMITTER_NAME: "Repair bot", GIT_COMMITTER_EMAIL: "repair@example.test", GH_TOKEN: "host-secret" },
        token: "host-secret",
      } as Parameters<Parameters<GitHubHost["withPullRequestCheckout"]>[1]>[0]);
      if (checkoutFailure) throw checkoutFailure;
      return result;
    },
  };
  const errors = vi.fn();
  const events = vi.fn();
  const agent = agentWithColocatedInstructions(defineAgent({
    ...(discovered ? {} : { name: "babysitter" }),
    extends: babysitter,
    capabilities: [defineCapability({
      id: "internal-check",
      tools: {
        internalCheck: {
          description: "Check the internal API contract.",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          execute: () => ({ checked: true }),
        },
      },
    })] as never,
    options: { filter: { labels: { allow: ["repair"] } }, merge: (preset.merge ?? (autoMerge ? "auto" : false)) as false, ...(preset.driver ? { driver: preset.driver as "codex" } : {}), ...(preset.mentionAllowlist ? { mentionAllowlist: preset.mentionAllowlist } : {}), ...(placement ? { placement } : {}), ...(preset.verifyHostIdentity ? { status: { comment: false, checkRun: false } } : {}), ...preset.options },
    ...(preset.sandbox ? { sandbox: { runtime: "trusted-host" as const, requires: ["sh"], ...(preset.sandboxCheckout ? { checkout: { remote: "https://github.com/acme/other.git", ref: "main", sha: "d".repeat(40) } } : {}) } } : {}),
    driver: codexDriver({ model: "regular-model", ...(preset.workspaces?.resumeThreads ? { sessionStorePath: join(root, "sessions.sqlite") } : {}), ...(preset.sandbox || preset.placement ? { providerSettings: { binaryPath: "/bin/true" } } : {}), ...(preset.workerCapacity ? { capacity: preset.workerCapacity } : {}), env: { GH_TOKEN: "must-not-leak", OPENAI_API_KEY: "provider-only", ...preset.driverEnv } }),
  }), "Preserve the documented API contract.");
  const runtime = createBabysitterRuntime({
    agent: discovered ? await loadAgent("babysitter", { babysitter: async () => ({ default: agent }) }) : agent,
    ...(discovered ? { agentName: preset.agentName ?? "babysitter" } : {}),
    github,
    inboxPath: preset.inboxPath ?? join(root, "inbox.sqlite"),
    repositories: preset.repositories ?? ["acme/app"],
    concurrency: preset.concurrency ?? 1,
    activityAuthors: preset.activityBarrier || preset.verifyHostIdentity ? [testHostLogin] : ["vitehub-agent"],
    admission: preset.admission,
    localPaused: preset.localPaused,
    error: errors,
    event: events,
    ...(preset.postPushGraceMs === undefined ? {} : { postPushGraceMs: preset.postPushGraceMs }),
    ...(preset.providerRetryDelayMs === undefined ? {} : { providerRetryDelayMs: preset.providerRetryDelayMs }),
    mergeabilityRetryDelayMs: 1,
    ...(preset.workspaces ? { workspaces: preset.workspaces } : {}),
    ...(preset.hostCapacity ? { hostCapacity: preset.hostCapacity } : {}),
  });
  const passes: Array<{ tools: string[]; descriptions: Record<string, string | undefined>; schemas: Record<string, unknown>; prompt: string; session: string; instructions: string; runtimeMode: string | undefined; approvalPolicy: string | undefined; install?: string; environment?: NodeJS.ProcessEnv }> = [];
  const operationResults: unknown[] = [];
  const cwds: Array<string | undefined> = [];
  const models: Array<string | undefined> = [];
  let operation: "reviewCommit" | "refreshDependencies" | "checkDependencies" | "readFeedback" | "readRepairState" | "resolveReviewThread" | "commitRepair" | "pushRepair" | "requestAutoMerge" | "updatePullRequest" | "readBaseCheckEvidence" | "readCheckLogs" | "readBaseCheckLogs" | undefined;
  let operationArguments: Record<string, unknown> = {};
  openSession.mockImplementation(async (options: OpenFixtureOptions) => {
    const { threadId, runtimeMode, approvalPolicy } = options;
    cwds.push(options.cwd);
    models.push(options.model);
    const launchArgs = String(options.settings.launchArgs ?? "");
    const configuredEndpoint = launchArgs.match(/mcp_servers\.vitehub-invocation\.url=("[^"]+")/)?.[1];
    const mcp = await options.mcp?.() ?? (configuredEndpoint
      ? { endpoint: JSON.parse(configuredEndpoint), authorizationHeader: `Bearer ${options.environment.VITEHUB_MCP_BEARER_TOKEN}` }
      : undefined);
    const developerInstructions = /-c "developer_instructions=((?:[^"\\]|\\.)*)"/.exec(launchArgs)?.[1];
    const launchedInstructions: string | undefined = developerInstructions === undefined ? undefined : JSON.parse(developerInstructions.replace(/\\(["\\$`])/g, "$1"));
    const session = fixtureSession(options, async prompt => {
      if (!mcp) throw new Error("Missing repair tools");
      const client = new Client({ name: "babysitter-test", version: "1" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(mcp.endpoint), {
          requestInit: { headers: { Authorization: mcp.authorizationHeader } },
        }),
      );
      try {
        const listedTools = (await client.listTools()).tools;
        const customCheck = await client.callTool({ name: "internalCheck", arguments: {} });
        expect(customCheck.isError, JSON.stringify(customCheck)).not.toBe(true);
        passes.push({
          tools: listedTools.map((tool) => tool.name),
          descriptions: Object.fromEntries(listedTools.map((tool) => [tool.name, tool.description])),
          schemas: Object.fromEntries(listedTools.map((tool) => [tool.name, tool.inputSchema])),
          prompt,
          session: threadId,
          instructions: preset.sandbox || placedSandbox ? "Sandbox Home instructions" : launchedInstructions ?? await readFile(join(workerDirectory!, "AGENTS.md"), "utf8"),
          runtimeMode,
          approvalPolicy,
          install: preset.sandbox || placedSandbox ? undefined : await readFile(join(workerDirectory!, ".git", "vitehub-install.json"), "utf8").catch(() => undefined),
          environment: options.environment,
        });
        if (operation === "commitRepair" && remoteSandbox) {
          await writeFile(join(remoteSandbox.path, "source.ts"), "export const value = 2\n");
        }
        if (operation === "pushRepair" && remoteSandbox) {
          await writeFile(join(remoteSandbox.path, "source.ts"), "export const value = 2\n");
          await git(remoteSandbox.path, "commit", "-am", "repair");
        }
        if (operation) {
          await onRepair?.();
          for (let count = 0; count < (preset.operationCount ?? 1); count++) {
            const result = await client.callTool({ name: operation, arguments: preset.operationInputs?.[count] ?? operationArguments });
            operationResults.push(result);
            if (preset.expectedOperationErrorAt === count || onAdmission && !preset.allowOperationAfterAdmission) expect(result.isError, JSON.stringify(result)).toBe(true);
            else if (!checkoutController.signal.aborted) expect(result.isError, JSON.stringify(result)).not.toBe(true);
          }
        }
        if (preset.resolveAfterPush) {
          await runtime.inbox.ingest("push-before-resolution", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: pr() });
          const result = await client.callTool({ name: "resolveReviewThread", arguments: { id: preset.resolveAfterPush, outcome: "fixed" } });
          expect(result.isError, JSON.stringify(result)).not.toBe(true);
        }
      } finally {
        await client.close();
      }
      await beforeResult?.();
    }, JSON.stringify(preset.result ?? {
      disposition: "park",
      text: "Repair checked. Waiting for checks.",
    }));
    return preset.workspaces?.resumeThreads
      ? { ...session, cursor: "pr-cursor", resumed: preset.providerResumes && options.cursor === "pr-cursor" }
      : session;
  });
  async function reconcile(expectedError?: string) {
    const tracked: Promise<unknown>[] = [];
    await runtime.reconcile("test", {
      track: (value) => {
        tracked.push(value);
      },
    } as Parameters<typeof runtime.reconcile>[1]);
    await Promise.all(tracked);
    if (expectedError) {
      expect(errors).toHaveBeenCalledExactlyOnceWith(expectedError, expect.anything(), expect.anything());
    } else if (!checkoutFailure || checkoutFailure.name === "AbortError" || checkoutFailure.name === "ForgeNetworkError" || checkoutFailure instanceof RateLimitedError)
      expect(errors.mock.calls).toEqual([]);
    else expect(errors).toHaveBeenCalledOnce();
  }
  return {
    checkout,
    runtime,
    reconcile,
    passes,
    cwds,
    models,
    operationResults,
    errors,
    events,
    commit,
    advanceBase: (sha: string) => { baseHead = sha },
    compareBase: (status: string) => { compareStatus = status },
    advanceHead: (sha: string) => { head = sha },
    push,
    prepare,
    command,
    choose: (value: typeof operation, args: Record<string, unknown> = {}) => {
      operation = value;
      operationArguments = args;
    },
    pr,
    openPullRequest: async (n: number, mergeableState = "clean") => {
      others.set(n, mergeableState);
      await runtime.inbox.ingest(`open-${n}`, "pull_request", { repository: { full_name: "acme/app" }, action: "opened", pull_request: pr(n) });
    },
    failCheckout: (error: Error) => { checkoutFailure = error },
    abortOnOperation: () => { abortOperation = true },
    onAdmission: (callback: () => void | Promise<void>) => { onAdmission = callback },
    onCheckout: (callback: () => void) => { onCheckout = callback },
    onRepair: (callback: () => void | Promise<void>) => { onRepair = callback },
    beforeResult: (callback: () => void | Promise<void>) => { beforeResult = callback },
    closeOnGitHub: () => { openPullRequests = false },
    reportCheckRun: (run: Record<string, unknown>) => { extraCheckRuns.push(run) },
  };
}

describe("Babysitter preset runtime", () => {
  it("discovers open pull requests in every installed repository without an allow list", async () => {
    const read = vi.fn(async () => [{ repository: "acme/app", installationId: 1, archived: false }, { repository: "acme/archive", installationId: 1, archived: true }]);
    const f = await fixture(false, false, { repositories: babysitterRepositories({}, read) });
    try {
      await f.reconcile();
      expect(read).toHaveBeenCalledOnce();
      expect(f.runtime.repositories.known()).toEqual(["acme/app"]);
      expect(await f.runtime.inbox.get("acme/app", 12)).toBeDefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it("retries a direct-source worker blocker only when its source revision changes", async () => {
    vi.stubGlobal("__VITEHUB_PRESETS_BUILD_REVISION__", undefined);
    const revision = vi.spyOn(buildRevisions, "presetsBuildRevision").mockReturnValue("source-first");
    const result = { disposition: "park", wait: { kind: "external", reason: "Provide writable .git metadata." }, text: "Cannot commit because .git is read-only." };
    const first = await fixture(false, false, { result });
    const inboxPath = join(first.checkout, "..", "inbox.sqlite");
    const admission = async (): Promise<BabysitterAdmissionResult> => ({ accepting: false, accounting: "best-effort-retained-journal",
      limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" }, reason: "test" });
    try {
      await first.reconcile();
      await first.runtime.inbox.close();
      const unchanged = await fixture(false, false, { inboxPath, admission });
      try { await unchanged.reconcile(); expect((await unchanged.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting"); }
      finally { await unchanged.runtime.inbox.close(); }
      revision.mockReturnValue("source-second");
      const upgraded = await fixture(false, false, { inboxPath, admission });
      try {
        await upgraded.reconcile();
        expect((await upgraded.runtime.inbox.get("acme/app", 12))?.status).toBe("ready");
        expect(upgraded.passes).toHaveLength(0);
      } finally { await upgraded.runtime.inbox.close(); }
    } finally { await first.runtime.inbox.close(); revision.mockRestore(); vi.unstubAllGlobals(); }
  });

  it("retries an unversioned Agent worker blocker once per package build", async () => {
    const result = { disposition: "park", wait: { kind: "external", reason: "Provide writable .git metadata." }, text: "Cannot commit because .git is read-only." };
    vi.stubGlobal("__VITEHUB_PRESETS_BUILD_REVISION__", "build-first");
    const first = await fixture(false, false, { result });
    const inboxPath = join(first.checkout, "..", "inbox.sqlite");
    try {
      await first.reconcile();
      expect((await first.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
      expect(first.passes).toHaveLength(1);
    } finally { await first.runtime.inbox.close(); }
    const admission = async (): Promise<BabysitterAdmissionResult> => ({ accepting: false, accounting: "best-effort-retained-journal", limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" }, reason: "test", detail: "Observe recovery with model admission paused" });
    const unchanged = await fixture(false, false, { inboxPath, admission });
    try {
      await unchanged.reconcile();
      expect((await unchanged.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
      expect(unchanged.passes).toHaveLength(0);
    } finally { await unchanged.runtime.inbox.close(); }
    vi.stubGlobal("__VITEHUB_PRESETS_BUILD_REVISION__", "build-second");
    const upgraded = await fixture(false, false, { inboxPath, admission });
    try {
      await upgraded.reconcile();
      expect((await upgraded.runtime.inbox.get("acme/app", 12))?.status).toBe("ready");
      expect(upgraded.passes).toHaveLength(0);
    } finally { await upgraded.runtime.inbox.close(); vi.unstubAllGlobals(); }
  });

  it.each(["commitRepair", "pushRepair"] as const)("allows %s across an unrelated repository push", async operation => {
    const f = await fixture(true);
    f.choose(operation, operation === "commitRepair" ? { message: "repair value", paths: ["source.ts"] } : {});
    f.onRepair(async () => {
      await f.runtime.inbox.ingest("other-branch-pushed", "pull_request", {
        repository: { full_name: "acme/app" }, action: "edited",
        pull_request: { ...f.pr(), base: { ...f.pr().base, sha: "d".repeat(40), repo: { ...f.pr().base.repo, pushed_at: "2026-10-08T20:00:00Z", size: 12345, open_issues_count: 20 } } },
      });
    });
    try {
      await f.reconcile();
      if (operation === "commitRepair") expect(f.commit).toHaveBeenCalledOnce();
      else expect(f.push).toHaveBeenCalledOnce();
    } finally { await f.runtime.inbox.close(); }
  });

  it("releases the active owner slot when durable lease cleanup fails", async () => {
    const f = await fixture(false);
    vi.spyOn(f.runtime.inbox, "release").mockRejectedValueOnce(new Error("temporary state store failure"));
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(f.runtime.workload().running).toBe(0);
      await f.runtime.inbox.ingest("feedback-after-cleanup-failure", "issue_comment", {
        repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
        comment: { id: 700, body: "Please check the new repair requirement.", user: { login: "developer" } },
      });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect(f.runtime.workload().running).toBe(0);
    } finally { await f.runtime.inbox.close(); }
  });

  it("leaves model work queued while the recorded provider quota cooldown runs", async () => {
    const f = await fixture(false);
    const until = Date.now() + 60 * 60_000;
    try {
      await f.runtime.inbox.seed("acme/app", f.pr());
      await f.runtime.inbox.setMeta("provider-quota-blocked-until", until);
      await f.reconcile();
      expect(openSession).not.toHaveBeenCalled();
      expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "ready", lease: null });
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait).toBeUndefined();
      expect(f.events).toHaveBeenCalledWith("babysitter.provider.quota.host_only", expect.objectContaining({ blocked_until: new Date(until).toISOString() }));
      const now = vi.spyOn(Date, "now").mockReturnValue(until + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(openSession).toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("retargets ordinary stack work while a provider quota cooldown blocks models", async () => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents });
    try {
      await f.runtime.inbox.setMeta("provider-quota-blocked-until", Date.now() + 60 * 60_000);
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH"))).toBe(true);
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("rechecks a provider cooldown recorded during owner hydration", async () => {
    const f = await fixture(false);
    const until = Date.now() + 60 * 60_000;
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.includes("/check-runs?"))) await f.runtime.inbox.setMeta("provider-quota-blocked-until", until);
      return await command(args, request);
    });
    try {
      await f.reconcile();
      expect(openSession.mock.calls.length).toBe(0);
      expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "ready", lease: null });
    } finally { await f.runtime.inbox.close(); }
  });

  it("rechecks a provider cooldown recorded during owner hydration after it expires", async () => {
    const f = await fixture(false);
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.includes("/check-runs?"))) await f.runtime.inbox.setMeta("provider-quota-blocked-until", 0);
      return await command(args, request);
    });
    try {
      await f.runtime.inbox.setMeta("provider-quota-blocked-until", Date.now() + 60 * 60_000);
      await f.reconcile();
      expect(openSession.mock.calls.length).toBe(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("rechecks a provider cooldown recorded during owner hydration or workspace preparation", async () => {
    const f = await fixture(false);
    const until = Date.now() + 60 * 60_000;
    const prepare = f.prepare.getMockImplementation()!;
    f.prepare.mockImplementation(async (...args) => {
      const result = await prepare(...args);
      await f.runtime.inbox.setMeta("provider-quota-blocked-until", until);
      return result;
    });
    try {
      await f.reconcile();
      expect(openSession.mock.calls.length).toBe(0);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt).toBe(until);
    } finally { await f.runtime.inbox.close(); }
  });

  it("retargets ordinary stack work while model admission is blocked", async () => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents, admission: async () => ({ accepting: false, accounting: "best-effort-retained-journal", hostOnly: true, reason: "token-budget-hourly", limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" } }) });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH"))).toBe(true);
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["closed", "base", "head", "lease"])("does not retarget a child whose %s changes during parent lookup", async change => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents });
    const command = f.command.getMockImplementation()!;
    let changed = false;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.includes("pulls?state=all&head="))) {
        changed = true;
        if (change === "lease") {
          const snapshot = (await f.runtime.inbox.get("acme/app", 12))!;
          await f.runtime.inbox.release({ snapshot, token: snapshot.lease!, generation: snapshot.generation });
        }
      }
      if (changed && args.includes("repos/acme/app/pulls/12") && !args.includes("PATCH")) {
        const pr = f.pr();
        const current = change === "closed" ? { ...pr, state: "closed" }
          : change === "base" ? { ...pr, base: { ...pr.base, ref: "maintainer-target" } }
          : change === "head" ? { ...pr, head: { ...pr.head, sha: "d".repeat(40) } } : pr;
        return { stdout: JSON.stringify(current), stderr: "" };
      }
      return await command(args, request);
    });
    try {
      await f.reconcile();
      expect(changed).toBe(true);
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH"))).toBe(false);
      expect(f.passes).toHaveLength(0);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("rechecks dynamic host admission after dependency setup, Sandbox=%s", async sandbox => {
    let accepting = true;
    const retryAt = Date.now() + 300_000;
    const admission = vi.fn(async () => ({ accepting, retryAt, accounting: "best-effort-retained-journal" as const, hostOnly: true, reason: "token-budget-hourly" as const, limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" } }));
    const f = await fixture(false, false, { sandbox, admission });
    const installOriginal = githubInstalls.installGitHubPullRequestWorkspace;
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockImplementationOnce(async (...args) => { await installOriginal(...args); accepting = false; });
    try {
      await f.reconcile();
      expect(install).toHaveBeenCalledOnce();
      expect(f.passes).toHaveLength(0);
      expect(admission.mock.calls.length).toBeGreaterThan(1);
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.status).toBe("waiting");
      expect(current.wait?.retryAt).toBe(retryAt);
      expect(current.lease).toBeNull();
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("rechecks Sandbox admission after run metadata preparation", async () => {
    let accepting = true;
    const retryAt = Date.now() + 300_000;
    const admission = vi.fn(async () => ({ accepting, retryAt, accounting: "best-effort-retained-journal" as const, hostOnly: true, reason: "token-budget-hourly" as const, limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" } }));
    const f = await fixture(false, false, { sandbox: true, admission });
    const createOriginal = githubRuns.createGitHubPullRequestRun;
    const createRun = vi.spyOn(githubRuns, "createGitHubPullRequestRun").mockImplementationOnce(async (...args) => { const run = await createOriginal(...args); accepting = false; return run; });
    try {
      await f.reconcile();
      expect(createRun).toHaveBeenCalledOnce();
      expect(f.passes).toHaveLength(0);
      expect(admission.mock.calls.length).toBeGreaterThan(1);
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.status).toBe("waiting");
      expect(current.wait?.retryAt).toBe(retryAt);
      expect(current.lease).toBeNull();
    } finally { createRun.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("keeps a recovery claim parked when admission permits only host work", async () => {
    const f = await fixture(false, false, { admission: async () => ({ accepting: false, accounting: "best-effort-retained-journal", hostOnly: true, reason: "token-budget-hourly", limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" } }) });
    try {
      await f.runtime.inbox.seed("acme/app", f.pr());
      const [claim] = await f.runtime.inbox.claim(1);
      await f.runtime.inbox.finish(claim!, { text: "Waiting for CI", wait: createCheckWait(claim!.snapshot, { workerAuthors: new Set(), noFindingsReviews: [] }) });
      const waiting = (await f.runtime.inbox.get("acme/app", 12))!;
      await f.runtime.inbox.wake(waiting, "ci-recovery", { recovery: true });
      await f.reconcile();
      expect(openSession).not.toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.lastResult).toContain("Recovered CI is healthy");
      const healthyWait = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(healthyWait.wait?.retryAt).toBeUndefined();
      expect(await f.runtime.inbox.wake(healthyWait, "new-feedback")).toBe(true);
      expect((await f.runtime.inbox.get("acme/app", 12))?.recoveryHead).toBeUndefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it("keeps permission fallback pending through interruption and consumes it after a durable pass", async () => {
    const f = await fixture(false, false, { actionsDenied: true });
    const key = `ci-permission-fallback:v1:acme/app:${f.pr().head.sha}`;
    try {
      f.failCheckout(new DOMException("interrupted", "AbortError"));
      await f.reconcile();
      expect(await f.runtime.inbox.meta(key)).toHaveProperty("pendingAt");
      expect(await f.runtime.inbox.meta(key)).not.toHaveProperty("consumedAt");
      const restarted = await fixture(false, false, { actionsDenied: true });
      try {
        await restarted.runtime.inbox.setMeta(key, await f.runtime.inbox.meta(key));
        await restarted.reconcile();
        expect(restarted.passes).toHaveLength(1);
        expect(await restarted.runtime.inbox.meta(key)).toHaveProperty("consumedAt");
      } finally { await restarted.runtime.inbox.close(); }
    } finally { await f.runtime.inbox.close(); }
  });

  it("consumes permission fallback after recording a wait across check progress", async () => {
    const f = await fixture(false, false, { actionsDenied: true, result: { disposition: "park", text: "Waiting for checks", wait: { kind: "checks", headSha: "a".repeat(40) } } });
    const key = `ci-permission-fallback:v1:acme/app:${f.pr().head.sha}`;
    const finish = f.runtime.inbox.finish.bind(f.runtime.inbox);
    let changed = false;
    vi.spyOn(f.runtime.inbox, "finish").mockImplementation(async (claim, result) => {
      if (!changed && f.passes.length) {
        changed = true;
        await f.runtime.inbox.ingest("pending-check-during-pass", "check_run", {
          repository: { full_name: "acme/app" }, action: "created",
          check_run: { id: 88, head_sha: f.pr().head.sha, name: "other", status: "in_progress", pull_requests: [{ number: 12 }] },
        });
      }
      return await finish(claim, result);
    });
    try {
      await f.reconcile();
      expect(changed).toBe(true);
      expect(f.passes).toHaveLength(1);
      expect(await f.runtime.inbox.meta(key)).toHaveProperty("consumedAt");
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
    } finally { await f.runtime.inbox.close(); }
  });

  it("processes new feedback after a same-head permission fallback was consumed", async () => {
    const f = await fixture(false, false, { actionsDenied: true });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      await f.runtime.inbox.ingest("new-permission-feedback", "issue_comment", {
        repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
        comment: { id: 73, body: "Please repair the additional validation finding", user: { login: "developer" } },
      });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
    } finally { await f.runtime.inbox.close(); }
  });

  it("retains a worker blocker instead of replacing it with an idle CI permission wait", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const reason = "Host commitRepair repeatedly rejects dependency state despite successful refreshDependencies and repeated focused validation.";
    const f = await fixture(false, false, { actionsDenied: true, result: { disposition: "park", text: reason, wait: { kind: "external", reason } } });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).toBe(reason);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).toBe(reason);
    } finally { await f.runtime.inbox.close(); vi.useRealTimers(); }
  });

  it.each(["commitRepair", "pushRepair"] as const)("keeps %s when the prepared conflict base only moved forward", async operation => {
    const f = await fixture(false, false, { mergeableState: "dirty", allowOperationAfterAdmission: true });
    f.choose(operation, operation === "commitRepair" ? { message: "resolve base conflict", paths: ["source.ts"] } : {});
    f.compareBase("ahead");
    f.onAdmission(() => { f.advanceBase("d".repeat(40)); });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(operation === "commitRepair" ? f.commit : f.push).toHaveBeenCalledOnce();
      const compare = f.command.mock.calls.map(([args]) => args).find(args => args.some(arg => arg.startsWith(`repos/acme/app/compare/${"c".repeat(40)}...${"d".repeat(40)}?per_page=1`)));
      expect(compare).toBeDefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["commitRepair", "pushRepair"] as const)("rejects %s after the prepared conflict base is rewritten", async operation => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { mergeableState: "dirty" });
    f.choose(operation, operation === "commitRepair" ? { message: "resolve base conflict", paths: ["source.ts"] } : {});
    f.compareBase("diverged");
    f.onAdmission(() => { f.advanceBase("d".repeat(40)); });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(f.commit).not.toHaveBeenCalled();
      expect(f.push).not.toHaveBeenCalled();
      const retry = await f.runtime.inbox.get("acme/app", 12);
      expect(retry?.status).toBe("ready");
      expect(retry?.refresh).toBe(true);
      f.choose(undefined);
      vi.setSystemTime(retry!.nextAt + 1);
      await f.reconcile();
      expect((await f.runtime.inbox.get("acme/app", 12))?.pr?.base?.sha).toBe("d".repeat(40));
    } finally { await f.runtime.inbox.close(); vi.useRealTimers(); }
  });

  it("bounds stalled readiness hooks and contains rejection and cancellation", async () => {
    await expect(boundedMergeReady(() => new Promise(() => {}), new AbortController().signal, 5)).resolves.toBe("merge readiness timed out");
    await expect(boundedMergeReady(() => Promise.reject(new Error("offline")), new AbortController().signal)).resolves.toBe("merge readiness check failed");
    const controller = new AbortController();
    const pending = boundedMergeReady(() => new Promise(() => {}), controller.signal);
    controller.abort(new Error("stopped"));
    await expect(pending).resolves.toBe("merge readiness cancelled");
  });

  it("retries a reviewed custom gate without another model pass", async () => {
    let ready = false;
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => ready || "approval pending" }, result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    try {
      await f.reconcile();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.wait?.retryAt).toBeTypeOf("number");
      expect(await f.runtime.inbox.waitsToEvaluate(true)).toHaveLength(1);
      ready = true;
      const now = vi.spyOn(Date, "now").mockReturnValue(waiting!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
    } finally { await f.runtime.inbox.close(); }
  });

  it("merges a reviewed head whose pass parked on an external reason once the merge gate opens", async () => {
    let ready = false;
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => ready || "approval pending" }, result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40), wait: { kind: "external", reason: "Needs approval" } } });
    try {
      await f.reconcile();
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toMatchObject({ version: 2, head: "a".repeat(40) });
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.wait?.retryAt).toBeTypeOf("number");
      ready = true;
      const now = vi.spyOn(Date, "now").mockReturnValue(waiting!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    ["no wake", undefined, true],
    ["checks of a commit that never changes", { kind: "checks", repository: "acme/app", headSha: "e".repeat(40) }, true],
    ["its own pull request", { kind: "pull-request", repository: "acme/app", number: 12 }, true],
    ["another pull request", { kind: "pull-request", repository: "acme/app", number: 13 }, false],
  ] as const)("retries an external wait on %s after two hours unless it waits for another PR", async (_name, wake, retried) => {
    const reason = "Needs a maintainer";
    const f = await fixture();
    const result = JSON.stringify({ disposition: "park", text: reason, wait: { kind: "external", reason, ...wake ? { wake } : {} } });
    const pass = vi.fn(async () => {});
    openSession.mockImplementation(async (options: OpenFixtureOptions) => fixtureSession(options, pass, result));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const started = Date.now();
      await f.reconcile();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.wait).toMatchObject({ kind: "external", reason });
      if (!retried) {
        expect(waiting?.wait?.retryAt).toBeUndefined();
        return;
      }
      const retryAt = started + 2 * 60 * 60_000;
      expect(waiting?.wait?.retryAt).toBe(retryAt);
      vi.setSystemTime(retryAt + 1);
      await f.reconcile();
      expect(pass).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it("retries an exhausted external wait for a service outage without a GitHub event", async () => {
    const reason = "The verification service is unavailable.";
    const f = await fixture(false, false, {
      merge: { strategy: "direct", ready: () => "verification pending" }, options: { noProgressBudget: 1 },
      result: { disposition: "park", text: reason, wait: { kind: "external", reason } },
    });
    const now = vi.spyOn(Date, "now");
    try {
      await f.reconcile();
      const started = Date.now();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.progressBudget?.exhausted).toBe(true);
      expect(waiting?.wait?.retryAt).toBeTypeOf("number");
      now.mockReturnValue(started + 2 * 60 * 60_000 + 1);
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      now.mockReturnValue(started + 3 * 60 * 60_000 + 1);
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
    } finally { now.mockRestore(); await f.runtime.inbox.close(); }
  });

  it.each([1, 3])("keeps an explicit human action pending until feedback without granting a review (budget %i)", async noProgressBudget => {
    let gateOpen = false;
    const reason = "A maintainer needs to verify the screenshots and report back.";
    const f = await fixture(false, false, {
      merge: { strategy: "direct", ready: () => gateOpen || "approval pending" }, options: { noProgressBudget },
      result: { disposition: "park", text: reason, wait: { kind: "external", reason, requiresHuman: true } },
    });
    const now = vi.spyOn(Date, "now");
    try {
      await f.reconcile();
      const inbox = f.runtime.inbox;
      expect((await inbox.get("acme/app", 12))?.wait?.retryAt).toBeUndefined();
      for (let cycle = 0; cycle < 11; cycle++) {
        now.mockReturnValue(Date.now() + 3 * 60 * 60_000 + 1);
        await f.reconcile();
        expect(f.passes).toHaveLength(1);
      }
      gateOpen = true;
      now.mockReturnValue(Date.now() + 3 * 60 * 60_000 + 1);
      await f.reconcile();
      expect(await inbox.meta("review-assessment:acme/app#12")).toBeNull();
      expect((await inbox.get("acme/app", 12))?.wait).toMatchObject({ kind: "external", reason });
      expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
      await inbox.ingest("verify", "issue_comment", { repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
        comment: { id: 21, user: { login: "reviewer", type: "User" }, body: "Please address these details." } });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
    } finally { now.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("parks a reviewed draft until it is marked ready for review, then merges it", async () => {
    let draft = true;
    const f = await fixture(false, false, { merge: "direct", result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const result = await command(args, request);
      if (!draft || !args.includes("repos/acme/app/pulls/12") || args.includes("-X")) return result;
      return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), draft: true }) };
    });
    try {
      await f.reconcile();
      const reviewed = await f.runtime.inbox.get("acme/app", 12);
      expect(reviewed?.wait?.retryAt).toBeTypeOf("number");
      const now = vi.spyOn(Date, "now").mockReturnValue(reviewed!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      const parked = await f.runtime.inbox.get("acme/app", 12);
      expect(parked?.wait).toMatchObject({ kind: "external", reason: "draft" });
      expect(parked?.wait?.retryAt).toBeUndefined();
      draft = false;
      await f.runtime.inbox.ingest("ready-for-review", "pull_request", { repository: { full_name: "acme/app" }, action: "ready_for_review", pull_request: f.pr() });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
    } finally { await f.runtime.inbox.close(); }
  });

  it("parks a reviewed PR whose base is not the default branch, and wakes it when that branch's PR merges", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const parents: unknown[] = [];
    const f = await fixture(false, false, { base: "pilot/comments", parents, merge: "direct", result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    try {
      const started = Date.now();
      await f.reconcile();
      const reviewed = await f.runtime.inbox.get("acme/app", 12);
      expect(reviewed?.wait?.retryAt).toBeTypeOf("number");
      vi.setSystemTime(reviewed!.wait!.retryAt! + 1);
      await f.reconcile();
      const parked = await f.runtime.inbox.get("acme/app", 12);
      expect(parked?.wait).toMatchObject({ kind: "external", reason: "non-default-base" });
      expect(parked?.wait?.retryAt).toBeUndefined();
      expect(parked?.lastResult).toMatch(/pilot\/comments is not the default branch/);
      vi.setSystemTime(started + 6 * 60 * 60_000);
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH"))).toBe(false);
      parents.push({ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "pilot/comments", repo: { owner: { login: "acme" } } }, base: { ref: "main" } });
      vi.setSystemTime(started + 7 * 60 * 60_000);
      await f.reconcile();
      const patch = f.command.mock.calls.find(([args]) => args.includes("PATCH"));
      expect(patch?.[0]).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12", "base=main"]));
      expect(f.passes).toHaveLength(1);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it("does not retain a merge assessment for an external wait without direct merges", async () => {
    const f = await fixture(false, false, { merge: false, result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40), wait: { kind: "external", reason: "Needs approval" } } });
    try {
      await f.reconcile();
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeNull();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.kind).toBe("external");
    } finally { await f.runtime.inbox.close(); }
  });

  it("reports the outstanding approval instead of repeating a completed review on a merge retry", async () => {
    const f = await fixture(false, false, {
      merge: { strategy: "direct" }, authorAssociation: "CONTRIBUTOR", verifyHostIdentity: true,
      options: { filter: { author: { allow: ["developer"] } } },
      result: { disposition: "park", text: "Ready to merge.", reviewedHead: "a".repeat(40) },
    });
    try {
      await f.reconcile();
      const current = await f.runtime.inbox.get("acme/app", 12);
      const [first] = await f.runtime.inbox.pendingStatusDeliveries();
      const activity = babysitterActivity(first!, current!);
      expect(activity.summary).not.toContain("Ready to merge");
      expect(activity.notice).toMatchObject({ title: "Needs maintainer approval", updateOnly: false });
      const clock = vi.spyOn(Date, "now").mockReturnValue(current!.wait!.retryAt! + 1);
      try {
        await f.reconcile();
        expect(f.passes).toHaveLength(1);
        const [delivery] = await f.runtime.inbox.pendingStatusDeliveries();
        expect(delivery?.activity.summary).toContain("a maintainer's approval of aaaaaaa");
        expect(delivery?.activity.summary).not.toContain("Ready to merge");
      } finally { clock.mockRestore(); }
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    ["REVIEW_REQUIRED", "Needs maintainer approval", "The rules of main require an approving review of aaaaaaa"],
    ["CHANGES_REQUESTED", "Action needed to merge", "ask that reviewer to approve aaaaaaa"],
    [null, "Waiting to merge", "mergeable_state blocked"],
  ])("tells a person what a merge that GitHub blocks waits for (review decision %s)", async (reviewDecision, title, summary) => {
    const f = await fixture(false, false, { merge: "direct", mergeableState: "blocked", verifyHostIdentity: true, result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => args.some(arg => arg.includes("BabysitterReviewDecision"))
      ? { stdout: JSON.stringify({ data: { repository: { pullRequest: { headRefOid: "a".repeat(40), baseRefName: "main", reviewDecision } } } }), stderr: "" } : command(args, request));
    try {
      await f.reconcile();
      const clock = vi.spyOn(Date, "now").mockReturnValue((await f.runtime.inbox.get("acme/app", 12))!.wait!.retryAt! + 1);
      try {
        await f.reconcile();
        const [delivery] = await f.runtime.inbox.pendingStatusDeliveries();
        const activity = babysitterActivity(delivery!, (await f.runtime.inbox.get("acme/app", 12))!);
        expect(activity.notice.title).toBe(title);
        expect(activity.summary).toContain(summary);
        expect(f.passes).toHaveLength(1);
        expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
      } finally { clock.mockRestore(); }
    } finally { await f.runtime.inbox.close(); }
  });

  it("opens an action notice when a reviewed source's required counterpart closes unmerged", async () => {
    const f = await fixture(false, false, {
      merge: { strategy: "direct", ready: () => true }, verifyHostIdentity: true,
      repositories: babysitterRepositories({ repository: { allow: ["acme/app", "acme/library"] } }, async () => []),
      options: { counterparts: { targets: { "acme/app": ["acme/library"] }, maintainers: [] } },
    });
    try {
      const target = "acme/library";
      const source = f.pr();
      let state = "open";
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation((args, request) => args.includes(`repos/${target}/pulls/100`)
        ? Promise.resolve({ stdout: JSON.stringify({ ...source, number: 100, state }), stderr: "" })
        : args.includes("n0=library") && args.some(arg => arg.includes("BabysitterOpenPullRequests"))
        ? Promise.resolve({ stdout: JSON.stringify({ data: { r0: { pullRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } }), stderr: "" })
        : args.some(arg => arg.startsWith(`repos/${target}/pulls?`))
        ? Promise.resolve({ stdout: "", stderr: "" })
        : command(args, request));
      await f.runtime.inbox.setMeta(`counterpart:acme/app#12>${target}`, {
        source: "acme/app", number: 12, target, branch: "babysitter/counterpart-test", head: source.head.sha,
        at: Date.now(), title: "fix: repair value", brief: "Repair value.", wait: true, pullRequest: 100,
      });
      await f.reconcile();
      const notice = async () => {
        const snapshot = (await f.runtime.inbox.get("acme/app", 12))!;
        const delivery = (await f.runtime.inbox.pendingStatusDeliveries()).find(item => item.repository === "acme/app" && item.number === 12)!;
        return babysitterActivity(delivery, snapshot);
      };
      expect((await notice()).notice).toMatchObject({ title: `Waiting on ${target}#100`, updateOnly: true });
      const reviewed = (await f.runtime.inbox.get("acme/app", 12))!;
      await f.runtime.inbox.setMeta("review-assessment:acme/app#12", {
        version: 2, head: source.head.sha, evidenceKey: mergeReviewEvidenceKey(reviewed), feedback: feedbackFingerprints(reviewed),
      });
      state = "closed";
      await f.runtime.inbox.ingest("counterpart-closed", "pull_request", {
        action: "closed", repository: { full_name: target }, pull_request: { ...source, number: 100, state },
      });
      await f.reconcile();
      const blocked = await notice();
      expect(blocked.notice).toMatchObject({ title: "Action needed to merge", updateOnly: false });
      expect(blocked.summary).toContain(`counterpart ${target}#100 closed without merging`);
      expect(f.passes).toHaveLength(0);
    } finally { await f.runtime.inbox.close(); }
  });

  it("doubles the merge gate timer while a reviewed head stays blocked", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "approval pending" }, result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    try {
      await f.reconcile();
      const delays: number[] = [];
      for (let retry = 0; retry < 6; retry++) {
        const clock = (await f.runtime.inbox.get("acme/app", 12))!.wait!.retryAt! + 1;
        const now = vi.spyOn(Date, "now").mockReturnValue(clock);
        try { await f.reconcile(); } finally { now.mockRestore(); }
        delays.push((await f.runtime.inbox.get("acme/app", 12))!.wait!.retryAt! - clock);
      }
      expect(f.passes).toHaveLength(1);
      expect(delays).toEqual([240_000, 480_000, 960_000, 1_800_000, 1_800_000, 1_800_000]);
    } finally { await f.runtime.inbox.close(); }
  });

  it("parks a reviewed head whose only open thread is a held P0 or P1 decline without another pass", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct" }, result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => args.some(arg => arg.includes("reviewThreads"))
      ? { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
        nodes: [{ id: "PRRT_1", isResolved: false, comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } }],
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } } }), stderr: "" } : await command(args, request));
    await f.runtime.inbox.setMeta("held-review-threads:acme/app#12", ["PRRT_1"]);
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      for (let retry = 0; retry < 3; retry++) {
        const retryAt = (await f.runtime.inbox.get("acme/app", 12))!.wait!.retryAt;
        const now = vi.spyOn(Date, "now").mockReturnValue((retryAt ?? Date.now()) + 1);
        try { await f.reconcile(); } finally { now.mockRestore(); }
      }
      expect(f.passes).toHaveLength(1);
      const parked = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(parked.wait?.retryAt).toBeUndefined();
      expect(parked.lastResult).toContain("Waiting for a person to resolve a review thread");
      expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("preserves an external prerequisite across a repair push and green checks", async () => {
    let ready = false;
    const reason = "Publish the required dependency release before merging.";
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => ready || "repair pending" },
      result: { disposition: "park", text: reason, wait: { kind: "external", reason } } });
    f.choose("pushRepair");
    try {
      await f.reconcile();
      const head = f.pr().head.sha;
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait).toMatchObject({ kind: "external", headSha: head, reason });
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeNull();
      f.choose(undefined);
      ready = true;
      await f.runtime.inbox.ingest("own-prerequisite-push", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await f.runtime.inbox.ingest("prerequisite-checks-green", "check_run", { repository: { full_name: "acme/app" }, action: "completed",
        check_run: { id: 1, name: "test", head_sha: head, status: "completed", conclusion: "success", app: { id: 1 }, pull_requests: [{ number: 12 }] } });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
      expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["read", "metadata"])("preserves a pushed external blocker when dependency %s fails", async failure => {
    const wake = { kind: "checks", repository: "acme/app", headSha: "e".repeat(40) };
    const reason = "Dependency release required.";
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "repair pending" },
      result: { disposition: "park", text: reason, wait: { kind: "external", reason, wake } } });
    f.choose("pushRepair");
    f.onRepair(async () => {
      await f.runtime.inbox.setMeta("review-assessment:acme/app#12", { version: 2, feedback: [] });
    });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (failure === "read" && args.join(" ").includes(`/commits/${wake.headSha}/`)) throw new Error("Dependency read unavailable");
      return await command(args, request);
    });
    const setMeta = f.runtime.inbox.setMeta.bind(f.runtime.inbox);
    vi.spyOn(f.runtime.inbox, "setMeta").mockImplementation(async (key, value) => {
      if (failure === "metadata" && key === "dependency:acme/app#12") throw new Error("Dependency metadata unavailable");
      return await setMeta(key, value);
    });
    try {
      await f.reconcile();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait).toMatchObject({ kind: "external", headSha: f.pr().head.sha, reason, wake });
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeNull();
      expect(f.events.mock.calls.some(([name]) => name === "babysitter.external_wait.setup_failed")).toBe(true);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([undefined, true])("uses resolved thread evidence for a pushed external wait (requiresHuman %s)", async requiresHuman => {
    const f = await fixture(false, false, { resolveAfterPush: "PRRT_1",
      result: { disposition: "park", text: "Release pending", wait: { kind: "external", reason: "Release pending", requiresHuman } } });
    f.choose("pushRepair");
    let resolved = false;
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const query = args.join(" ");
      if (query.includes("reviewThreads")) return { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
        nodes: [{ id: "PRRT_1", isResolved: resolved, comments: { nodes: [threadComment], pageInfo: { hasNextPage: false, endCursor: null } } }],
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } } }), stderr: "" };
      if (query.includes("node(id:") && !query.includes("ReviewThreadOutcomeComments")) return { stdout: JSON.stringify({ data: { node: { id: "PRRT_1", pullRequest: { id: "PR_12" }, isResolved: resolved } } }), stderr: "" };
      if (query.includes("resolveReviewThread(input:")) {
        resolved = true;
        return { stdout: JSON.stringify({ data: { resolveReviewThread: { thread: { id: "PRRT_1" } } } }), stderr: "" };
      }
      return await command(args, request);
    });
    try {
      await f.reconcile();
      expect((await f.runtime.inbox.get("acme/app", 12))?.threads[0]?.isResolved).toBe(true);
      await f.runtime.inbox.ingest("resolved-push", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      const wait = (await f.runtime.inbox.get("acme/app", 12))?.wait;
      expect(wait?.kind).toBe("external");
      if (requiresHuman) expect(wait?.retryAt).toBeUndefined();
      else expect(wait?.retryAt).toBeTypeOf("number");
    } finally { await f.runtime.inbox.close(); }
  });

  it("does not acknowledge maintainer prerequisites merely because a repair was pushed", async () => {
    let ready = false;
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => ready || "repair pending" } });
    const comment = { id: 201, body: "Before merging, publish the required dependency release.", user: { login: "maintainer" } };
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => args.join(" ").includes("/issues/12/comments")
      ? { stdout: JSON.stringify(comment), stderr: "" } : command(args, request));
    f.choose("pushRepair");
    try {
      await f.runtime.inbox.ingest("prerequisite-opened", "pull_request", { repository: { full_name: "acme/app" }, action: "opened", pull_request: f.pr() });
      await f.runtime.inbox.ingest("maintainer-prerequisite", "issue_comment", { repository: { full_name: "acme/app" }, action: "created",
        issue: { number: 12, pull_request: {} }, comment });
      await f.reconcile();
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeUndefined();
      f.choose(undefined);
      ready = true;
      const head = f.pr().head.sha;
      f.reportCheckRun({ id: 1, name: "test", head_sha: head, status: "completed", conclusion: "success" });
      await f.runtime.inbox.ingest("own-unassessed-push", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await f.runtime.inbox.ingest("unassessed-checks-green", "check_run", { repository: { full_name: "acme/app" }, action: "completed",
        check_run: { id: 1, name: "test", head_sha: head, status: "completed", conclusion: "success", app: { id: 1 }, pull_requests: [{ number: 12 }] } });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).not.toBe("terminal");
      expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("ignores legacy repair assessments when a maintainer prerequisite needs review", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const comment = { id: 202, body: "Before merging, publish the required dependency release.", user: { login: "maintainer" } };
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => args.join(" ").includes("/issues/12/comments")
      ? { stdout: JSON.stringify(comment), stderr: "" } : command(args, request));
    try {
      await f.runtime.inbox.ingest("legacy-prerequisite-opened", "pull_request", { repository: { full_name: "acme/app" }, action: "opened", pull_request: f.pr() });
      await f.runtime.inbox.ingest("legacy-maintainer-prerequisite", "issue_comment", { repository: { full_name: "acme/app" }, action: "created",
        issue: { number: 12, pull_request: {} }, comment });
      const snapshot = (await f.runtime.inbox.get("acme/app", 12))!;
      await f.runtime.inbox.setMeta("review-assessment:acme/app#12", { feedback: feedbackFingerprints(snapshot) });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).not.toBe("terminal");
      expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("sends a PR whose title is not a conventional commit to a pass that renames it", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", conventionalTitles: true } });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(f.passes[0]?.prompt).toContain("<pull-request-title>");
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("sends a same-head title edit to a rename pass after the review push budget is spent", async () => {
    let ready = false;
    const preset = { title: "fix(app): repair the exported value", merge: { strategy: "direct", conventionalTitles: true, ready: () => ready },
      options: { reviewPushBudget: 1, deferWhilePending: false } };
    const f = await fixture(false, false, preset);
    f.choose("pushRepair");
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      f.choose(undefined);
      const head = f.pr().head.sha;
      expect((await f.runtime.inbox.get("acme/app", 12))?.reviewPushBudget).toEqual({ count: 1, heads: [head] });
      await f.runtime.inbox.ingest("head-pushed", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      ready = true;
      preset.title = "Fix value now";
      await f.runtime.inbox.ingest("title-edited", "pull_request", { repository: { full_name: "acme/app" }, action: "edited", pull_request: f.pr() });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect(f.passes[1]?.prompt).toContain("<pull-request-title>");
    } finally { await f.runtime.inbox.close(); }
  });

  it("squash-merges a conventional title as the commit title", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", conventionalTitles: true }, title: "fix(app): repair the exported value" });
    try {
      await f.reconcile();
      const merge = f.command.mock.calls.find(([args]) => args.join(" ").includes("-X PUT"));
      expect(merge?.[0]).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12/merge-async", "commit_title=fix(app): repair the exported value (#12)"]));
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("merges a ready PR directly before any model pass", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    try {
      await f.reconcile();
      const merge = f.command.mock.calls.find(([args]) => args.join(" ").includes("-X PUT"));
      expect(merge?.[0]).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12/merge-async", "merge_method=squash", "merge_action=direct_merge", `sha=${"a".repeat(40)}`]));
      expect(openSession).not.toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
    } finally { await f.runtime.inbox.close(); }
  });

  function withoutRequiredChecks(f: Awaited<ReturnType<typeof fixture>>, runs: () => Record<string, unknown>[]) {
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path.includes("/rules/branches/")) return { stdout: "", stderr: "" };
      if (path.includes("/check-runs")) return { stdout: runs().map(run => JSON.stringify(run)).join("\n"), stderr: "" };
      return command(args, request);
    });
  }
  const merged = (f: Awaited<ReturnType<typeof fixture>>) => f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"));

  it("waits for the first check of a head before it merges a PR without required checks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct" });
    withoutRequiredChecks(f, () => []);
    try {
      const started = Date.now();
      await f.reconcile();
      expect(merged(f)).toBe(false);
      expect(openSession).not.toHaveBeenCalled();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.wait).toMatchObject({ kind: "external", reason: expect.stringContaining("GitHub has reported no check for") });
      expect(waiting!.wait!.retryAt! - started).toBeGreaterThan(55_000);
      expect(waiting!.wait!.retryAt! - started).toBeLessThanOrEqual(61_000);
      vi.setSystemTime(waiting!.wait!.retryAt! + 1);
      await f.reconcile();
      expect(merged(f)).toBe(true);
    } finally { await f.runtime.inbox.close(); vi.useRealTimers(); }
  });

  it("does not merge when a check starts during branch safety reads without a webhook", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const head = f.pr().head.sha;
    const lint = { id: 1, name: "lint", head_sha: head, status: "completed", conclusion: "success" };
    let testStarted = false;
    withoutRequiredChecks(f, () => testStarted ? [lint, { id: 2, name: "test", head_sha: head, status: "in_progress", conclusion: null }] : [lint]);
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls?state=open&base=fix&per_page=100&page=1")) testStarted = true;
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(merged(f)).toBe(false);
      expect(f.events).toHaveBeenCalledWith("babysitter.direct_merge.skipped", expect.objectContaining({ reason: expect.stringContaining("GitHub reports checks or feedback the inbox lacks") }));
      expect((await f.runtime.inbox.get("acme/app", 12))?.checks["check_run:2"]).toMatchObject({ name: "test", status: "in_progress" });
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    ["comment", "repos/acme/app/issues/12/comments", { id: 71, body: "Do not merge this yet." }],
    ["review", "repos/acme/app/pulls/12/reviews", { id: 72, state: "COMMENTED", body: "Do not merge this yet." }],
    ["review comment", "repos/acme/app/pulls/12/comments", { id: 73, body: "Do not merge this yet.", path: "a.ts", line: 1 }],
  ])("reads a new %s before it merges when its webhook has not arrived", async (_kind, path, feedback) => {
    const f = await fixture(false, false, { merge: "direct" });
    let written = false;
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls?state=open&base=fix&per_page=100&page=1")) written = true;
      if (written && args.some(arg => arg.startsWith(`${path}?`))) return { stdout: JSON.stringify({ ...feedback, user: { login: "maintainer", type: "User" } }), stderr: "" };
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(written).toBe(true);
      expect(merged(f)).toBe(false);
      expect(f.events).toHaveBeenCalledWith("babysitter.direct_merge.skipped", expect.objectContaining({ reason: expect.stringContaining("1 new feedback item needs assessment") }));
      expect(openSession).toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  const maintainer = { login: "maintainer", type: "User" };
  const reviewHead = "a".repeat(40);
  const checkRun = (id: number, name: string, conclusion: string) => ({ id, name, head_sha: reviewHead, status: "completed", conclusion });
  async function heldPullRequest(options: Record<string, unknown> = {}, preset: Parameters<typeof fixture>[2] = {}) {
    let approved = false;
    const f = await fixture(false, false, { verifyHostIdentity: true, merge: { strategy: "direct", ready: () => approved || "approval pending" },
      result: { disposition: "park", text: "Reviewed", reviewedHead: reviewHead }, options, ...preset });
    const lists: Record<string, unknown[]> = { "/check-runs?": [checkRun(1, "test", "success")] };
    const threads: { id: string; isResolved: boolean; comments: { id: string; databaseId: number; author: { login: string; __typename: string } }[] }[] = [];
    const page = { hasNextPage: false, endCursor: null };
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.includes("reviewThreads"))) return { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: page,
        nodes: threads.map(thread => ({ isOutdated: false, path: "a.ts", line: 1, ...thread, comments: { pageInfo: page, nodes: thread.comments } })) } } } } }), stderr: "" };
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      const listed = Object.keys(lists).find(part => path.includes(part));
      return listed ? { stdout: lists[listed]!.map(value => JSON.stringify(value)).join("\n"), stderr: "" } : command(args, request);
    });
    const send = (id: string, event: string, payload: Record<string, unknown>) => f.runtime.inbox.ingest(id, event, { repository: { full_name: "acme/app" }, ...payload });
    const settle = async (rounds = 3) => {
      for (let round = 0; round < rounds && !merged(f); round++) {
        const retryAt = (await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt;
        const now = vi.spyOn(Date, "now").mockReturnValue((retryAt ?? Date.now()) + 1);
        try { await f.reconcile(); } finally { now.mockRestore(); }
      }
    };
    return { f, lists, threads, send, settle, approve: () => { approved = true; } };
  }
  const renameThread = { id: "PRRT_1", isResolved: true, comments: [{ id: "PRRC_800", databaseId: 800, author: { login: "maintainer", __typename: "User" } }] };
  const renameComment = { id: 800, node_id: "PRRC_800", body: "Rename this.", user: maintainer, path: "a.ts", line: 1, commit_id: reviewHead };
  const ownReply = { ...renameComment, id: 900, node_id: "PRRC_900", body: "<!-- vitehub-babysitter-outcome:fixed -->\nRenamed.", user: { login: "repair-bot", type: "Bot" }, in_reply_to_id: 800 };
  const repliedThread = { ...renameThread, comments: [...renameThread.comments, { id: "PRRC_900", databaseId: 900, author: { login: "repair-bot", __typename: "Bot" } }] };

  it.each([
    ["without a reply", [renameComment], renameThread],
    ["with the Babysitter's reply", [renameComment, ownReply], repliedThread],
  ])("merges past an assessed optional failure when a resolved thread is %s", async (_name, comments, thread) => {
    const { f, lists, threads, send, settle, approve } = await heldPullRequest();
    lists["/check-runs?"]!.push(checkRun(2, "coverage", "failure"));
    lists["/pulls/12/comments?"] = comments;
    threads.push(thread);
    try {
      await f.reconcile();
      await send("late-thread", "pull_request_review_thread", { action: "resolved", pull_request: f.pr(), thread: { node_id: "PRRT_1", comments } });
      approve();
      await settle();
      expect(merged(f)).toBe(true);
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("merges past an assessed optional failure when the webhook of the Babysitter's reply never arrived", async () => {
    const { f, lists, threads, send, settle, approve } = await heldPullRequest();
    lists["/check-runs?"]!.push(checkRun(2, "coverage", "failure"));
    try {
      await f.reconcile();
      lists["/pulls/12/comments?"] = [renameComment, ownReply];
      threads.push(repliedThread);
      await send("comment", "pull_request_review_comment", { action: "created", pull_request: f.pr(), comment: renameComment });
      await f.reconcile();
      const passes = f.passes.length;
      approve();
      await settle();
      expect(merged(f)).toBe(true);
      expect(f.passes).toHaveLength(passes);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([["commented", undefined], ["COMMENTED", undefined], ["commented", 2]])("merges after an assessed review whose webhook state is %s with a daily pass budget of %s", async (state, dailyPassBudget) => {
    const { f, lists, send, settle, approve } = await heldPullRequest(dailyPassBudget ? { dailyPassBudget } : {});
    const review = { id: 72, body: "Please rename the helper.", user: maintainer, commit_id: reviewHead };
    try {
      await f.reconcile();
      lists["/pulls/12/reviews?"] = [{ ...review, state: "COMMENTED" }];
      await send("review", "pull_request_review", { action: "submitted", pull_request: f.pr(), review: { ...review, state } });
      await f.reconcile();
      approve();
      await settle();
      expect(merged(f)).toBe(true);
      expect(f.passes).toHaveLength(2);
    } finally { await f.runtime.inbox.close(); }
  });

  it("merges past assessed optional failures that webhooks described with other fields", async () => {
    const { f, lists, send, settle, approve } = await heldPullRequest();
    const status = { id: 5, context: "preview", state: "failure", description: "No preview" };
    lists["/rules/branches/"] = [];
    try {
      await f.reconcile();
      lists["/check-runs?"]!.push(checkRun(2, "coverage", "failure"));
      lists["/statuses?"] = [status];
      await send("status", "status", { ...status, sha: reviewHead, name: "acme/app" });
      await send("run", "check_run", { action: "completed", check_run: { ...checkRun(2, "coverage", "failure"), check_suite: { id: 7 } } });
      await send("suite", "check_suite", { action: "completed", check_suite: { id: 7, head_sha: reviewHead, status: "completed", conclusion: "failure" } });
      await f.reconcile();
      const passes = f.passes.length;
      approve();
      await settle();
      expect(merged(f)).toBe(true);
      expect(f.passes).toHaveLength(passes);
    } finally { await f.runtime.inbox.close(); }
  });

  const gateReview = (id: number, login: string, state: string, author_association: string) =>
    ({ id, body: "", user: { login, type: "User" }, state, author_association, commit_id: reviewHead, submitted_at: `2026-11-19T00:00:0${id}Z` });

  it("merges without another pass once an approver becomes a collaborator", async () => {
    const { f, lists, send, settle } = await heldPullRequest({ filter: { author: { allow: ["developer"] } } }, { merge: "direct", authorAssociation: "NONE" });
    lists["/collaborators/"] = [{ permission: "write" }];
    lists["/pulls/12/reviews?"] = [gateReview(5, "maintainer", "APPROVED", "NONE")];
    try {
      await f.reconcile();
      await settle(1);
      expect(merged(f)).toBe(false);
      const passes = f.passes.length;
      lists["/pulls/12/reviews?"] = [gateReview(5, "maintainer", "APPROVED", "COLLABORATOR")];
      await send("association", "pull_request_review", { action: "edited", pull_request: f.pr(), review: gateReview(5, "maintainer", "approved", "COLLABORATOR") });
      await settle();
      expect(merged(f)).toBe(true);
      expect(f.passes).toHaveLength(passes);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["webhook", "read right before the merge"])("does not merge an approved PR when a %s shows that its change request is a collaborator's", async (source) => {
    const { f, lists, send, settle } = await heldPullRequest({ filter: { author: { allow: ["developer"] } } }, { merge: "direct", authorAssociation: "NONE" });
    const approval = gateReview(5, "maintainer", "APPROVED", "MEMBER");
    const request = gateReview(6, "newcomer", "CHANGES_REQUESTED", "NONE");
    const counted = { ...request, author_association: "COLLABORATOR" };
    lists["/collaborators/"] = [{ permission: "write" }];
    lists["/pulls/12/reviews?"] = [request];
    try {
      await f.reconcile();
      await settle(1);
      const passes = f.passes.length;
      lists["/pulls/12/reviews?"] = [approval, source === "webhook" ? counted : request];
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation(async (args, request) => {
        if (args.includes("repos/acme/app/pulls?state=open&base=fix&per_page=100&page=1")) lists["/pulls/12/reviews?"] = [approval, counted];
        return command(args, request);
      });
      if (source === "webhook") await send("association", "pull_request_review", { action: "edited", pull_request: f.pr(), review: { ...counted, state: "changes_requested" } });
      await send("approval", "pull_request_review", { action: "submitted", pull_request: f.pr(), review: { ...approval, state: "approved" } });
      await settle();
      expect(merged(f)).toBe(false);
      expect(f.passes).toHaveLength(passes);
      const after = await f.runtime.inbox.get("acme/app", 12);
      expect(after?.reviews[6]?.author_association).toBe("COLLABORATOR");
      expect(after?.wait?.reason).toContain("newcomer requested changes");
    } finally { await f.runtime.inbox.close(); }
  });

  it("reads a new review thread before it merges when its webhook has not arrived", async () => {
    const { f, lists, threads, settle, approve } = await heldPullRequest();
    try {
      await f.reconcile();
      approve();
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation(async (args, request) => {
        if (args.includes("repos/acme/app/pulls?state=open&base=fix&per_page=100&page=1") && !threads.length) {
          lists["/pulls/12/comments?"] = [renameComment];
          threads.push({ ...renameThread, isResolved: false });
        }
        return command(args, request);
      });
      await settle();
      expect(threads).toHaveLength(1);
      expect(merged(f)).toBe(false);
      expect((await f.runtime.inbox.get("acme/app", 12))?.threads).toMatchObject([{ id: "PRRT_1", isResolved: false }]);
      expect(f.passes.length).toBeGreaterThan(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("gives feedback found right before a merge one pass past the daily budget, also when its webhook arrives later", async () => {
    const { f, lists, send, settle, approve } = await heldPullRequest({ dailyPassBudget: 1 });
    const review = { id: 72, body: "Please rename the helper.", user: maintainer, commit_id: reviewHead };
    try {
      await f.reconcile();
      await send("bot-review", "pull_request_review", { action: "submitted", pull_request: f.pr(),
        review: { id: 71, body: "One finding.", state: "commented", user: { login: "review-bot[bot]", type: "Bot" }, commit_id: reviewHead } });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      approve();
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation(async (args, request) => {
        if (args.includes("repos/acme/app/pulls?state=open&base=fix&per_page=100&page=1")) lists["/pulls/12/reviews?"] = [{ ...review, state: "COMMENTED" }];
        return command(args, request);
      });
      await settle(1);
      expect(merged(f)).toBe(false);
      expect(f.passes).toHaveLength(3);
      await send("late-review", "pull_request_review", { action: "submitted", pull_request: f.pr(), review: { ...review, state: "commented" } });
      await settle();
      expect(merged(f)).toBe(true);
      expect(f.passes).toHaveLength(3);
    } finally { await f.runtime.inbox.close(); }
  });

  it("rechecks GitHub before resubmitting an unconfirmed merge without required checks", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct" });
    const head = f.pr().head.sha;
    const lint = { id: 1, name: "lint", head_sha: head, status: "completed", conclusion: "success" };
    let testStarted = false;
    withoutRequiredChecks(f, () => testStarted ? [lint, { id: 2, name: "test", head_sha: head, status: "in_progress", conclusion: null }] : [lint]);
    const command = f.command.getMockImplementation()!;
    const mergeCalls = () => f.command.mock.calls.filter(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"));
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12/merge-async") && mergeCalls().length === 1) throw new Error("Connection reset before merge request delivery");
      return command(args, request);
    });
    try {
      await f.reconcile();
      const pending = await f.runtime.inbox.directMergeAttempt("acme/app", 12);
      expect(pending).toBeDefined();
      expect(mergeCalls()).toHaveLength(1);
      testStarted = true;
      vi.setSystemTime(Date.now() + 31_000);
      await f.reconcile();
      expect(mergeCalls()).toHaveLength(1);
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toEqual(pending);
      expect((await f.runtime.inbox.get("acme/app", 12))?.checks["check_run:2"]).toMatchObject({ name: "test", status: "in_progress" });
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); vi.useRealTimers(); }
  });

  it("retargets open stacked children onto its base before a merge deletes their base branch", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    const headRef = f.pr().head.ref;
    let childBase = headRef;
    f.command.mockImplementation(async (args, request) => {
      const text = args.join(" ");
      if (args.includes("repos/acme/app")) {
        const repository = JSON.parse((await command(args, request)).stdout);
        return { stdout: JSON.stringify({ ...repository, delete_branch_on_merge: true }), stderr: "" };
      }
      if (text.includes("-X PATCH") && text.includes("repos/acme/app/pulls/13")) {
        childBase = args.find(arg => arg.startsWith("base="))!.slice(5);
        return { stdout: JSON.stringify({ number: 13, state: "open", base: { ref: childBase } }), stderr: "" };
      }
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path.includes("pulls?") && path.includes("state=open") && path.includes(`base=${encodeURIComponent(headRef)}`)) {
        const child = { number: 13, state: "open", base: { ref: childBase }, head: { ref: "child", repo: { full_name: "acme/app" } } };
        return { stdout: childBase === headRef ? JSON.stringify(child) : "", stderr: "" };
      }
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(childBase).toBe("main");
      expect(f.events).toHaveBeenCalledWith("babysitter.stack.children_retargeted", expect.objectContaining({ children: [13], base: "main" }));
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(true);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["same-stack", "external-trunk", "different-stack"])("handles branch cleanup for a native stack child: %s", async topology => {
    const stack = { number: 3, size: 2, position: 1, base: { ref: "main", sha: "c".repeat(40) } };
    const f = await fixture(false, false, { merge: "direct", stack: topology === "external-trunk" ? undefined : stack });
    const command = f.command.getMockImplementation()!;
    const headRef = f.pr().head.ref;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app")) {
        const repository = JSON.parse((await command(args, request)).stdout);
        return { stdout: JSON.stringify({ ...repository, delete_branch_on_merge: true }), stderr: "" };
      }
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path.includes("pulls?") && path.includes("state=open") && path.includes(`base=${encodeURIComponent(headRef)}`)) {
        return { stdout: JSON.stringify({ number: 13, state: "open", base: { ref: headRef }, head: { ref: "child", repo: { full_name: "acme/app" } },
          stack: topology === "same-stack" ? { ...stack, position: 2 } : { ...stack, number: 4, base: { ...stack.base, ref: headRef } } }), stderr: "" };
      }
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("-X") && args.includes("PATCH"))).toBe(false);
      expect(f.events).not.toHaveBeenCalledWith("babysitter.stack.children_retargeted", expect.anything());
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(topology === "same-stack");
      if (topology !== "same-stack") {
        const snapshot = await f.runtime.inbox.get("acme/app", 12);
        expect(snapshot?.wait).toMatchObject({ kind: "external", reason: "native-stack-trunk" });
        expect(snapshot?.lastResult).toContain("rebase the stack for PR #13");
      }
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["second retarget", "parent merge", "asynchronous merge"])("keeps retargeted children blocked after %s across restart", async failure => {
    const parent = await fixture(false, false, { merge: "direct" });
    const command = parent.command.getMockImplementation()!;
    const headRef = parent.pr().head.ref;
    let childBase = headRef;
    parent.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path === "repos/acme/app") {
        return { stdout: JSON.stringify({ ...JSON.parse((await command(args, request)).stdout), delete_branch_on_merge: true }), stderr: "" };
      }
      if (args.includes("PATCH") && path === "repos/acme/app/pulls/13") {
        expect(await parent.runtime.inbox.metaNumber("stack-dependency:acme/app#13")).toBe(12);
        childBase = "main";
        return { stdout: "{}", stderr: "" };
      }
      if (args.includes("PATCH") && path === "repos/acme/app/pulls/14") throw new Error("retarget rejected");
      if (path.includes("pulls?") && path.includes("state=open") && path.includes(`base=${encodeURIComponent(headRef)}`)) {
        const children = [
          ...(childBase === headRef ? [{ number: 13, state: "open", base: { ref: headRef } }] : []),
          ...(failure === "second retarget" ? [{ number: 14, state: "open", base: { ref: headRef } }] : []),
        ];
        return { stdout: children.map(child => JSON.stringify(child)).join("\n"), stderr: "" };
      }
      if (args.includes("PUT") && path.endsWith("/merge-async")) {
        if (failure === "parent merge") throw Object.assign(new Error("merge rejected"), { status: 405 });
        return { stdout: JSON.stringify({ status: "enqueued", details: {} }), stderr: "" };
      }
      return command(args, request);
    });
    const inboxPath = join(parent.checkout, "..", "inbox.sqlite");
    try {
      await parent.reconcile();
      expect(childBase).toBe("main");
      expect(parent.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(failure !== "second retarget");
      if (failure === "asynchronous merge") expect(await parent.runtime.inbox.directMergeAttempt("acme/app", 12)).toMatchObject({ enqueued: true });
      expect(await parent.runtime.inbox.metaNumber("stack-dependency:acme/app#13")).toBe(12);
    } finally { await parent.runtime.inbox.close(); }
    const child = await fixture(false, false, { number: 13, inboxPath, merge: "direct" });
    await child.runtime.inbox.seed("acme/app", child.pr());
    const childCommand = child.command.getMockImplementation()!;
    child.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12")) return { stdout: JSON.stringify({ ...parent.pr(), merged: false }), stderr: "" };
      return childCommand(args, request);
    });
    try {
      await child.reconcile();
      expect(child.passes).toHaveLength(0);
      expect(child.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/13/merge-async"))).toBe(false);
      expect((await child.runtime.inbox.get("acme/app", 13))?.wait).toMatchObject({ reason: "stack-parent", wake: { kind: "pull-request", repository: "acme/app", number: 12 } });
    } finally { await child.runtime.inbox.close(); }
  });

  it("leaves an idle child untouched between dependency probes", async () => {
    const child = await fixture(false, false, { merge: "direct" });
    await child.runtime.inbox.setMeta("stack-dependency:acme/app#12", 7);
    const command = child.command.getMockImplementation()!;
    child.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/7")) return { stdout: JSON.stringify({ number: 7, state: "open" }), stderr: "" };
      return command(args, request);
    });
    try {
      await child.reconcile();
      await child.reconcile();
      expect(await child.runtime.inbox.metaNumber("dependency-next:acme/app#12")).toBeGreaterThan(Date.now());
      const acknowledge = vi.spyOn(child.runtime.inbox, "acknowledgeWait");
      child.command.mockClear();
      await child.reconcile();
      expect(child.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/7"))).toBe(false);
      expect(acknowledge).not.toHaveBeenCalled();
      await child.runtime.inbox.setMeta("dependency-next:acme/app#12", 0);
      await child.reconcile();
      expect(child.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/7"))).toBe(true);
      expect(acknowledge).not.toHaveBeenCalled();
      expect(child.passes).toHaveLength(0);
    } finally { await child.runtime.inbox.close(); }
  });

  it.each([false, true])("requires confirmed parent landing for a child already targeting main (merged=%s)", async merged => {
    const child = await fixture(false, false, { merge: "direct" });
    await child.runtime.inbox.setMeta("stack-dependency:acme/app#12", 7);
    const command = child.command.getMockImplementation()!;
    child.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/7")) return { stdout: JSON.stringify({ number: 7, state: "closed", merged_at: merged ? "2026-11-13T00:00:00Z" : null }), stderr: "" };
      return command(args, request);
    });
    try {
      await child.reconcile();
      expect(child.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(merged);
      expect(child.passes).toHaveLength(0);
    } finally { await child.runtime.inbox.close(); }
  });

  function inheritFailure(f: Awaited<ReturnType<typeof fixture>>, log: string, baseLog = log) {
    const command = f.command.getMockImplementation()!;
    const run = (id: number, sha: string) => ({ id, name: "test", head_sha: sha, status: "completed", conclusion: "failure", completed_at: "2026-11-09T00:00:00Z",
      app: { slug: "github-actions", id: 15368 }, html_url: `https://github.com/acme/app/actions/runs/${id}/job/${id}` });
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path.includes("/check-runs")) return { stdout: JSON.stringify(path.includes(`/commits/${f.pr().head.sha}/`) ? run(1, f.pr().head.sha) : run(2, f.pr().base.sha)), stderr: "" };
      if (path === "repos/acme/app/actions/jobs/1/logs") return { stdout: log, stderr: "" };
      if (path === "repos/acme/app/actions/jobs/2/logs") return { stdout: baseLog, stderr: "" };
      if (path === "repos/acme/app/branches/main/protection") return { stdout: JSON.stringify({ required_status_checks: { strict: false, contexts: ["test"] }, enforce_admins: { enabled: true },
        required_signatures: { enabled: false }, lock_branch: { enabled: false }, required_linear_history: { enabled: false } }), stderr: "" };
      return command(args, request);
    });
  }
  const failedLog = (lines: string[]) => ["2026-11-09T00:00:00.0000000Z ##[group]Run pnpm test", "pnpm test", "##[endgroup]", ...lines, "##[error]Process completed with exit code 1."].join("\n");

  async function diagnosedFixture(noProgressBudget = 1, kind = "checks") {
    const reviewedHead = "a".repeat(40);
    const wait = kind === "checks" ? { kind, headSha: reviewedHead } : kind === "external" ? { kind, reason: "Waiting for the npm tarball." } : undefined;
    const f = await fixture(false, false, {
      merge: "direct", options: { ciRecovery: false, noProgressBudget },
      result: { disposition: "park", text: "The registry returned 404 for example@1.0.1, also used on main.", reviewedHead, wait },
    });
    const check = { id: 22, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure",
      app: { slug: "github-actions", id: 15368 }, html_url: "https://github.com/acme/app/actions/runs/10/job/22" };
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path.includes("/check-runs")) return { stdout: path.includes(`/commits/${f.pr().head.sha}/`) ? JSON.stringify(check) : "", stderr: "" };
      if (path === "repos/acme/app/actions/jobs/22") return { stdout: JSON.stringify({ ...check, run_id: 10, run_attempt: 1 }), stderr: "" };
      if (path === "repos/acme/app/actions/jobs/22/logs") return { stdout: failedLog(["2026-11-09T00:00:00.4440070Z npm error 404 Not Found - GET https://registry.npmjs.org/example/-/example-1.0.1.tgz - Not found"]), stderr: "" };
      if (path === `repos/acme/app/contents/pnpm-workspace.yaml?ref=${f.pr().base.sha}`)
        return { stdout: JSON.stringify({ encoding: "base64", content: Buffer.from("catalog:\n  example: ^1.0.0").toString("base64") }), stderr: "" };
      if (path === `repos/acme/app/compare/${f.pr().base.sha}...${f.pr().head.sha}`)
        return { stdout: JSON.stringify({ files: [{ filename: "src/index.ts" }] }), stderr: "" };
      return command(args, request);
    });
    return { ...f, check };
  }

  it("keeps a diagnosed job through 18 cooldowns, reports recovery once and merges when CI passes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await diagnosedFixture();
    const registry = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValue(new Response(null, { status: 200 }));
    const original = globalThis.fetch;
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => String(input).startsWith("https://registry.npmjs.org/")
      ? registry(input, init) : original(input, init));
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.progressBudget?.exhausted).toBe(true);
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeFalsy();
      for (let cycle = 0; cycle < 18; cycle++) {
        vi.setSystemTime(Date.now() + 3 * 60 * 60_000 + 1);
        await f.reconcile();
        expect(f.passes).toHaveLength(1);
      }
      expect(registry).toHaveBeenCalledTimes(2);
      expect(registry).toHaveBeenCalledWith("https://registry.npmjs.org/example/-/example-1.0.1.tgz",
        expect.objectContaining({ method: "HEAD", redirect: "error", credentials: "omit" }));
      expect(f.events.mock.calls.filter(([name]) => name === "babysitter.ci.tarball_available")).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).toContain("rerun");
      expect(f.command.mock.calls.some(([args]) => args.some(arg => arg.includes("/rerun")))).toBe(false);
      expect(f.push).not.toHaveBeenCalled();
      expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
      f.check.conclusion = "success";
      await f.runtime.inbox.ingest("fixed", "check_run", { repository: { full_name: "acme/app" }, action: "completed", check_run: f.check });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
    } finally { fetch.mockRestore(); vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it.each(["base", "head", "feedback", "review", "job", "output"])("revisits a diagnosed failure after a change to the %s", async change => {
    const f = await diagnosedFixture(3, change === "job" ? "none" : change === "output" ? "external" : "checks");
    const repository = { full_name: "acme/app" };
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      const inbox = f.runtime.inbox;
      expect((await inbox.get("acme/app", 12))?.wait?.diagnosis).toBeTruthy();
      if (change === "head" || change === "base") {
        if (change === "head") f.advanceHead("b".repeat(40));
        else f.advanceBase("d".repeat(40));
        f.check.head_sha = f.pr().head.sha;
        await inbox.ingest("changed", "pull_request", { repository, action: "synchronize", pull_request: f.pr() });
      } else if (change === "feedback") {
        await inbox.ingest("changed", "issue_comment", { repository, action: "created", issue: { number: 12, pull_request: {} },
          comment: { id: 21, user: { login: "reviewer", type: "User" }, body: "Please investigate the other failures." } });
      } else if (change === "review") {
        await inbox.ingest("changed", "pull_request_review", { repository, action: "submitted", pull_request: f.pr(),
          review: { id: 21, user: { login: "checks[bot]", type: "Bot" }, state: "COMMENTED", body: "New finding" } });
      } else {
        const check = change === "job" ? { ...f.check, id: 23, html_url: "https://github.com/acme/app/actions/runs/10/job/23" }
          : { ...f.check, output: { summary: "Unexpected assertion failure" } };
        await inbox.ingest("changed", "check_run", { repository, action: "completed", check_run: check });
      }
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
    } finally { await f.runtime.inbox.close(); }
  });

  it("parks a PR whose required check fails the same way on the base, without a pass", async () => {
    const f = await fixture(false, false, { merge: "direct", options: { ciRecovery: false } });
    inheritFailure(f, failedLog([" FAIL  test/a.test.ts > adds", "Test Files  1 failed | 3 passed (4)"]), failedLog([" FAIL  test/a.test.ts > adds", "Test Files  1 failed | 9 passed (10)"]));
    try {
      await f.reconcile();
      expect(openSession).not.toHaveBeenCalled();
      const parked = await f.runtime.inbox.get("acme/app", 12);
      expect(parked?.wait?.reason).toBe("unrelated-ci-failure");
      expect(parked?.lastResult).toContain("test fails the same way on main");
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("repairs a configured main-repair branch even when its failure repeats the base", async () => {
    const f = await fixture(false, false, { merge: "direct", options: { ciRecovery: false, mainRepairBranchPrefix: "fix" } });
    inheritFailure(f, failedLog([" FAIL  test/a.test.ts > adds"]));
    try {
      await f.reconcile();
      expect(openSession).toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).not.toBe("unrelated-ci-failure");
    } finally { await f.runtime.inbox.close(); }
  });

  it("repairs a required check whose output names a failure the base lacks", async () => {
    const f = await fixture(false, false, { merge: "direct", options: { ciRecovery: false } });
    inheritFailure(f, failedLog([" FAIL  test/a.test.ts > adds", " FAIL  test/b.test.ts > new"]), failedLog([" FAIL  test/a.test.ts > adds"]));
    try {
      await f.reconcile();
      expect(openSession).toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).not.toBe("unrelated-ci-failure");
    } finally { await f.runtime.inbox.close(); }
  });

  it("merges past an inherited required check only where bypassInheritedChecks names it", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", bypassInheritedChecks: { "Acme/App": ["test"] } }, options: { ciRecovery: false } });
    inheritFailure(f, failedLog([" FAIL  test/a.test.ts > adds"]));
    try {
      await f.reconcile();
      const merge = f.command.mock.calls.find(([args]) => args.join(" ").includes("-X PUT"));
      expect(merge?.[0]).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12/merge-async", "bypass_rules=true", `sha=${"a".repeat(40)}`]));
      expect(openSession).not.toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
      expect(await f.runtime.inbox.meta("inherited-merge-proof:acme/app#12")).toMatchObject({ head: "a".repeat(40), base: "c".repeat(40), checks: ["test"], checkIds: [1] });
    } finally { await f.runtime.inbox.close(); }
  });

  it("does not bypass a required check after the same base tip passes on rerun", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", bypassInheritedChecks: { "acme/app": ["test"] } }, options: { ciRecovery: false },
      admission: async () => ({ accepting: false, hostOnly: true, reason: "token-budget-hourly" }) });
    inheritFailure(f, failedLog([" FAIL  test/a.test.ts > adds"]));
    const command = f.command.getMockImplementation()!;
    let baseRerunPassed = false;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes(`repos/acme/app/commits/${f.pr().head.sha}/check-runs?per_page=100`)) baseRerunPassed = true;
      if (baseRerunPassed && args.includes(`repos/acme/app/commits/${f.pr().base.sha}/check-runs?per_page=100`)) {
        return { stdout: JSON.stringify({ id: 3, name: "test", head_sha: f.pr().base.sha, status: "completed", conclusion: "success", app: { slug: "github-actions", id: 15368 } }), stderr: "" };
      }
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(baseRerunPassed).toBe(true);
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("does not settle a failing head when its assigned base failed but the live tip passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const liveBase = "e".repeat(40);
    const f = await fixture(false, false, { baseBranchHead: liveBase,
      merge: { strategy: "direct", bypassInheritedChecks: { "acme/app": ["test"] } }, options: { ciRecovery: false },
      result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    inheritFailure(f, failedLog([" FAIL  test/a.test.ts > adds"]));
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes(`repos/acme/app/commits/${liveBase}/check-runs?per_page=100`)) {
        return { stdout: JSON.stringify({ id: 3, name: "test", head_sha: liveBase, status: "completed", conclusion: "success", app: { slug: "github-actions", id: 15368 } }), stderr: "" };
      }
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(f.passes[0]?.prompt).not.toContain("<live-base-attribution>");
      expect((await f.runtime.inbox.meta("review-assessment:acme/app#12") as { head?: string } | undefined)?.head).toBeUndefined();
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.status).toBe("ready");
      await f.runtime.inbox.setMeta("review-assessment:acme/app#12", { version: 2, head: f.pr().head.sha, evidenceKey: mergeReviewEvidenceKey(current), feedback: [] });
      vi.setSystemTime(current.nextAt + 1);
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(false);
    } finally { await f.runtime.inbox.close(); vi.useRealTimers(); }
  });

  it("recovers claimed execution and wait evaluation from stalled readiness", async () => {
    const ready = vi.fn(() => new Promise<true>(() => {}));
    const f = await fixture(false, false, { merge: { strategy: "direct", ready }, result: { disposition: "park", text: "Waiting", wait: { kind: "checks", headSha: "a".repeat(40) } } });
    try {
      await f.reconcile();
      expect(ready).toHaveBeenCalled();
      expect(openSession).toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait).toBeDefined();
      const calls = ready.mock.calls.length;
      await f.runtime.inbox.ingest("readiness-check-completed", "check_run", {
        repository: { full_name: "acme/app" }, action: "completed",
        check_run: { id: 99, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", pull_requests: [{ number: 12 }] },
      });
      await f.reconcile();
      expect(ready.mock.calls.length).toBeGreaterThan(calls);
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  }, 20_000);

  it("waits for a pending asynchronous merge inside one pass", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    const uuid = "630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12/merge-async")) return { stdout: JSON.stringify({ status: "pending", details: { uuid, expected_head_sha: "a".repeat(40), merge_action: "direct_merge", merge_method: "squash" } }), stderr: "" };
      if (args.includes(`repos/acme/app/pulls/12/merge-async/${uuid}`)) return { stdout: JSON.stringify({ status: "merged", details: { sha: "b".repeat(40) } }), stderr: "" };
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
      expect(f.command.mock.calls.filter(([args]) => args.includes("PUT"))).toHaveLength(1);
      expect(f.command.mock.calls.some(([args]) => args.includes(`repos/acme/app/pulls/12/merge-async/${uuid}`))).toBe(true);
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("polls a pending GitHub merge less often as it ages and stops after 30 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    const uuid = "9e6273b9-0000-4000-8000-000000000000";
    f.command.mockImplementation(async (args, request) => {
      if (args.includes(`repos/acme/app/pulls/12/merge-async/${uuid}`)) throw new Error("gh: Merge result unavailable (HTTP 502)");
      if (args.includes("repos/acme/app/pulls/12/merge-async")) return { stdout: JSON.stringify({ status: "pending", details: { uuid, expected_head_sha: "a".repeat(40), merge_action: "direct_merge", merge_method: "squash" } }), stderr: "" };
      return command(args, request);
    });
    const requests = () => f.command.mock.calls.filter(([args]) => args.includes("PUT")).length;
    const wait = async () => (await f.runtime.inbox.get("acme/app", 12))!.wait!;
    try {
      const started = Date.now();
      await f.reconcile();
      expect((await wait()).retryAt).toBe(started + 30_000);
      vi.setSystemTime(started + 10 * 60_000);
      await f.reconcile();
      expect((await wait()).retryAt).toBe(Date.now() + 5 * 60_000);
      const polled = requests();
      vi.setSystemTime(started + 31 * 60_000);
      await f.reconcile();
      expect(requests()).toBe(polled);
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
      expect((await wait()).retryAt).toBe(Date.now() + 2 * 60 * 60_000);
      expect((await f.runtime.inbox.get("acme/app", 12))?.lastResult).toMatch(/still pending after 31 minutes/);
      vi.setSystemTime(started + 31 * 60_000 + 2 * 60 * 60_000 + 1);
      await f.reconcile();
      expect(requests()).toBe(polled + 1);
      expect(openSession).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it.each([404, 502])("reconciles an unavailable asynchronous result with HTTP %s", async status => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    const uuid = "630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
    f.command.mockImplementation(async (args, request) => {
      if (args.includes(`repos/acme/app/pulls/12/merge-async/${uuid}`)) throw new Error(`gh: Merge result unavailable (HTTP ${status})`);
      if (args.includes("repos/acme/app/pulls/12/merge-async")) return { stdout: JSON.stringify({ status: "pending", details: { uuid, expected_head_sha: "a".repeat(40), merge_action: "direct_merge", merge_method: "squash" } }), stderr: "" };
      return command(args, request);
    });
    try {
      await f.reconcile();
      if (status === 404) expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
      else expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toMatchObject({ asynchronous: true });
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
      expect(f.command.mock.calls.filter(([args]) => args.includes("PUT"))).toHaveLength(1);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it.each([
    ["polled", true], ["polled", false], ["polled", "unavailable"],
    ["immediate", true], ["immediate", false], ["immediate", "unavailable"],
  ] as const)("reconciles %s enqueued results with queue membership %s", async (mode, membership) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    const uuid = "630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
    f.command.mockImplementation(async (args, request) => {
      if (args.includes(`repos/acme/app/pulls/12/merge-async/${uuid}`)) return { stdout: JSON.stringify({ status: "enqueued", details: {} }), stderr: "" };
      if (args.includes("repos/acme/app/pulls/12/merge-async")) return { stdout: JSON.stringify(mode === "immediate" ? { status: "enqueued", details: {} } : { status: "pending", details: { uuid, expected_head_sha: "a".repeat(40), merge_action: "direct_merge", merge_method: "squash" } }), stderr: "" };
      if (args.some(arg => arg.includes("mergeQueueEntry"))) {
        if (membership === "unavailable") throw new Error("Queue read unavailable");
        return { stdout: JSON.stringify({ data: { repository: { pullRequest: { state: "OPEN", headRefOid: "a".repeat(40), mergeQueueEntry: membership ? { id: "queued" } : null, timelineItems: { nodes: [] } } } } }), stderr: "" };
      }
      return command(args, request);
    });
    try {
      await f.reconcile();
      vi.setSystemTime(Date.now() + 31_000);
      await f.reconcile();
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toMatchObject({ enqueued: true });
      expect(openSession).not.toHaveBeenCalled();
      expect(f.command.mock.calls.filter(([args]) => args.includes("PUT"))).toHaveLength(1);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it.each(["removed", "same-second-removal", "old-removal", "wrong-head-removal", "readded", "head-changed", "merged", "closed"])("reconciles enqueued merges only with definitive %s evidence", async outcome => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = Math.floor(Date.now() / 1000) * 1000 + 500;
    vi.setSystemTime(startedAt);
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12/merge-async")) return { stdout: JSON.stringify({ status: "enqueued", details: {} }), stderr: "" };
      if (args.some(arg => arg.includes("mergeQueueEntry"))) {
        const removed = { __typename: "RemovedFromMergeQueueEvent", createdAt: new Date(startedAt + (outcome === "old-removal" ? -60_000 : outcome === "same-second-removal" ? -500 : 1_000)).toISOString(), beforeCommit: { oid: (outcome === "wrong-head-removal" ? "b" : "a").repeat(40) } };
        const event = outcome === "readded" ? { __typename: "AddedToMergeQueueEvent" } : removed;
        return { stdout: JSON.stringify({ data: { repository: { pullRequest: {
          state: outcome === "merged" ? "MERGED" : outcome === "closed" ? "CLOSED" : "OPEN",
          headRefOid: (outcome === "head-changed" ? "b" : "a").repeat(40), mergeQueueEntry: null,
          timelineItems: { nodes: [event] },
        } } } }), stderr: "" };
      }
      return command(args, request);
    });
    try {
      await f.reconcile();
      vi.setSystemTime(startedAt + 31_000);
      await f.reconcile();
      const definitive = ["head-changed", "merged", "closed"].includes(outcome);
      if (definitive) expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
      else expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toMatchObject({ enqueued: true });
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe(outcome === "merged" || outcome === "closed" ? "terminal" : definitive ? "ready" : "waiting");
      expect(openSession).not.toHaveBeenCalled();
      expect(f.command.mock.calls.filter(([args]) => args.includes("PUT"))).toHaveLength(1);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  const queueActor = { __typename: "Bot", login: "github-merge-queue" };
  it.each([
    ["GitHub drops it", [{ at: 10, reason: "failed_checks", actor: queueActor }], 2, 40, "Waiting", "checks everything again at"],
    ["its stack fails", [{ at: 10, reason: "stack_invalidated", actor: queueActor }], 2, 40, "Waiting", "another pull request of its stack failed"],
    ["GitHub drops it every time", [10, 150, 290, 430, 570].map(at => ({ at, reason: "failed_checks", actor: queueActor })), 3, 330, "Action needed to merge", "dropped this pull request 3 times, the last time because its checks failed"],
    ["GitHub is merging it", [{ at: 30, reason: "merged", actor: queueActor }], 1, 40, "Waiting", "Waiting for a definitive GitHub merge queue outcome"],
    ["a person removes it", [{ at: 10, reason: "manual", actor: { __typename: "User", login: "mia" } }], 1, 40, "Action needed to merge", "mia removed this pull request from the merge queue"],
    ["a person removes it after GitHub dropped it", [{ at: 10, reason: "failed_checks", actor: queueActor }, { at: 70, reason: "manual", actor: { __typename: "User", login: "mia" } }], 1, 140, "Action needed to merge", "mia removed this pull request from the merge queue"],
    ["another app removes it", [{ at: 10, reason: "manual", actor: { __typename: "Bot", login: "release-bot" } }], 1, 80, "Action needed to merge", "release-bot removed this pull request from the merge queue (reason from GitHub: manual)"],
    ["no removal is on record", [], 1, 60, "Action needed to merge", "GitHub lists no removal after the Babysitter's request"],
  ])("requests an enqueued merge again only when GitHub dropped it: %s", async (_name, removals, requested, shownAt, title, summary) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct", verifyHostIdentity: true });
    const command = f.command.getMockImplementation()!;
    const started = Date.now();
    const events = removals.map(({ at, ...removal }) => ({ __typename: "RemovedFromMergeQueueEvent", createdAt: new Date(started + at * 60_000).toISOString(), ...removal }));
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12/merge-async")) return { stdout: JSON.stringify({ status: "enqueued", details: {} }), stderr: "" };
      if (args.some(arg => arg.includes("mergeQueueEntry"))) return { stdout: JSON.stringify({ data: { repository: { pullRequest: { state: "OPEN", headRefOid: "a".repeat(40), mergeQueueEntry: null,
        timelineItems: { nodes: events.filter(event => Date.parse(event.createdAt) <= Date.now()) } } } } }), stderr: "" };
      return command(args, request);
    });
    const requests = () => f.command.mock.calls.filter(([args]) => args.includes("PUT")).length;
    try {
      for (let minutes = 0; minutes <= 11 * 60; minutes += 10) {
        vi.setSystemTime(started + minutes * 60_000);
        await f.reconcile();
        if (minutes !== shownAt) continue;
        const deliveries = await f.runtime.inbox.pendingStatusDeliveries();
        const { notice, summary: shown } = babysitterActivity(deliveries.at(-1)!, (await f.runtime.inbox.get("acme/app", 12))!);
        expect(notice.title).toBe(title);
        expect(shown).toContain(summary);
      }
      expect(requests()).toBe(requested);
      expect(openSession).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it("parks an uncertain async merge while live mergeability is recalculated", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    let uncertain = false;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("PUT")) { uncertain = true; throw new Error("Connection reset after delivery"); }
      const result = await command(args, request);
      if (uncertain && args.includes("repos/acme/app/pulls/12")) return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), mergeable: null, mergeable_state: "unknown" }) };
      return result;
    });
    try {
      await f.reconcile();
      vi.setSystemTime(Date.now() + 31_000);
      await f.reconcile();
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeDefined();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
      expect(openSession).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it("parks model work until GitHub computes definitive mergeability", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    const command = f.command.getMockImplementation()!;
    let uncertain = true;
    f.command.mockImplementation(async (args, request) => {
      const result = await command(args, request);
      if (uncertain && args.includes("repos/acme/app/pulls/12")) return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), mergeable: null, mergeable_state: "unknown" }) };
      return result;
    });
    try {
      await f.reconcile();
      expect(openSession.mock.calls.length).toBe(0);
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current?.status).toBe("waiting");
      expect(current?.lease).toBeNull();
      expect(current?.wait?.retryAt).toBeGreaterThan(Date.now());
      expect(current?.lastResult).toMatch(/mergeability/i);
      uncertain = false;
      vi.setSystemTime(Date.now() + 121_000);
      await f.reconcile();
      expect(openSession.mock.calls.length).toBeGreaterThan(0);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it("runs the pass after GitHub leaves mergeability unknown for 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const result = await command(args, request);
      if (args.includes("repos/acme/app/pulls/12")) return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), mergeable: null, mergeable_state: "unknown" }) };
      return result;
    });
    try {
      const started = Date.now();
      await f.reconcile();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.wait?.retryAt).toBe(started + 120_000);
      for (let minutes = 2; minutes < 10; minutes += 2) {
        vi.setSystemTime(started + minutes * 60_000 + 1);
        await f.reconcile();
        expect(openSession).not.toHaveBeenCalled();
      }
      vi.setSystemTime(started + 10 * 60_000 + 1);
      await f.reconcile();
      expect(openSession).toHaveBeenCalled();
      expect(f.events.mock.calls.some(([name]) => name === "babysitter.mergeability.unknown_proceeding")).toBe(true);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it("observes normalization in the provider schema and retains verified publication", async () => {
    const f = await fixture(false, false, {
      result: {
        disposition: "park",
        text: "Repair published",
        wait: { kind: "checks" },
        reviewedHead: "invalid",
      },
    });
    f.choose("pushRepair");
    try {
      await f.reconcile();
      expect(f.events).toHaveBeenCalledWith(
        "babysitter.result.normalized",
        expect.objectContaining({ code: "invalid-wait", field: "wait" }),
      );
      expect(f.events).toHaveBeenCalledWith(
        "babysitter.result.normalized",
        expect.objectContaining({ code: "invalid-reviewed-head" }),
      );
      expect(f.events.mock.calls.filter(([name, payload]) =>
        name === "babysitter.result.normalized" && payload?.code === "invalid-wait",
      )).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.headSha).toBe("b".repeat(40));
      expect(f.passes).toHaveLength(1);
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
    } finally {
      await f.runtime.inbox.close();
    }
  });

  it("reports a valid stale assessment even when the pass records an external wait", async () => {
    const f = await fixture(false, false, { result: {
      disposition: "park", text: "Waiting on permission",
      reviewedHead: "c".repeat(40),
      wait: { kind: "external", reason: "Actions permission", wake: ["comment"] },
    } });
    try {
      await f.reconcile();
      expect(f.events).toHaveBeenCalledWith("babysitter.result.stale_assessment", expect.objectContaining({ reviewed_head: "c".repeat(40), head_sha: "a".repeat(40) }));
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
    } finally { await f.runtime.inbox.close(); }
  });

  it("records a park without assessment or wake as an observable retry", async () => {
    const f = await fixture();
    try {
      await f.reconcile();
      expect(f.events).toHaveBeenCalledWith(
        "babysitter.result.unqualified_park",
        expect.objectContaining({ head_sha: "a".repeat(40) }),
      );
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("ready");
    } finally {
      await f.runtime.inbox.close();
    }
  });

  it("keeps a reviewed-head result when an unrelated event moves the claim during the pass", async () => {
    const head = "a".repeat(40);
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "approval pending" },
      result: { disposition: "park", text: "Reviewed", reviewedHead: head } });
    f.beforeResult(async () => {
      await f.runtime.inbox.ingest("unrelated-edit-during-pass", "pull_request", {
        repository: { full_name: "acme/app" }, action: "edited",
        pull_request: { ...f.pr(), base: { ...f.pr().base, repo: { ...f.pr().base.repo, pushed_at: "2026-10-08T20:00:00Z", open_issues_count: 20 } } },
      });
    });
    try {
      await f.reconcile();
      expect(f.events.mock.calls.some(([name]) => name === "babysitter.result.unqualified_park")).toBe(false);
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current).toMatchObject({ status: "waiting", lastResult: "Reviewed", attempts: 0, wait: { headSha: head } });
      expect(current?.progressBudget?.count).toBe(1);
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toMatchObject({ head });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("checks a reviewed head again when new feedback arrives during the pass", async () => {
    const head = "a".repeat(40);
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "approval pending" },
      result: { disposition: "park", text: "Reviewed", reviewedHead: head } });
    f.beforeResult(async () => {
      f.beforeResult(() => {});
      await f.runtime.inbox.ingest("bot-review-during-pass", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 101, body: "Finding after the pass started", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: head },
      });
    });
    try {
      await f.reconcile();
      expect(f.events.mock.calls.some(([name]) => name === "babysitter.result.unqualified_park")).toBe(false);
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toMatchObject({ head });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
    } finally { await f.runtime.inbox.close(); }
  });

  it("discards a reviewed-head result when the head changes during the pass", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "approval pending" },
      result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    f.beforeResult(async () => {
      f.advanceHead("b".repeat(40));
      await f.runtime.inbox.ingest("external-push-during-pass", "pull_request", {
        repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr(),
      });
    });
    try {
      await f.reconcile();
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current?.pr?.head?.sha).toBe("b".repeat(40));
      expect(current?.wait).toBeUndefined();
      expect(current?.status).toBe("ready");
      expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeUndefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it("exposes scoped host state and the verified pushed head through MCP", async () => {
    const f = await fixture();
    f.choose("readRepairState");
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[0])).toContain("assignedHead");
      expect(JSON.stringify(f.operationResults[0])).toContain("a".repeat(40));
      expect(f.passes[0]?.tools).toContain("readFeedback");
    } finally { await f.runtime.inbox.close(); }
    const pushed = await fixture();
    pushed.choose("pushRepair");
    try {
      await pushed.reconcile();
      expect(JSON.stringify(pushed.operationResults[0])).toContain("b".repeat(40));
    } finally { await pushed.runtime.inbox.close(); }
  });

  it("reads the full assigned review body through the injected MCP tool", async () => {
    const f = await fixture();
    f.choose("readFeedback", { kind: "review", id: "41" });
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[0])).toContain("Fix value");
    } finally { await f.runtime.inbox.close(); }
  });

  it("preserves the dependency installation opt-out in the configured preset", () => {
    const agent = defineAgent({ extends: babysitter, options: { install: false } });
    expect(agent.install).toBe(false);
    expect(agent.options.install).toBe(false);
  });

  it.each(["repos/acme/app", "repos/acme/app/pulls?state=open&base=fix&per_page=100&page=1"])("parks the claim when branch safety read %s fails", async (path) => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes(path)) throw new Error("GitHub temporarily unavailable");
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
      expect((await f.runtime.inbox.get("acme/app", 12))?.lease).toBeNull();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt).toBeGreaterThan(Date.now());
      expect(await f.runtime.inbox.claim(1)).toEqual([]);
      expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it("keeps an unconfirmed direct merge fenced for reconciliation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    const uuid = "630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
    f.command.mockImplementation(async (args, request) => {
      if (args.includes(`repos/acme/app/pulls/12/merge-async/${uuid}`)) return { stdout: JSON.stringify({ status: "merged", details: { sha: "b".repeat(40) } }), stderr: "" };
      const result = await command(args, request);
      if (args.includes("-X") && args.includes("PUT")) {
        if (f.command.mock.calls.filter(([call]) => call.includes("PUT")).length === 1) throw new Error("Connection reset after merge request delivery");
        throw Object.assign(new Error("gh: Merge already pending (HTTP 409)"), { stdout: JSON.stringify({ status: "pending", details: { uuid, expected_head_sha: "a".repeat(40), merge_action: "direct_merge", merge_method: "squash" } }) });
      }
      return result;
    });
    try {
      await f.reconcile();
      expect(openSession).not.toHaveBeenCalled();
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeDefined();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).not.toBe("terminal");
      expect((await f.runtime.inbox.get("acme/app", 12))?.lease).toBeNull();
      vi.setSystemTime(Date.now() + 31_000);
      await f.reconcile();
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
      expect(f.command.mock.calls.filter(([args]) => args.includes("PUT"))).toHaveLength(2);
    } finally { vi.useRealTimers(); await f.runtime.inbox.close(); }
  });

  it("releases a rejected merge claim and records a timed retry", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("PUT")) throw new Error("gh: Base branch was modified. Review and try the merge again (HTTP 405)");
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect((await f.runtime.inbox.get("acme/app", 12))?.lease).toBeNull();
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt).toEqual(expect.any(Number));
      await f.reconcile();
      expect(f.command.mock.calls.filter(([args]) => args.includes("PUT"))).toHaveLength(1);
      expect(await f.runtime.inbox.directMergeAttempt("acme/app", 12)).toBeUndefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it("does not directly merge when feedback changes during the live readiness read", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    let delivered = false;
    f.command.mockImplementation(async (args, request) => {
      const result = await command(args, request);
      if (!delivered && args.includes("repos/acme/app/pulls/12")) {
        const snapshot = await f.runtime.inbox.get("acme/app", 12);
        if (snapshot?.hydrated && snapshot.lease) {
          delivered = true;
          await f.runtime.inbox.ingest("merge-race-feedback", "issue_comment", {
            repository: { full_name: "acme/app" }, issue: { number: 12, pull_request: {} },
            action: "created", comment: { id: 99, body: "Please address this before merging", user: { login: "developer" } },
          });
        }
      }
      return result;
    });
    try {
      await f.reconcile();
      expect(delivered).toBe(true);
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    ["GitHub reports the PR is not clean", { merge: "direct", mergeableState: "blocked" }],
    ["merge.ready vetoes the merge", { merge: { strategy: "direct", ready: () => "needs a maintainer approval" } }],
  ] as const)("runs a normal pass when %s", async (_case, preset) => {
    const f = await fixture(false, false, preset);
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT"))).toBe(false);
      expect(openSession).toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("uses the configured merge method", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", method: "rebase" } });
    try {
      await f.reconcile();
      const merge = f.command.mock.calls.find(([args]) => args.join(" ").includes("-X PUT"));
      expect(merge?.[0]).toContain("merge_method=rebase");
    } finally { await f.runtime.inbox.close(); }
  });

  it("validates driver and merge options when the Agent is defined", () => {
    // @ts-expect-error -- an unknown merge mode is rejected at runtime too.
    expect(() => defineAgent({ extends: babysitter, options: { merge: "yes" } })).toThrow(/merge must be/);
    // @ts-expect-error -- only provider Drivers can repair a checkout.
    expect(() => defineAgent({ extends: babysitter, options: { driver: "model" } })).toThrow(/driver must be/);
    expect(() => defineAgent({ extends: babysitter, options: { noFindingsReviews: [""] } })).toThrow(/noFindingsReviews cannot contain an empty prefix/);
    expect(() => defineAgent({ extends: babysitter, options: { merge: { strategy: "direct", method: "fast-forward" as "squash" } } })).toThrow(/merge.method/);
    expect(() => defineAgent({ extends: babysitter, options: { merge: { strategy: "direct", markDraftsReady: [" "] } } })).toThrow(expect.objectContaining({ code: "PRESETS_MERGE_DRAFT_AUTHORS_INVALID" }));
  });

  describe("merge.markDraftsReady", () => {
    const markReady = (f: Awaited<ReturnType<typeof fixture>>) => f.command.mock.calls.filter(([args]) => args.join(" ").includes("markPullRequestReadyForReview"));
    async function reviewedDraft(merge: unknown) {
      const f = await fixture(false, false, { merge, draft: true });
      await f.runtime.inbox.ingest("draft-opened", "pull_request", { repository: { full_name: "acme/app" }, action: "opened", pull_request: f.pr() });
      const snapshot = (await f.runtime.inbox.get("acme/app", 12))!;
      await f.runtime.inbox.setMeta("review-assessment:acme/app#12", { version: 2, head: f.pr().head.sha, evidenceKey: mergeReviewEvidenceKey(snapshot), feedback: [] });
      return f;
    }

    it("marks a listed author's reviewed draft ready instead of waiting on it", async () => {
      const f = await reviewedDraft({ strategy: "direct", markDraftsReady: ["Developer"] });
      try {
        await f.reconcile();
        expect(markReady(f)).toHaveLength(1);
        expect(markReady(f)[0]![0]).toContain("id=PR_12");
        expect(f.passes).toHaveLength(0);
        expect(f.command.mock.calls.some(([args]) => args.includes("PUT"))).toBe(false);
        expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "waiting", lastResult: "Marked the draft ready for review so it can merge." });
        expect(f.events).toHaveBeenCalledWith("babysitter.draft.ready", expect.objectContaining({ head_sha: f.pr().head.sha }));
      } finally { await f.runtime.inbox.close(); }
    });

    it("marks a listed author's green draft ready before any review assessment", async () => {
      const f = await fixture(false, false, { merge: { strategy: "direct", markDraftsReady: ["Developer"] }, draft: true });
      try {
        await f.runtime.inbox.ingest("draft-opened", "pull_request", { repository: { full_name: "acme/app" }, action: "opened", pull_request: f.pr() });
        expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeUndefined();
        await f.reconcile();
        expect(markReady(f)).toHaveLength(1);
        expect(f.passes).toHaveLength(0);
        expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "waiting", lastResult: "Marked the draft ready for review so it can merge." });
      } finally { await f.runtime.inbox.close(); }
    });

    it("leaves drafts alone by default and for authors it does not list", async () => {
      for (const merge of ["direct", { strategy: "direct", markDraftsReady: ["maintainer"] }]) {
        const f = await reviewedDraft(merge);
        try {
          await f.reconcile();
          expect(markReady(f)).toHaveLength(0);
          expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "waiting", lastResult: "Mark this draft ready for review so Babysitter can recheck merge requirements." });
        } finally { await f.runtime.inbox.close(); }
      }
    });
  });

  it("maps lifecycle labels into the shared PR filter", () => {
    const filter = { repository: { allow: ["acme/app"] }, author: { allow: ["octocat"] } };
    expect(resolveBabysitterLifecycleFilter(filter, { labels: { require: ["agent:repair"], deny: ["agent:paused"] } })).toEqual({
      ...filter,
      labels: { allow: ["agent:repair"], deny: ["agent:paused"] },
    });
    expect(resolveBabysitterLifecycleFilter({ ...filter, labels: { deny: ["hold"] } }, undefined)).toEqual({ ...filter, labels: { deny: ["hold"] } });
    expect(() => resolveBabysitterLifecycleFilter(filter, null as never)).toThrow(/lifecycle must be an object/);
    expect(() => resolveBabysitterLifecycleFilter(filter, { labels: null as never })).toThrow(/must be an object/);
    expect(() => resolveBabysitterLifecycleFilter(filter, { labels: { require: null as never } })).toThrow(/arrays/);
    expect(() => resolveBabysitterLifecycleFilter(filter, { labels: { deny: null as never } })).toThrow(/arrays/);
    expect(() => resolveBabysitterLifecycleFilter({ labels: { allow: ["repair"] } }, { labels: { require: ["agent:repair"] } })).toThrow(/lifecycle labels or filter\.labels/);
    expect(() => resolveBabysitterLifecycleFilter(filter, { labels: { require: [""] } })).toThrow(/non-empty strings/);
  });

  it("selects only PRs from people with write access and skips babysitter:skip by default", () => {
    const writeAccess = { allow: ["OWNER", "MEMBER", "COLLABORATOR"] };
    expect(resolveBabysitterLifecycleFilter({}, {})).toEqual({ authorAssociation: writeAccess, labels: { deny: ["babysitter:skip"] } });
    expect(resolveBabysitterLifecycleFilter({ author: { allow: ["renovate[bot]"] } }, {})).toEqual({ author: { allow: ["renovate[bot]"] }, labels: { deny: ["babysitter:skip"] } });
    expect(resolveBabysitterLifecycleFilter({ authorAssociation: {} }, { labels: {} })).toEqual({ authorAssociation: {} });
    expect(resolveBabysitterLifecycleFilter({}, { labels: { require: ["agent:repair"] } })).toEqual({ authorAssociation: writeAccess, labels: { allow: ["agent:repair"] } });
  });

  it("leaves an outside contributor's PR alone without an author rule", async () => {
    const outside = await fixture(false, false, { authorAssociation: "NONE", options: { filter: {} } });
    try {
      await outside.reconcile();
      expect(outside.passes).toHaveLength(0);
    } finally { await outside.runtime.inbox.close(); }
    const member = await fixture(false, false, { options: { filter: {} } });
    try {
      await member.reconcile();
      expect(member.passes).toHaveLength(1);
    } finally { await member.runtime.inbox.close(); }
  });

  it("repairs an outside contributor's PR once a reviewer with verified write access approves it", async () => {
    const approved = async (reviewer: string) => {
      const f = await fixture(false, false, { authorAssociation: "NONE", options: { filter: {}, lifecycle: { approval: true } } });
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation(async (args, request) => {
        const path = args.find(arg => arg.startsWith("repos/")) ?? "";
        if (path.startsWith("repos/acme/app/pulls/12/reviews")) {
          return { stdout: JSON.stringify({ id: 7, user: { login: reviewer }, author_association: "MEMBER", state: "APPROVED", commit_id: f.pr().head.sha, submitted_at: "2026-11-19T00:00:00Z", body: "" }), stderr: "" };
        }
        if (path.startsWith("repos/acme/app/collaborators/")) return { stdout: JSON.stringify({ permission: path.includes("/maintainer/") ? "write" : "read" }), stderr: "" };
        return await command(args, request);
      });
      return f;
    };
    const maintainer = await approved("maintainer");
    try {
      await maintainer.reconcile();
      expect(maintainer.passes).toHaveLength(1);
    } finally { await maintainer.runtime.inbox.close(); }
    const reader = await approved("reader");
    try {
      await reader.reconcile();
      expect(reader.passes).toHaveLength(0);
    } finally { await reader.runtime.inbox.close(); }
  });

  it("merges directly and holds outside contributors for approval by default", () => {
    expect(resolveBabysitterMerge(babysitter.options.merge)).toEqual({ mode: "direct", method: "squash", ready: approvedIfOutside, foldStacks: true });
    expect(resolveBabysitterMerge({ strategy: "direct", method: "rebase" })).toEqual({ mode: "direct", method: "rebase", ready: approvedIfOutside, foldStacks: true });
    expect(resolveBabysitterMerge({ strategy: "direct", markDraftsReady: ["Octocat"] })).toEqual({ mode: "direct", method: "squash", ready: approvedIfOutside, foldStacks: true, markDraftsReady: new Set(["octocat"]) });
  });

  it("applies lifecycle labels before admitting a model pass", async () => {
    const f = await fixture(false, false, { options: { filter: {}, lifecycle: { labels: { require: ["repair"] } } } });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("ignores deployment preview bots by default, and a list replaces them", () => {
    expect(defineAgent({ extends: babysitter, options: {} }).ignoreFeedbackAuthors).toEqual(["pkg-pr-new[bot]", "vercel[bot]", "cloudflare-workers-and-pages[bot]", "netlify[bot]"]);
    expect(defineAgent({ extends: babysitter, options: { ignoreFeedbackAuthors: ["preview[bot]"] } }).ignoreFeedbackAuthors).toEqual(["preview[bot]"]);
    expect(defineAgent({ extends: babysitter, options: { ignoreFeedbackAuthors: [] } }).ignoreFeedbackAuthors).toEqual([]);
    expect(defineAgent({ extends: babysitter, options: { ignoreFeedbackAuthors: [...babysitter.options.ignoreFeedbackAuthors, "review[bot]"] } }).ignoreFeedbackAuthors).toHaveLength(5);
  });

  it("validates the throughput options when the Agent is defined", () => {
    expect(() => defineAgent({ extends: babysitter, options: { ignoreFeedbackAuthors: [" "] } })).toThrow(/ignoreFeedbackAuthors must list GitHub logins/);
    for (const authorAssociation of [{ allow: ["member"] }, { deny: "NONE" }, ["MEMBER"]]) {
      expect(() => defineAgent({ extends: babysitter, options: { filter: { authorAssociation: authorAssociation as never } } })).toThrow(/filter\.authorAssociation must be/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { filter: { authorAssociation: { allow: ["OWNER", "MEMBER"], deny: ["NONE"] } } } })).not.toThrow();
    for (const noProgressBudget of [0, 1.5]) {
      expect(() => defineAgent({ extends: babysitter, options: { noProgressBudget } })).toThrow(/noProgressBudget must be a positive integer or false/);
    }
    for (const reviewPushBudget of [0, 1.5, true as unknown as number]) {
      expect(() => defineAgent({ extends: babysitter, options: { reviewPushBudget } })).toThrow(/reviewPushBudget must be a positive integer or false/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { reviewPushBudget: false } })).not.toThrow();
    for (const minorReviewRounds of [0, 1.5, true as unknown as number]) {
      expect(() => defineAgent({ extends: babysitter, options: { minorReviewRounds } })).toThrow(/minorReviewRounds must be a positive integer or false/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { minorReviewRounds: 2, reviewPushBudget: false } })).toThrow(/minorReviewRounds needs a reviewPushBudget/);
    for (const reviewConvergencePushes of [0, 2.5, "2" as unknown as number]) {
      expect(() => defineAgent({ extends: babysitter, options: { reviewConvergencePushes } })).toThrow(/reviewConvergencePushes must be a positive integer or false/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { ignoreAssessedBotThreads: "yes" as unknown as boolean } })).toThrow(/ignoreAssessedBotThreads must be a boolean/);
    for (const codeReview of [true, { maxRounds: 0 }, { maxRounds: 1.5 }, { instructions: " " }, { rounds: 2 }, { repositories: ["*"] }, { review: true }] as unknown as false[]) {
      expect(() => defineAgent({ extends: babysitter, options: { codeReview } })).toThrow(/codeReview must be false or \{ maxRounds, instructions, repositories, review \}/);
    }
    for (const codeReview of [{}, { maxRounds: 2, instructions: "Review it." }]) expect(() => defineAgent({ extends: babysitter, options: { codeReview } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { minorReviewRounds: 2, reviewConvergencePushes: 2, ignoreAssessedBotThreads: true } })).not.toThrow();
    for (const dailyPassBudget of [0, 2.5, "16" as unknown as number]) {
      expect(() => defineAgent({ extends: babysitter, options: { dailyPassBudget } })).toThrow(/dailyPassBudget must be a positive integer or false/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { dailyPassBudget: false } })).not.toThrow();
    for (const repositoryPriorityMinutes of [[], { app: 5 }, { "org/lib": -1 }, { "org/lib": 0.5 }, { "org/lib": "10" }]) {
      expect(() => defineAgent({ extends: babysitter, options: { repositoryPriorityMinutes: repositoryPriorityMinutes as never } })).toThrow(/repositoryPriorityMinutes must be/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { repositoryPriorityMinutes: { "org/lib": 10 } } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { deferWhilePending: "yes" as unknown as boolean } })).toThrow(/deferWhilePending must be a boolean/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { command: "" } } })).toThrow(/install must be a boolean or \{ command, args, cache, concurrency, required, refreshes \}/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { concurrency: 0 } } })).toThrow(/install must be/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { required: "yes" as unknown as boolean } } })).toThrow(/install must be/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { refreshes: 0 } } })).toThrow(/install must be/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { concurrency: 4, required: true, refreshes: 2 } } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { ciRecovery: "no" as unknown as boolean } })).toThrow(/ciRecovery must be a boolean/);
    for (const mainRepair of [{}, { workflows: [] }, { workflows: [" "] }, { workflows: ["ci"], repositories: ["app"] }, { workflows: ["ci"], stuckJobMinutes: 0 }, { workflows: ["ci"], stuckJobMinutes: true }, true]) {
      expect(() => defineAgent({ extends: babysitter, options: { mainRepairBranchPrefix: "repair-main-", mainRepair: mainRepair as never } })).toThrow(/mainRepair must be/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { mainRepair: { workflows: ["ci"] } } })).toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_MAIN_REPAIR_NEEDS_PREFIX" }));
    expect(() => defineAgent({ extends: babysitter, options: { mainRepairBranchPrefix: "repair-main-", mainRepair: { workflows: ["ci", "pkg.pr.new"], repositories: ["acme/app"], stuckJobMinutes: false } } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { repairStackChildren: "yes" as unknown as boolean } })).toThrow(/repairStackChildren must be a boolean/);
    expect(() => defineAgent({ extends: babysitter, options: { repairStackChildren: true, merge: false } })).toThrow(/repairStackChildren requires merge: "direct"/);
    expect(() => defineAgent({ extends: babysitter, options: { repairStackChildren: true } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { repairStackChildren: true, merge: "direct" } })).not.toThrow();
    for (const modelConcurrency of [0, 1.5]) {
      expect(() => defineAgent({ extends: babysitter, options: { modelConcurrency } })).toThrow(/modelConcurrency must be a positive integer/);
    }
    for (const providerCooldownMs of [0, 999, 60 * 60_000 + 1, 1.5]) {
      expect(() => defineAgent({ extends: babysitter, options: { providerCooldownMs } })).toThrow(/providerCooldownMs must be an integer/);
    }
    expect(() => defineAgent({ extends: babysitter, options: { ciRecovery: false, modelConcurrency: 2, providerCooldownMs: 60_000 } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { install: { args: ["install"] } } })).toThrow(/install must be/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { cache: { entries: 0 } } } })).toThrow(/install must be/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { cache: { directory: "" } } } })).toThrow(/install must be/);
    expect(() => defineAgent({ extends: babysitter, options: { install: { cache: { directory: "/var/cache/vitehub", entries: 4 } } } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { install: { cache: false } } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { install: { command: "pnpm", args: ["install", 1 as unknown as string] } } })).toThrow(/install must be/);
    expect(() => defineAgent({ extends: babysitter, options: { admission: { inputTokens: { daily: 1e9 }, minFreeTmpMb: false, paused: false, check: () => undefined } } })).not.toThrow();
    expect(() => defineAgent({ extends: babysitter, options: { admission: { inputTokens: { hourly: -1 } } } })).toThrow(/admission must be/);
    expect(() => defineAgent({ extends: babysitter, options: { admission: { paused: "yes" as unknown as boolean } } })).toThrow(/admission must be/);
    expect(() => defineAgent({ extends: babysitter, options: { placement: {} as BabysitterPlacement } })).toThrow(/placement must be/);
    expect(() => defineAgent({ extends: babysitter, options: { placement: { place: () => ({ release() {} }), admitted: 2 as unknown as () => number } } })).toThrow(expect.objectContaining({ code: "PRESETS_BABYSITTER_OPTION_INVALID" }));
    expect(() => defineAgent({ extends: babysitter, options: { ignoreFeedbackAuthors: ["vercel[bot]"], noProgressBudget: false, deferWhilePending: false, install: { command: "pnpm", args: ["install"] } } })).not.toThrow();
  });

  it("stops waking for automated review after the review push budget is spent, then parks with a reason", async () => {
    const f = await fixture(false, false, { options: { reviewPushBudget: 1, deferWhilePending: false } });
    f.choose("pushRepair");
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      f.choose(undefined);
      const pushed = f.pr().head.sha;
      expect((await f.runtime.inbox.get("acme/app", 12))?.reviewPushBudget).toEqual({ count: 1, heads: [pushed] });
      await f.runtime.inbox.ingest("head-pushed", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await f.runtime.inbox.ingest("bot-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 201, body: "Consider renaming this.", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: pushed },
      });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      await f.runtime.inbox.ingest("edited", "pull_request", { repository: { full_name: "acme/app" }, action: "edited", sender: { login: "developer", type: "User" },
        pull_request: { ...f.pr(), title: "Fix value now" } });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      const parked = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(parked.status).toBe("waiting");
      expect(parked.wait?.reason).toBe("review-push-budget");
      expect(parked.lastResult).toMatch(/1 review-driven push.*person's comment or review/);
      expect(f.events).toHaveBeenCalledWith("babysitter.wait.kept", expect.objectContaining({ reason: "review-push-budget", avoided_invocation: true }));
      await f.runtime.inbox.ingest("human-comment", "issue_comment", { repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
        comment: { id: 202, body: "Please rename it after all.", user: { login: "developer", type: "User" } } });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
    } finally { await f.runtime.inbox.close(); }
  });

  it("asks each pass for its automated review class and settles review after minorReviewRounds minor heads", async () => {
    const result: Record<string, unknown> = { disposition: "park", text: "Assessed; only a P2 finding is left.", automatedReview: "P2" };
    const f = await fixture(false, false, { result, options: { minorReviewRounds: 2, deferWhilePending: false } });
    const botReview = (id: number) => f.runtime.inbox.ingest(`bot-review-${id}`, "pull_request_review", {
      repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
      review: { id, body: `Finding ${id}`, user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
    });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(f.passes[0]!.prompt).toContain("<automated-review-severity>");
      expect((await f.runtime.inbox.get("acme/app", 12))?.reviewPushBudget).toEqual({ count: 0, heads: [], minorHeads: ["a".repeat(40)] });
      const next = "d".repeat(40);
      f.advanceHead(next);
      await f.runtime.inbox.ingest("head-pushed", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect((await f.runtime.inbox.get("acme/app", 12))?.reviewPushBudget).toEqual({ count: 3, heads: [next], minorHeads: ["a".repeat(40), next] });
      await botReview(401);
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      const parked = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(parked.wait?.reason).toBe("review-push-budget");
      expect(parked.lastResult).toMatch(/^Automated review settled: 2 heads in a row had no finding above P2/);
    } finally { await f.runtime.inbox.close(); }
  });

  it("asks for a class-level fix from reviewConvergencePushes review-driven pushes on", async () => {
    const f = await fixture(false, false, { options: { reviewConvergencePushes: 1, deferWhilePending: false } });
    f.choose("pushRepair");
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      expect(f.passes[0]!.prompt).not.toContain("<review-convergence>");
      f.choose(undefined);
      await f.runtime.inbox.ingest("head-pushed", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await f.runtime.inbox.ingest("bot-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 501, body: "Another alias case is missing.", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect(f.passes[1]!.prompt).toContain("<review-convergence>\nThis PR already has 1 review-driven repair pushes.");
    } finally { await f.runtime.inbox.close(); }
  });

  it("asks each pass to run its own code review only with codeReview, and skips a head that already had one", async () => {
    const plain = await fixture();
    try {
      await plain.reconcile();
      expect(plain.passes[0]!.prompt).not.toContain("<code-review>");
    } finally { await plain.runtime.inbox.close(); }
    const head = "a".repeat(40);
    const f = await fixture(false, false, {
      options: { codeReview: { maxRounds: 2 }, deferWhilePending: false },
      result: { disposition: "park", text: "Reviewed", codeReview: { head, rounds: 1, verdict: "minor", findings: { P0: 0, P1: 0, P2: 1 } } },
    });
    try {
      await f.reconcile();
      expect(f.passes[0]!.prompt).toContain("<code-review>");
      expect(f.passes[0]!.prompt).toContain("Start at most 2 reviewer rounds in this pass.");
      expect(f.passes[0]!.prompt).toContain(`<reviewer-instructions>\n${codeReviewInstructions}\n</reviewer-instructions>`);
      expect(f.passes[0]!.prompt).not.toContain("already had its code review");
      await f.runtime.inbox.ingest("person-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 701, body: "Please rename the helper.", user: { login: "maintainer", type: "User" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect(f.passes[1]!.prompt).toContain(`HEAD ${head} already had its code review in an earlier pass, with verdict minor.`);
    } finally { await f.runtime.inbox.close(); }
  });

  describe("a direct merge with codeReview", () => {
    const report = (P1 = 0) => ({ head: "a".repeat(40), rounds: 1, verdict: P1 ? "blocking" : "clean", findings: { P0: 0, P1, P2: 0 } });
    const reviewed = (findings = 0) => ({ disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40), codeReview: report(findings) });
    const direct = (preset: Parameters<typeof fixture>[2] = {}) => fixture(false, false, {
      ...preset, merge: preset.merge ?? "direct", result: preset.result ?? reviewed(), options: { codeReview: {}, ...preset.options },
    });
    const compareReturns = (f: Awaited<ReturnType<typeof fixture>>, patches: Record<string, string>) => {
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation(async (args, request) => {
        const head = /^repos\/acme\/app\/compare\/main\.\.\.(\w+)\?per_page=1$/.exec(args.find(arg => arg.startsWith("repos/")) ?? "")?.[1];
        if (!head) return command(args, request);
        return { stdout: JSON.stringify({ status: "ahead", behind_by: 0, files: [{ filename: "source.ts", status: "modified", sha: head, patch: patches[head] }] }), stderr: "" };
      });
    };
    const reconcileAfterWait = async (f: Awaited<ReturnType<typeof fixture>>) => {
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      const now = vi.spyOn(Date, "now").mockReturnValue(waiting!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
    };

    it("waits for the review of a green PR that no pass reviewed, then merges", async () => {
      const f = await direct();
      f.beforeResult(() => { expect(merged(f)).toBe(false); });
      try {
        await f.reconcile();
        expect(f.passes).toHaveLength(1);
        await reconcileAfterWait(f);
        expect(f.passes).toHaveLength(1);
        expect(merged(f)).toBe(true);
      } finally { await f.runtime.inbox.close(); }
    });

    it("merges without a review in a repository that codeReview does not select", async () => {
      const f = await direct({ options: { codeReview: { repositories: ["other/app"] } } });
      try {
        await f.reconcile();
        expect(f.passes).toHaveLength(0);
        expect(merged(f)).toBe(true);
      } finally { await f.runtime.inbox.close(); }
    });

    it("does not merge after a pass that reports no review or leaves a P1 open", async () => {
      for (const result of [reviewed(1), { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) }]) {
        const f = await direct({ result });
        try {
          await f.reconcile();
          await reconcileAfterWait(f);
          expect(f.passes).toHaveLength(2);
          expect(merged(f)).toBe(false);
        } finally { await f.runtime.inbox.close(); }
      }
    });

    it("forgets a clean review once a later pass leaves a P1 open on the same head, or the base branch changes", async () => {
      const values = new Map<string, unknown>();
      const store = { meta: async (key: string) => values.get(key), setMeta: async (key: string, value: unknown) => { values.set(key, value); } };
      const pr = (ref: string) => ({ repository: "acme/app", number: 12, pr: { number: 12, head: { sha: "a".repeat(40) }, base: { ref } } });
      const missing = (ref: string) => codeReviewMissing(store, { page: async () => undefined }, pr(ref), new AbortController().signal);
      const target = { repository: "acme/app", number: 12, baseRef: "main" };
      const clean = { head: "a".repeat(40), rounds: 1, verdict: "clean" as const, findings: { P0: 0, P1: 0, P2: 0 } };
      await recordCodeReview(store, target, clean);
      expect(await missing("main")).toBe(false);
      expect(await missing("feat/parent")).toBe(true);
      await recordCodeReview(store, target, { ...clean, verdict: "blocking", findings: { P0: 0, P1: 1, P2: 0 } });
      expect(await missing("main")).toBe(true);
    });

    it.each([
      ["keeps the review when a new head only moved the same change", "@@ -9,2 +9,3 @@ value\n+one", 1],
      ["reviews a new head that changes something else", "@@ -1,2 +1,3 @@ value\n+two", 2],
    ])("%s", async (_name, patch, passes) => {
      const f = await direct();
      const next = "e".repeat(40);
      compareReturns(f, { ["a".repeat(40)]: "@@ -1,2 +1,3 @@ value\n+one", [next]: patch });
      try {
        await f.reconcile();
        expect(f.passes).toHaveLength(1);
        expect(merged(f)).toBe(false);
        f.advanceHead(next);
        await f.runtime.inbox.ingest("head-moved", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
        await f.reconcile();
        expect(f.passes).toHaveLength(passes);
        expect(merged(f)).toBe(passes === 1);
      } finally { await f.runtime.inbox.close(); }
    });
  });

  it("exposes the host reviewer only on selected repositories and enforces the round limit", async () => {
    const review = vi.fn(async () => "clean");
    for (const repositories of [[], ["other/app"], ["ACME/App"]]) {
      const selected = repositories[0] === "ACME/App";
      const f = await fixture(false, false, {
        remoteSandbox: true, sandbox: true, operationCount: 2,
        options: { codeReview: { repositories, review, maxRounds: 1 }, deferWhilePending: false },
      });
      if (selected) f.choose("reviewCommit");
      try {
        await f.reconcile();
        const pass = f.passes[0]!;
        expect(pass.tools.includes("reviewCommit")).toBe(selected);
        expect(pass.prompt.includes("<code-review>")).toBe(selected);
        expect(pass.prompt).not.toContain("spawn_agent");
        if (selected) {
          expect(pass.prompt).toContain("Call reviewCommit");
          expect(review).toHaveBeenCalledWith(expect.objectContaining({ base: f.pr().base.sha, head: f.pr().head.sha, instructions: codeReviewInstructions }));
          expect(JSON.stringify(f.operationResults[1])).toContain("round limit");
        }
      } finally { await f.runtime.inbox.close(); }
    }
    expect(review).toHaveBeenCalledOnce();
  });

  it("keeps read tools working after new evidence arrives mid-pass", async () => {
    const f = await fixture();
    f.choose("readFeedback", { kind: "review", id: "41" });
    f.onRepair(async () => {
      await f.runtime.inbox.ingest("mid-pass-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 601, body: "One more finding.", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
    });
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[0])).toContain("Fix value");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("ends the pass at the first write that new evidence refuses (cancellation delayed: %s)", async (delayCancellation) => {
    const abort = AbortController.prototype.abort;
    const cancellation = vi.spyOn(AbortController.prototype, "abort").mockImplementation(function (this: AbortController, reason?: unknown) {
      if (delayCancellation && reason instanceof DOMException && reason.message === "Pull request evidence changed.") return;
      abort.call(this, reason);
    });
    const f = await fixture(false, false, { expectedOperationErrorAt: 0 });
    f.choose("updatePullRequest", { title: "Fix value now" });
    f.onRepair(async () => {
      await f.runtime.inbox.ingest("mid-pass-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 602, body: "One more finding.", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
    });
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[0])).toContain("evidence changed");
      expect(f.events).toHaveBeenCalledWith("babysitter.pass.evidence_changed", expect.objectContaining({ head_sha: f.pr().head.sha, changes: ["reviews:602"] }));
      expect(f.events).toHaveBeenCalledWith("babysitter.owner.cancelled", expect.objectContaining({ cause: "Pull request evidence changed.", evidence_changes: ["reviews:602"], repair_pushed: false }));
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.status).toBe("ready");
      expect(current.lastResult).toBe("Pass interrupted; current webhook state retained.");
    } finally {
      cancellation.mockRestore();
      await f.runtime.inbox.close();
    }
  });

  it("reports a new review after a verified push without losing the pushed head", async () => {
    const f = await fixture(false, false, { expectedOperationErrorAt: 0 });
    f.choose("pushRepair");
    const push = f.push.getMockImplementation()!;
    f.push.mockImplementation(async (target, options) => {
      const head = await push(target, options);
      await f.runtime.inbox.ingest("push-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 604, body: "One more finding.", user: { login: "reviewer", type: "User" }, state: "COMMENTED", commit_id: head },
      });
      await options?.afterPush?.(head);
      return head;
    });
    try {
      await f.reconcile();
      expect(f.events).toHaveBeenCalledWith("babysitter.owner.cancelled", expect.objectContaining({
        repair_pushed: true, pushed_head: f.pr().head.sha, evidence_changes: expect.arrayContaining(["reviews:604"]),
      }));
      expect(f.push).toHaveBeenCalledOnce();
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.status).toBe("waiting");
      expect(current.lastRepair?.head).toBe(f.pr().head.sha);
      expect(current.reviews["604"]).toBeDefined();
      expect(current.generation).toBeGreaterThan(current.handled);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    ["a push to the base branch", "push", { ref: "refs/heads/main", after: "c".repeat(40) }],
    ["a bot editing its panel comment", "issue_comment", { action: "edited", issue: { number: 12, pull_request: {} },
      comment: { id: 800, body: "Preview ready.", user: { login: "pkg-pr-new[bot]", type: "Bot" }, updated_at: "2026-12-03T10:00:00Z" } }],
  ] as const)("keeps the pass running when %s moves the generation but not its evidence", async (_name, event, payload) => {
    const f = await fixture(false, false, { merge: false, result: {
      disposition: "park", text: "Needs a maintainer", wait: { kind: "external", reason: "Needs a maintainer" },
    } });
    await f.runtime.inbox.ingest("panel-created", "issue_comment", { repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
      comment: { id: 800, body: "Preview building.", user: { login: "pkg-pr-new[bot]", type: "Bot" }, updated_at: "2026-12-03T09:00:00Z" } });
    f.choose("updatePullRequest", { title: "Fix value now" });
    f.onRepair(async () => {
      const before = (await f.runtime.inbox.get("acme/app", 12))!.generation;
      await f.runtime.inbox.ingest("mid-pass-event", event, { repository: { full_name: "acme/app" }, ...payload });
      expect((await f.runtime.inbox.get("acme/app", 12))!.generation).toBeGreaterThan(before);
    });
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[0])).not.toContain("evidence changed");
      expect(f.events).not.toHaveBeenCalledWith("babysitter.pass.evidence_changed", expect.anything());
      expect(f.events).not.toHaveBeenCalledWith("babysitter.owner.cancelled", expect.anything());
      const parked = await f.runtime.inbox.get("acme/app", 12);
      expect(parked).toMatchObject({ status: "waiting", wait: { kind: "external", reason: "Needs a maintainer", headSha: f.pr().head.sha } });
      expect(parked!.generation).toBeGreaterThan(parked!.handled);
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    ["the pass's own edit", testHostLogin, "Bot", "Own body", false],
    ["another person's edit", "developer", "User", "Maintainer body", true],
    ["another person matching the pending edit", "developer", "User", "Own body", true],
    ["an unverified bot matching the pending edit", "other[bot]", "Bot", "Own body", true],
  ] as const)("ends the pass after a description edit only when it is not %s", async (_name, login, type, edited, ends) => {
    const f = await fixture(false, false, { merge: false, verifyHostIdentity: true, operationCount: 2, operationInputs: [{ body: "Own body" }, { title: "Fix value now" }],
      ...ends ? { expectedOperationErrorAt: 1 } : {} });
    f.choose("updatePullRequest");
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const result = await command(args, request);
      if (args.includes("PATCH") && args.includes("body=Own body")) {
        await f.runtime.inbox.ingest(`edited-${login}`, "pull_request", { repository: { full_name: "acme/app" }, action: "edited",
          sender: { login, type }, changes: { body: { from: f.pr().body } }, pull_request: { ...f.pr(), body: edited } });
      }
      return result;
    });
    try {
      await f.reconcile();
      if (ends) {
        expect(JSON.stringify(f.operationResults[1])).toContain("evidence changed");
        expect(f.events).toHaveBeenCalledWith("babysitter.pass.evidence_changed", expect.objectContaining({ changes: ["pr.body"] }));
      } else {
        expect(f.events).not.toHaveBeenCalledWith("babysitter.pass.evidence_changed", expect.anything());
        expect(f.command.mock.calls.some(([args]) => args.includes("PATCH") && args.includes("title=Fix value now"))).toBe(true);
      }
    } finally { await f.runtime.inbox.close(); }
  });

  it("refuses the next write when a maintainer restores the first of two descriptions", async () => {
    const f = await fixture(false, false, { merge: false, verifyHostIdentity: true, operationCount: 3, expectedOperationErrorAt: 2,
      operationInputs: [{ body: "First body" }, { body: "Second body" }, { title: "Fix value now" }] });
    f.choose("updatePullRequest");
    const command = f.command.getMockImplementation()!;
    const edit = (body: string, login: string, type: string) => f.runtime.inbox.ingest(`edited-${body}-${login}`, "pull_request", {
      repository: { full_name: "acme/app" }, action: "edited", sender: { login, type }, changes: { body: { from: f.pr().body } }, pull_request: { ...f.pr(), body },
    });
    f.command.mockImplementation(async (args, request) => {
      const result = await command(args, request);
      if (args.includes("PATCH") && args.includes("body=First body")) await edit("First body", testHostLogin, "Bot");
      if (args.includes("PATCH") && args.includes("body=Second body")) {
        await edit("Second body", testHostLogin, "Bot");
        await edit("First body", "developer", "User");
      }
      return result;
    });
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[2])).toContain("evidence changed");
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH") && args.includes("title=Fix value now"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("starts the model when the generation moves before dispatch but the evidence does not", async () => {
    const f = await fixture(false, false, { merge: false });
    const recordModelPass = f.runtime.inbox.recordModelPass.bind(f.runtime.inbox);
    const record = vi.spyOn(f.runtime.inbox, "recordModelPass").mockImplementationOnce(async (...args) => {
      await f.runtime.inbox.ingest("base-push", "push", { repository: { full_name: "acme/app" }, ref: "refs/heads/main", after: "c".repeat(40) });
      return await recordModelPass(...args);
    });
    try {
      await f.reconcile();
      expect(record).toHaveBeenCalled();
      expect(f.passes).toHaveLength(1);
      expect(f.events).not.toHaveBeenCalledWith("babysitter.owner.cancelled", expect.anything());
    } finally { record.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("gives back the worker slot before the install when the PR changed while the pass waited for it", async () => {
    let workerOpen = false;
    const sample = vi.fn(() => ({ concurrency: workerOpen ? 1 : 0 }));
    const f = await fixture(false, false, { gitWorkspace: true,
      workerCapacity: { concurrency: 1, queue: { maxPending: 1, timeout: 60_000 }, adaptive: { sample, intervalMs: 100 } } });
    await writeFile(join(f.checkout, "package.json"), "{}");
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue();
    const tracked: Promise<unknown>[] = [];
    try {
      await f.runtime.reconcile("test", { track: (work: Promise<unknown>) => { tracked.push(work); } } as Parameters<typeof f.runtime.reconcile>[1]);
      await vi.waitFor(() => expect(sample).toHaveBeenCalled(), { timeout: 30_000 });
      await f.runtime.inbox.ingest("queued-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 603, body: "One more finding.", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
      workerOpen = true;
      while (tracked.length) await Promise.all(tracked.splice(0));
      expect(install).not.toHaveBeenCalled();
      expect(f.passes).toHaveLength(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.pass.evidence_changed", expect.objectContaining({ head_sha: f.pr().head.sha }));
      expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "ready", lease: null });
    } finally { workerOpen = true; install.mockRestore(); await f.runtime.inbox.close(); }
  }, 60_000);

  it("does not count a push that repairs a failing check against the review push budget", async () => {
    const f = await fixture(false, false, { options: { reviewPushBudget: 1 } });
    f.reportCheckRun({ id: 9, name: "lint", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure", app: { id: 6 } });
    f.choose("pushRepair");
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      expect((await f.runtime.inbox.get("acme/app", 12))?.reviewPushBudget).toEqual({ count: 0, heads: [f.pr().head.sha] });
    } finally { await f.runtime.inbox.close(); }
  });

  it("parks a PR that spent its daily pass budget until the window frees a pass, except for a person", async () => {
    const inboxPath = join(await mkdtemp(join(tmpdir(), "vitehub-babysitter-daily-")), "inbox.sqlite");
    roots.push(dirname(inboxPath));
    const f = await fixture(false, false, { inboxPath, options: { dailyPassBudget: 1, noProgressBudget: false } });
    const botReview = (id: number) => f.runtime.inbox.ingest(`bot-review-${id}`, "pull_request_review", {
      repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
      review: { id, body: `Finding ${id}`, user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
    });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      await botReview(301);
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect(f.events).toHaveBeenCalledWith("babysitter.daily_pass_budget.exempt", expect.objectContaining({ exemption: `assessment:${f.pr().head.sha}` }));
      const [, second] = (await f.runtime.inbox.get("acme/app", 12))!.dailyPassBudget!.passes;
      await botReview(304);
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      const parked = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(parked.wait).toMatchObject({ reason: "daily-pass-budget", retryAt: second! + 24 * 60 * 60_000 });
      expect(parked.lastResult).toMatch(/2 model passes in the last 24 hours.*next pass can start at/);
      expect(f.events).toHaveBeenCalledWith("babysitter.wait.kept", expect.objectContaining({ reason: "daily-pass-budget", avoided_invocation: true }));
      await f.runtime.inbox.ingest("human-comment", "issue_comment", { repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
        comment: { id: 302, body: "Please look again.", user: { login: "developer", type: "User" } } });
      await f.reconcile();
      expect(f.passes).toHaveLength(3);
      const db = new DatabaseSync(inboxPath);
      try {
        const row = db.prepare("SELECT value FROM vitehub_babysitter_pull_requests WHERE number = 12").get() as { value: string };
        const value = JSON.parse(row.value);
        value.dailyPassBudget.passes = value.dailyPassBudget.passes.map((at: number) => at - 24 * 60 * 60_000 - 60_000);
        db.prepare("UPDATE vitehub_babysitter_pull_requests SET value = ? WHERE number = 12").run(JSON.stringify(value));
      } finally { db.close(); }
      await botReview(303);
      await f.reconcile();
      expect(f.passes).toHaveLength(4);
    } finally { await f.runtime.inbox.close(); }
  });

  it("lifts the daily pass budget for a PR with a priority label", async () => {
    const f = await fixture(false, false, { options: { dailyPassBudget: 1, noProgressBudget: false, priorityLabels: ["Urgent"] } });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      const labelled = { ...f.pr(), labels: [{ name: "repair" }, { name: "urgent" }] };
      await f.runtime.inbox.ingest("labelled", "pull_request", { repository: { full_name: "acme/app" }, action: "labeled", pull_request: labelled });
      await f.runtime.inbox.ingest("bot-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: labelled,
        review: { id: 301, body: "Finding", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
      expect(f.events).toHaveBeenCalledWith("babysitter.daily_pass_budget.exempt", expect.objectContaining({ exemption: "priority-label" }));
    } finally { await f.runtime.inbox.close(); }
  });

  it("does not start or charge a pass when its last priority label is removed at dispatch", async () => {
    const f = await fixture(false, false, { options: { dailyPassBudget: 1, noProgressBudget: false, priorityLabels: ["urgent"] } });
    try {
      await f.reconcile();
      await f.runtime.inbox.ingest("assessment-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
        review: { id: 301, body: "Finding", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
      await f.reconcile();
      const before = (await f.runtime.inbox.get("acme/app", f.pr().number))?.dailyPassBudget;
      expect(before?.exemptions).toContain(`assessment:${f.pr().head.sha}`);
      const labelled = { ...f.pr(), labels: [{ name: "repair" }, { name: "urgent" }] };
      await f.runtime.inbox.ingest("priority", "pull_request", { repository: { full_name: "acme/app" }, action: "labeled", pull_request: labelled });
      await f.runtime.inbox.ingest("priority-review", "pull_request_review", {
        repository: { full_name: "acme/app" }, action: "submitted", pull_request: labelled,
        review: { id: 302, body: "Finding", user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
      });
      const recordModelPass = f.runtime.inbox.recordModelPass.bind(f.runtime.inbox);
      const record = vi.spyOn(f.runtime.inbox, "recordModelPass").mockImplementationOnce(async (...args) => {
        await f.runtime.inbox.ingest("no-priority", "pull_request", { repository: { full_name: "acme/app" }, action: "unlabeled", pull_request: f.pr() });
        return await recordModelPass(...args);
      });
      await f.reconcile();
      expect(record).toHaveBeenCalled();
      expect(f.passes).toHaveLength(2);
      const parked = await f.runtime.inbox.get("acme/app", f.pr().number);
      expect(parked?.dailyPassBudget).toEqual(before);
      expect(parked?.wait?.reason).toBe("daily-pass-budget");
    } finally { await f.runtime.inbox.close(); }
  });

  it("records each repair push under the daily push budget and refuses one past it", async () => {
    const recordingPush = (f: Awaited<ReturnType<typeof fixture>>) => {
      const push = f.push.getMockImplementation()!;
      f.push.mockImplementation(async (target, options) => {
        await options?.beforePush?.();
        const head = await push(target, options);
        await options?.afterPush?.(head);
        return head;
      });
    };
    const allowed = await fixture(false, false, { options: { dailyPushBudget: 1 } });
    allowed.choose("pushRepair");
    recordingPush(allowed);
    try {
      await allowed.reconcile();
      expect(allowed.pr().head.sha).toBe("b".repeat(40));
      expect(await allowed.runtime.inbox.meta("repair-pushes:acme/app#12")).toEqual([expect.any(Number)]);
    } finally { await allowed.runtime.inbox.close(); }
    const refused = await fixture(false, false, { options: { dailyPushBudget: 1 }, expectedOperationErrorAt: 0 });
    refused.choose("pushRepair");
    recordingPush(refused);
    const earlier = Date.now() - 60_000;
    await refused.runtime.inbox.setMeta("repair-pushes:acme/app#12", [earlier]);
    try {
      await refused.reconcile();
      expect(JSON.stringify(refused.operationResults[0])).toContain("Daily push budget spent");
      expect(refused.pr().head.sha).toBe("a".repeat(40));
      expect(await refused.runtime.inbox.meta("repair-pushes:acme/app#12")).toEqual([earlier]);
    } finally { await refused.runtime.inbox.close(); }
  });

  it("parks a failing PR without a pass while the daily push budget refuses its repair", async () => {
    const f = await fixture(false, false, { options: { dailyPushBudget: 1, ciRecovery: false } });
    f.reportCheckRun({ id: 9, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure", app: { id: 6 } });
    const lastPush = Date.now() - 60_000;
    await f.runtime.inbox.setMeta("repair-pushes:acme/app#12", [lastPush]);
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(0);
      const parked = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(parked.wait).toMatchObject({ reason: "daily-push-budget", retryAt: lastPush + 2 * 60 * 60_000 + 60_000 });
      expect(parked.lastResult).toMatch(/1 repair pushes in the last 24 hours/);
    } finally { await f.runtime.inbox.close(); }
  });

  it("gives a reviewed head with failing required checks its repair pass while the daily push budget allows a push", async () => {
    const passesAfterRetry = async (options: Record<string, unknown>) => {
      const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "approval pending" }, options: { ciRecovery: false, ...options },
        result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
      f.reportCheckRun({ id: 9, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure", app: { id: 6 } });
      try {
        await f.reconcile();
        const retryAt = (await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt;
        expect(retryAt).toBeTypeOf("number");
        const now = vi.spyOn(Date, "now").mockReturnValue(retryAt! + 1);
        try { await f.reconcile(); } finally { now.mockRestore(); }
        return f.passes.length;
      } finally { await f.runtime.inbox.close(); }
    };
    expect(await passesAfterRetry({})).toBe(1);
    expect(await passesAfterRetry({ dailyPushBudget: 1 })).toBe(2);
  });

  it("retries a pass after a network error instead of failing it", async () => {
    const f = await fixture();
    f.failCheckout(Object.assign(new Error("Request to https://api.github.com/graphql failed: fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }), { name: "ForgeNetworkError" }));
    try {
      await f.reconcile();
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current).toMatchObject({ status: "ready", lastResult: "Network error; retrying the pass." });
      expect(current?.nextAt).toBeGreaterThan(Date.now());
      expect(current?.progressBudget?.count ?? 0).toBe(0);
      expect(f.events.mock.calls.some(([name, properties]) => name === "babysitter.owner.deferred" && properties.reason === "network")).toBe(true);
    } finally { await f.runtime.inbox.close(); }
  });

  it("reads a pull request again after a 502 from GitHub", async () => {
    const f = await fixture();
    const command = f.command.getMockImplementation()!;
    let failures = 1;
    f.command.mockImplementation(async (args, request) => {
      if (failures > 0 && args.length === 2 && args[1] === "repos/acme/app/pulls/12") {
        failures--;
        throw new Error("HTTP 502: Bad Gateway");
      }
      return command(args, request);
    });
    try {
      await f.reconcile();
      expect(failures).toBe(0);
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("applies the no-progress budget to passes on one head", async () => {
    for (const [noProgressBudget, limit] of [[undefined, 3], [2, 2], [false, undefined]] as const) {
      const f = await fixture(false, false, noProgressBudget === undefined ? {} : { options: { noProgressBudget } });
      try {
        await f.reconcile();
        expect(f.passes).toHaveLength(1);
        expect((await f.runtime.inbox.get("acme/app", 12))?.progressBudget?.limit).toBe(limit);
      } finally { await f.runtime.inbox.close(); }
    }
  });

  it.each([
    ["an external blocker", { disposition: "park", text: "Needs a maintainer", wait: { kind: "external", reason: "Needs a maintainer" } }],
    ["a reviewed head", { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) }],
  ])("counts repeated parks on %s against the no-progress budget", async (_name, result) => {
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "approval pending" }, result, options: { noProgressBudget: 2 } });
    try {
      for (let review = 1; review <= 4; review++) {
        await f.reconcile();
        await f.runtime.inbox.ingest(`bot-review-${review}`, "pull_request_review", {
          repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
          review: { id: 100 + review, body: `Finding ${review}`, user: { login: "review-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
        });
      }
      await f.reconcile();
      expect(f.passes).toHaveLength(3);
      expect((await f.runtime.inbox.get("acme/app", 12))?.progressBudget).toMatchObject({ head: f.pr().head.sha, count: 2, exhausted: true, grants: ["bot-feedback"] });
    } finally { await f.runtime.inbox.close(); }
  });

  it("updates a ready branch instead of merging when the base changed its files after its checks ran", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12/files?per_page=100")) return { stdout: JSON.stringify({ filename: "source.ts" }), stderr: "" };
      return await command(args, request);
    });
    try {
      await f.reconcile();
      const update = f.command.mock.calls.find(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"));
      expect(update?.[0]).toEqual(["api", "-X", "PUT", "repos/acme/app/pulls/12/update-branch", `expected_head_sha=${"a".repeat(40)}`]);
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT") && args.join(" ").includes("/merge"))).toBe(false);
      expect(f.passes).toHaveLength(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.branch.updated", expect.objectContaining({ files: ["source.ts"] }));
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["overlap", "behind"])("holds a refresh (%s) while GitHub Actions has a long queue, and refreshes once it is shorter", async (cause) => {
    const f = await fixture(false, false, { merge: "direct", ...cause === "behind" && { mergeableState: "behind" } });
    const command = f.command.getMockImplementation()!;
    let queued = 20;
    f.command.mockImplementation(async (args, request) => {
      if (cause === "overlap" && args.includes("repos/acme/app/pulls/12/files?per_page=100")) return { stdout: JSON.stringify({ filename: "source.ts" }), stderr: "" };
      if (args.some(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"))) return { stdout: JSON.stringify({ total_count: queued, workflow_runs: [] }), stderr: "" };
      return await command(args, request);
    });
    const updates = () => f.command.mock.calls.filter(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"));
    try {
      await f.reconcile();
      expect(updates()).toHaveLength(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.branch.update_deferred", expect.objectContaining({ reason: "ci-queue" }));
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt).toBeGreaterThan(Date.now() + 9 * 60_000);
      queued = 19;
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(updates()).toHaveLength(1);
      expect(f.passes).toHaveLength(0);
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it("counts only queued runs from the last 24 hours, so runs GitHub never started do not close the gate", async () => {
    const f = await fixture(false, false, { merge: "direct", mergeableState: "behind" });
    const command = f.command.getMockImplementation()!;
    const staleRuns = 18;
    const paths: string[] = [];
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"));
      if (!path) return await command(args, request);
      paths.push(path);
      const since = /created=%3E%3D(.+)$/.exec(path)?.[1];
      return { stdout: JSON.stringify({ total_count: 3 + (since ? 0 : staleRuns), workflow_runs: [] }), stderr: "" };
    });
    try {
      await f.reconcile();
      expect(paths).toHaveLength(1);
      expect(decodeURIComponent(paths[0]!.split("created=")[1]!)).toMatch(/^>=\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/);
      expect(f.command.mock.calls.filter(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"))).toHaveLength(1);
      expect(f.events).not.toHaveBeenCalledWith("babysitter.branch.update_deferred", expect.anything());
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it("keeps PRs that wait for a shorter GitHub Actions queue parked, and wakes only the ones that fit", async () => {
    const f = await fixture(false, false, { merge: "direct", mergeableState: "behind", concurrency: 3 });
    const command = f.command.getMockImplementation()!;
    let queued: number | Error = 20;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"))) {
        if (queued instanceof Error) throw queued;
        return { stdout: JSON.stringify({ total_count: queued, workflow_runs: [] }), stderr: "" };
      }
      return await command(args, request);
    });
    const count = (name: string) => f.events.mock.calls.filter(([event]) => event === name).length;
    const updated = () => f.command.mock.calls.flatMap(([args]) => /pulls\/(\d+)\/update-branch/.exec(args.join(" "))?.[1] ?? []);
    let time = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      await f.openPullRequest(13, "behind");
      await f.openPullRequest(14, "behind");
      await f.reconcile();
      expect(count("babysitter.branch.update_deferred")).toBe(3);

      time += 11 * 60_000;
      const requests = f.command.mock.calls.length;
      for (let tick = 0; tick < 3; tick++) await f.reconcile();
      const calls = f.command.mock.calls.slice(requests).filter(([args]) => !args.some(arg => arg.includes("BabysitterOpenPullRequests")));
      expect(calls.map(([args]) => args.at(-1)?.split("&created=")[0])).toEqual(["repos/acme/app/actions/runs?status=queued&per_page=1"]);
      expect(count("babysitter.owner.started")).toBe(3);

      await f.runtime.inbox.ingest("comment-while-full", "issue_comment", {
        repository: { full_name: "acme/app" }, action: "created", issue: { number: 13, pull_request: {} },
        comment: { id: 700, body: "Please also rename the value.", user: { login: "developer" } },
      });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(count("babysitter.owner.started")).toBe(4);

      queued = 19;
      time += 61_000;
      await f.reconcile();
      expect(updated()).toHaveLength(1);
      expect(count("babysitter.owner.started")).toBe(5);

      queued = new Error("HTTP 502: Bad Gateway");
      time += 61_000;
      await f.reconcile("babysitter.ci_queue.read_failed");
      expect(updated()).toContain("14");
    } finally { now.mockRestore(); await f.runtime.inbox.close(); }
  }, 60_000);

  it("keeps a known inherited failure parked during CI recovery while the queue is full", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", bypassInheritedChecks: { "acme/app": ["test"] } }, mergeableState: "behind", options: { ciRecovery: false } });
    inheritFailure(f, failedLog([" FAIL  test/a.test.ts > adds"]));
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"))) return { stdout: JSON.stringify({ total_count: 20 }), stderr: "" };
      return command(args, request);
    });
    let time = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      await f.reconcile();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait).toMatchObject({ reasonCode: "ci-queue", knownFailures: ["1:failure"] });
      time += 11 * 60_000;
      await f.reconcile();
      expect(f.events.mock.calls.filter(([event]) => event === "babysitter.owner.started")).toHaveLength(1);
      await f.runtime.inbox.ingest("new-failure", "check_run", { repository: { full_name: "acme/app" }, action: "completed",
        check_run: { id: 33, name: "lint", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure", app: { id: 15368 }, pull_requests: [{ number: 12 }] } });
      await f.reconcile();
      expect(f.events.mock.calls.filter(([event]) => event === "babysitter.owner.started")).toHaveLength(2);
    } finally { now.mockRestore(); await f.runtime.inbox.close(); }
  }, 30_000);

  it("treats a PR parked without the ci-queue reason code as before", async () => {
    const root = await mkdtemp(join(tmpdir(), "ci-queue-legacy-"));
    roots.push(root);
    const inboxPath = join(root, "inbox.sqlite");
    const f = await fixture(false, false, { merge: "direct", mergeableState: "behind", concurrency: 3, inboxPath });
    const command = f.command.getMockImplementation()!;
    let reads = 0;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"))) { reads++; return { stdout: JSON.stringify({ total_count: 20, workflow_runs: [] }), stderr: "" }; }
      return await command(args, request);
    });
    const started = () => f.events.mock.calls.filter(([event]) => event === "babysitter.owner.started").length;
    let time = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      await f.reconcile();
      expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ wait: { reasonCode: "ci-queue" } });
      const db = new DatabaseSync(inboxPath);
      try {
        const row = db.prepare("SELECT value FROM vitehub_babysitter_pull_requests WHERE number = 12").get() as { value: string };
        const value = JSON.parse(row.value);
        value.wait.reasonCode = "automatic";
        db.prepare("UPDATE vitehub_babysitter_pull_requests SET value = ? WHERE number = 12").run(JSON.stringify(value));
      } finally { db.close(); }
      time += 11 * 60_000;
      const before = started();
      await f.reconcile();
      expect(started()).toBe(before + 1);
      expect(reads).toBeGreaterThan(0);
    } finally { now.mockRestore(); await f.runtime.inbox.close(); }
  }, 30_000);

  it("wakes a PR parked for room once its retry time is 30 minutes old, even while the queue stays full", async () => {
    const f = await fixture(false, false, { merge: "direct", mergeableState: "behind" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"))) return { stdout: JSON.stringify({ total_count: 20, workflow_runs: [] }), stderr: "" };
      return await command(args, request);
    });
    const started = () => f.events.mock.calls.filter(([event]) => event === "babysitter.owner.started").length;
    let time = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      await f.reconcile();
      expect(started()).toBe(1);
      const parked = (await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt ?? 0;
      time = parked + 29 * 60_000;
      await f.reconcile();
      expect(started()).toBe(1);
      time = parked + 31 * 60_000;
      await f.reconcile();
      expect(started()).toBe(2);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait).toMatchObject({ reasonCode: "ci-queue", retryAt: expect.any(Number) });
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.retryAt).toBeGreaterThan(time);
      await f.reconcile();
      expect(started()).toBe(2);
    } finally { now.mockRestore(); await f.runtime.inbox.close(); }
  }, 30_000);

  it.each(["new head", "label", "successful check", "parent merged"] as const)("handles %s of a PR parked for room while the queue is full", async (cause) => {
    const parents: unknown[] = [];
    const f = await fixture(false, false, { merge: "direct", mergeableState: "behind", parents });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"))) return { stdout: JSON.stringify({ total_count: 20, workflow_runs: [] }), stderr: "" };
      if (args.includes("repos/acme/app/pulls/7")) return { stdout: JSON.stringify({ number: 7, state: "closed", merged_at: "2026-11-13T00:00:00Z" }), stderr: "" };
      return await command(args, request);
    });
    const started = () => f.events.mock.calls.filter(([event]) => event === "babysitter.owner.started").length;
    const woken = () => f.events.mock.calls.filter(([event]) => event === "babysitter.wait.woken").length;
    try {
      await f.reconcile();
      expect(started()).toBe(1);
      await f.reconcile();
      expect(started()).toBe(1);
      const repository = { full_name: "acme/app" };
      if (cause === "new head") await f.runtime.inbox.ingest("head", "pull_request", { repository, action: "synchronize", pull_request: { ...f.pr(), head: { ...f.pr().head, sha: "b".repeat(40) } } });
      if (cause === "label") await f.runtime.inbox.ingest("label", "pull_request", { repository, action: "labeled", pull_request: { ...f.pr(), labels: [{ name: "urgent" }] } });
      if (cause === "successful check") await f.runtime.inbox.ingest("check", "check_run", { repository, action: "completed",
        check_run: { id: 44, name: "lint", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", app: { id: 15368 }, pull_requests: [{ number: 12 }],
          html_url: "https://github.com/acme/app/actions/runs/9/job/44" } });
      if (cause === "parent merged") {
        parents.push({ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } });
        await f.runtime.inbox.ingest("retarget", "pull_request", { repository, action: "edited", pull_request: { ...f.pr(), base: { ...f.pr().base, ref: "feat/parent" } } });
      }
      await f.reconcile();
      expect(started() + woken() > 1).toBe(cause !== "label");
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it("wakes parked PRs after at most five seconds when the queue read hangs", async () => {
    const f = await fixture(false, false, { merge: "direct", mergeableState: "behind", concurrency: 3 });
    const command = f.command.getMockImplementation()!;
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const timer = vi.spyOn(AbortSignal, "timeout");
    let hang = false;
    let hangingReads = 0;
    f.command.mockImplementation(async (args, request) => {
      if (args.some(arg => arg.startsWith("repos/acme/app/actions/runs?status=queued&per_page=1"))) {
        if (hang) {
          hangingReads++;
          deadline.abort(new DOMException("Queue read timed out", "TimeoutError"));
          request?.signal?.throwIfAborted();
        }
        return { stdout: JSON.stringify({ total_count: 20, workflow_runs: [] }), stderr: "" };
      }
      return await command(args, request);
    });
    const started = () => f.events.mock.calls.filter(([event]) => event === "babysitter.owner.started").length;
    let time = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => time);
    try {
      await f.openPullRequest(13, "behind");
      await f.reconcile();
      time += 11 * 60_000;
      const before = started();
      hang = true;
      timer.mockImplementation(ms => ms === 5_000 ? deadline.signal : timeout(ms));
      await f.reconcile("babysitter.ci_queue.read_failed");
      expect(timer).toHaveBeenCalledWith(5_000);
      expect(hangingReads).toBe(1);
      expect(started()).toBe(before + 2);
    } finally { timer.mockRestore(); now.mockRestore(); await f.runtime.inbox.close(); }
  }, 30_000);

  it("reopens a fork PR instead of updating it when the base changed its files after its checks ran", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path === "repos/acme/app/pulls/12/files?per_page=100") return { stdout: JSON.stringify({ filename: "source.ts" }), stderr: "" };
      const result = await command(args, request);
      if (path !== "repos/acme/app/pulls/12" && !path.includes("pulls?state")) return result;
      return { stdout: result.stdout.split("\n").filter(Boolean).map((line) => {
        const value = JSON.parse(line);
        return JSON.stringify(value.number === 12 ? { ...value, head: { ...value.head, repo: { full_name: "contributor/app" } } } : value);
      }).join("\n"), stderr: "" };
    });
    try {
      await f.reconcile();
      const writes = f.command.mock.calls.map(([args]) => args).filter(args => args.includes("PATCH") && args.includes("repos/acme/app/pulls/12"));
      expect(writes).toEqual([["api", "-X", "PATCH", "repos/acme/app/pulls/12", "state=closed"], ["api", "-X", "PATCH", "repos/acme/app/pulls/12", "state=open"]]);
      expect(f.command.mock.calls.some(([args]) => args.some(arg => arg.includes("update-branch")))).toBe(false);
      expect(f.events).toHaveBeenCalledWith("babysitter.fork_checks.reopened", expect.objectContaining({ head_sha: "a".repeat(40) }));
      expect(f.passes).toHaveLength(0);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([["repair-bot", 0, true], ["repair-bot", 30_000, true], ["other[bot]", 0, false]] as const)("recovers an interrupted reopen only if the closer %s is the host (GitHub clock %i ms behind)", async (login, behind, recovered) => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    let reopenFails = true;
    let closedAt = 0;
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      if (path === "repos/acme/app/pulls/12/files?per_page=100") return { stdout: JSON.stringify({ filename: "source.ts" }), stderr: "" };
      if (args.includes("state=closed")) closedAt = Date.now() - behind;
      if (args.includes("state=open") && reopenFails) throw new Error("HTTP 502: Bad Gateway");
      if (path === "repos/acme/app/issues/12") return { stdout: JSON.stringify({ number: 12, state: "closed", closed_at: new Date(closedAt).toISOString(), closed_by: { login, type: "Bot" }, pull_request: { merged_at: null } }), stderr: "" };
      const result = await command(args, request);
      if (path !== "repos/acme/app/pulls/12" && !path.includes("pulls?state")) return result;
      return { stdout: result.stdout.split("\n").filter(Boolean).map((line) => {
        const value = JSON.parse(line);
        return JSON.stringify(value.number === 12 ? { ...value, head: { ...value.head, repo: { full_name: "contributor/app" } } } : value);
      }).join("\n"), stderr: "" };
    });
    try {
      await f.reconcile();
      expect(f.events).toHaveBeenCalledWith("babysitter.fork_checks.reopen_failed", expect.objectContaining({ reason: expect.stringContaining("502") }));
      reopenFails = false;
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3 * 60_000);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.events).toHaveBeenCalledWith(recovered ? "babysitter.fork_checks.reopen_recovered" : "babysitter.fork_checks.reopen_abandoned", expect.objectContaining({ pullRequest: 12 }));
      expect(f.command.mock.calls.filter(([args]) => args.includes("PATCH") && args.includes("state=open"))).toHaveLength(recovered ? 2 : 1);
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it("merges the base into a stacked head through the merges API when GitHub refuses update-branch", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12/files?per_page=100")) return { stdout: JSON.stringify({ filename: "source.ts" }), stderr: "" };
      if (args.includes("repos/acme/app/pulls/12/update-branch")) throw new Error("HTTP 403: Cannot update a stacked PR branch");
      if (args.includes("repos/acme/app/git/ref/heads/fix")) return { stdout: JSON.stringify({ ref: "refs/heads/fix", object: { type: "commit", sha: f.pr().head.sha } }), stderr: "" };
      return await command(args, request);
    });
    try {
      await f.reconcile();
      const merge = f.command.mock.calls.find(([args]) => args.includes("repos/acme/app/merges"));
      expect(merge?.[0]).toEqual(["api", "-X", "POST", "repos/acme/app/merges", "base=fix", "head=main", "commit_message=Merge main into fix"]);
      expect(f.passes).toHaveLength(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.branch.updated", expect.objectContaining({ files: ["source.ts"] }));
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
    } finally { await f.runtime.inbox.close(); }
  });

  it("does not merge the base into a head that moved after GitHub refused update-branch", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      if (args.includes("repos/acme/app/pulls/12/files?per_page=100")) return { stdout: JSON.stringify({ filename: "source.ts" }), stderr: "" };
      if (args.includes("repos/acme/app/pulls/12/update-branch")) throw new Error("HTTP 403: Cannot update a stacked PR branch");
      if (args.includes("repos/acme/app/git/ref/heads/fix")) return { stdout: JSON.stringify({ ref: "refs/heads/fix", object: { type: "commit", sha: "e".repeat(40) } }), stderr: "" };
      return await command(args, request);
    });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/merges"))).toBe(false);
      expect(f.events).toHaveBeenCalledWith("babysitter.branch.update_failed", expect.objectContaining({ reason: "merges API fallback: head changed" }));
    } finally { await f.runtime.inbox.close(); }
  });

  describe("merge.forkHeadBranches", () => {
    const gitTrees = (github: string): Record<string, Record<string, ["tree" | "blob", string]>> => {
      const headGithub = { same: "g-base", changed: "g-changed", "base-moved": "g-old", retired: "g-retired" }[github] ?? "g-base";
      return {
        ["a".repeat(40)]: { ".github": ["tree", headGithub], src: ["tree", "src"] },
        main: { ".github": ["tree", github === "base-moved" ? "g-moved" : "g-base"], src: ["tree", "src"] },
        "g-base": { workflows: ["tree", "w-base"] },
        "g-changed": { workflows: ["tree", "w-changed"] },
        "g-old": { workflows: ["tree", "w-old"] },
        "g-moved": { workflows: ["tree", "w-moved"] },
        "g-retired": { workflows: ["tree", "w-retired"] },
        "w-base": { "preview.yml": ["blob", "preview"] },
        "w-changed": { "preview.yml": ["blob", "preview-edited"] },
        "w-old": { "preview.yml": ["blob", "preview"], "ci.yml": ["blob", "main-only"] },
        "w-moved": { "preview.yml": ["blob", "preview"], "ci.yml": ["blob", "ci-new"] },
        "w-retired": { "preview.yml": ["blob", "preview"], "deploy.yml": ["blob", "deploy"] },
      };
    };
    type ForkOptions = { review?: "approved" | "stale" | "changes" | "reader"; github?: "same" | "changed" | "base-moved" | "retired"; ref?: "missing" | "foreign" | "head" };
    const forkFixture = async (options: ForkOptions = {}) => {
      const f = await fixture(false, false, {
        merge: { strategy: "direct", forkHeadBranches: { "acme/app": "preview/pr-{number}" } },
        result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) },
      });
      const command = f.command.getMockImplementation()!;
      const finished = new Date(Date.now() - 60 * 60_000).toISOString();
      const review = options.review ?? "approved";
      let ref: string | undefined = options.ref === "foreign" ? "e".repeat(40) : options.ref === "head" ? "a".repeat(40) : undefined;
      const fork = (value: Record<string, unknown> & { number?: number; head?: Record<string, unknown> }) =>
        value.number === 12 ? { ...value, head: { ...value.head, repo: { full_name: "contributor/app" } } } : value;
      f.command.mockImplementation(async (args, request) => {
        const text = args.join(" ");
        const path = args.find(arg => arg.startsWith("repos/")) ?? "";
        if (text.includes("/rules/branches/")) return { stdout: JSON.stringify({ type: "required_status_checks", parameters: { required_status_checks: [{ context: "test" }, { context: "preview" }] } }), stderr: "" };
        if (text.includes("check-runs")) return { stdout: JSON.stringify({ id: 1, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", started_at: finished, completed_at: finished }), stderr: "" };
        if (path.startsWith("repos/acme/app/pulls/12/reviews")) {
          const reviews = [{ id: 7, user: { login: review === "reader" ? "reader" : "maintainer" }, author_association: "MEMBER", state: review === "changes" ? "CHANGES_REQUESTED" : "APPROVED", commit_id: review === "stale" ? "d".repeat(40) : f.pr().head.sha, submitted_at: "2026-11-19T00:00:00Z", body: "" }];
          return { stdout: reviews.map(value => JSON.stringify(value)).join("\n"), stderr: "" };
        }
        if (path.startsWith("repos/acme/app/collaborators/")) return { stdout: JSON.stringify({ permission: path.includes("/maintainer/") ? "write" : "read" }), stderr: "" };
        if (path.startsWith("repos/acme/app/git/trees/")) {
          const tree = gitTrees(options.github ?? "same")[path.slice("repos/acme/app/git/trees/".length)] ?? {};
          return { stdout: JSON.stringify({ tree: Object.entries(tree).map(([name, [type, sha]]) => ({ path: name, type, sha })) }), stderr: "" };
        }
        if (path.startsWith("repos/acme/app/git/blobs/")) {
          const workflow = path.endsWith("/main-only") ? "on:\n  push:\n    branches: [main]\n  pull_request:\n" : path.endsWith("/deploy") ? "on: workflow_call\n" : "on:\n  push:\n    branches: ['**']\n";
          return { stdout: JSON.stringify({ content: Buffer.from(workflow).toString("base64"), encoding: "base64" }), stderr: "" };
        }
        if (path === "repos/acme/app/git/ref/heads/preview/pr-12") {
          if (ref) return { stdout: JSON.stringify({ ref: "refs/heads/preview/pr-12", object: { type: "commit", sha: ref } }), stderr: "" };
          throw new Error("HTTP 404: Not Found");
        }
        if (path === "repos/acme/app/git/refs") {
          ref = f.pr().head.sha;
          return { stdout: JSON.stringify({ ref: "refs/heads/preview/pr-12", object: { sha: ref } }), stderr: "" };
        }
        if (path === "repos/acme/app/git/refs/heads/preview/pr-12") {
          if (text.includes("DELETE")) ref = undefined;
          return { stdout: "", stderr: "" };
        }
        const result = await command(args, request);
        if (path === "repos/acme/app/pulls/12" || path.includes("pulls?state")) {
          return { stdout: result.stdout.split("\n").filter(Boolean).map(line => JSON.stringify(fork(JSON.parse(line)))).join("\n"), stderr: "" };
        }
        return result;
      });
      return f;
    };
    const reviewAndRetry = async (f: Awaited<ReturnType<typeof fixture>>) => {
      await f.reconcile();
      const finished = new Date(Date.now() - 60 * 60_000).toISOString();
      await f.runtime.inbox.ingest("test-finished", "check_run", { repository: { full_name: "acme/app" }, action: "completed",
        check_run: { id: 1, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", started_at: finished, completed_at: finished, app: { id: 1 }, pull_requests: [{ number: 12 }] } });
      const reviewed = await f.runtime.inbox.get("acme/app", 12);
      expect(reviewed?.wait?.retryAt).toBeTypeOf("number");
      const now = vi.spyOn(Date, "now").mockReturnValue(reviewed!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
    };
    const refWrites = (f: Awaited<ReturnType<typeof fixture>>) => f.command.mock.calls.map(([args]) => args)
      .filter(args => args.includes("-X") && args.some(arg => arg.startsWith("repos/acme/app/git/refs")));
    const skipped = (f: Awaited<ReturnType<typeof fixture>>) => f.events.mock.calls.filter(([name]) => name === "babysitter.fork_head.skipped").map(([, properties]) => properties.reason);

    it("pushes a fork head that a writer approved when a required check never reported", async () => {
      const f = await forkFixture();
      try {
        await reviewAndRetry(f);
        expect(refWrites(f)).toEqual([["api", "-X", "POST", "repos/acme/app/git/refs", "ref=refs/heads/preview/pr-12", `sha=${"a".repeat(40)}`]]);
        expect(f.events).toHaveBeenCalledWith("babysitter.fork_head.pushed", expect.objectContaining({ branch: "preview/pr-12", missing: ["preview"] }));
        expect(f.command.mock.calls.some(([args]) => args.some(arg => arg.includes("update-branch")))).toBe(false);
      } finally { await f.runtime.inbox.close(); }
    });

    it("pushes a fork head whose push workflows match the base after the base changed another workflow", async () => {
      const f = await forkFixture({ github: "base-moved" });
      try {
        await reviewAndRetry(f);
        expect(refWrites(f)).toEqual([["api", "-X", "POST", "repos/acme/app/git/refs", "ref=refs/heads/preview/pr-12", `sha=${"a".repeat(40)}`]]);
        expect(skipped(f)).toEqual([]);
      } finally { await f.runtime.inbox.close(); }
    });

    it.each([
      ["an approval of an older head", { review: "stale" }, "no approval of aaaaaaa by a reviewer with write access"],
      ["an approval by a reader", { review: "reader" }, "no approval of aaaaaaa by a reviewer with write access"],
      ["a change request", { review: "changes" }, "changes requested"],
      ["an edited push workflow", { github: "changed" }, ".github/workflows/preview.yml can run on push and differs from main"],
      ["a reusable workflow the base deleted", { github: "retired" }, ".github/workflows/deploy.yml can run on push and differs from main"],
      ["a branch the host did not create", { ref: "foreign" }, "branch exists and the host did not create it"],
    ] as const)("does not push a fork head with %s", async (_name, options, reason) => {
      const f = await forkFixture(options);
      try {
        await reviewAndRetry(f);
        expect(refWrites(f)).toEqual([]);
        expect(skipped(f)).toEqual([reason]);
      } finally { await f.runtime.inbox.close(); }
    });

    it("deletes the pushed branch once the PR closes, and only while it holds the pushed head", async () => {
      const f = await forkFixture();
      try {
        await reviewAndRetry(f);
        await f.runtime.inbox.ingest("closed", "pull_request", { repository: { full_name: "acme/app" }, action: "closed", pull_request: { ...f.pr(), state: "closed", merged_at: "2026-11-19T12:00:00Z", head: { ...f.pr().head, repo: { full_name: "contributor/app" } } } });
        const snapshots = vi.spyOn(f.runtime.inbox, "get");
        const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000);
        try { await f.reconcile(); } finally { now.mockRestore(); }
        expect(snapshots).not.toHaveBeenCalled();
        expect(refWrites(f).at(-1)).toEqual(["api", "-X", "DELETE", "repos/acme/app/git/refs/heads/preview/pr-12"]);
        expect(f.events).toHaveBeenCalledWith("babysitter.fork_head.deleted", expect.objectContaining({ branch: "preview/pr-12" }));
      } finally { await f.runtime.inbox.close(); }
    });
  });

  it("updates a green branch that is only behind a base requiring up-to-date branches", async () => {
    const f = await fixture(false, false, { merge: "direct", mergeableState: "behind" });
    try {
      await f.reconcile();
      const update = f.command.mock.calls.find(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"));
      expect(update?.[0]).toEqual(["api", "-X", "PUT", "repos/acme/app/pulls/12/update-branch", `expected_head_sha=${"a".repeat(40)}`]);
      expect(f.passes).toHaveLength(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.branch.updated", expect.objectContaining({ reason: "behind" }));
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
    } finally { await f.runtime.inbox.close(); }
  });

  function recoveredBase(f: Awaited<ReturnType<typeof fixture>>, name: string) {
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => args.some(arg => arg.includes("BabysitterBaseChecks"))
      ? { stdout: JSON.stringify({ data: { repository: { object: { history: { nodes: ["SUCCESS", "FAILURE"].map(conclusion => ({ statusCheckRollup: { contexts: { nodes: [{ name, conclusion }] } } })) } } } } }), stderr: "" }
      : await command(args, request));
  }

  function headCheckRuns(f: Awaited<ReturnType<typeof fixture>>, runs: { id: number; name: string; status: string; conclusion?: string; app?: { id: number; slug: string } }[], routes: Record<string, unknown> = {}) {
    const command = f.command.getMockImplementation()!;
    const startedAt = new Date().toISOString();
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/")) ?? "";
      const route = Object.entries(routes).find(([prefix]) => path.startsWith(prefix));
      if (route) return { stdout: JSON.stringify(route[1]), stderr: "" };
      if (path.includes(`/commits/${f.pr().head.sha}/check-runs`)) {
        return { stdout: runs.map(run => JSON.stringify({ head_sha: f.pr().head.sha, conclusion: null, started_at: startedAt,
          ...run.status === "completed" && { completed_at: startedAt }, app: { slug: "github-actions", id: 15368 }, ...run,
          html_url: `https://github.com/acme/app/actions/runs/7/job/${run.id}` })).join("\n"), stderr: "" };
      }
      return await command(args, request);
    });
  }

  it("updates a branch whose only required check was cancelled, once per head, instead of a pass", async () => {
    let accepting = true;
    const f = await fixture(false, false, { merge: "direct", options: { ciRecovery: false },
      admission: async () => ({ accepting, hostOnly: true, reason: "token-budget-hourly" }) });
    headCheckRuns(f, [{ id: 1, name: "test", status: "completed", conclusion: "cancelled" }]);
    const updates = () => f.command.mock.calls.filter(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"));
    try {
      await f.reconcile();
      expect(updates()).toHaveLength(1);
      expect(openSession).not.toHaveBeenCalled();
      expect(f.events).toHaveBeenCalledWith("babysitter.wait.kept", expect.objectContaining({ reason: "cancelled-check-retest" }));
      accepting = false;
      await f.runtime.inbox.ingest("same-head-feedback", "issue_comment", {
        repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
        comment: { id: 701, body: "Any news?", user: { login: "developer" } },
      });
      await f.reconcile();
      expect(updates()).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it("does not retest a cancelled check from an App that branch protection does not require", async () => {
    const f = await fixture(false, false, { merge: "direct", options: { ciRecovery: false },
      admission: async () => ({ accepting: false, hostOnly: true, reason: "token-budget-hourly" }) });
    headCheckRuns(f, [
      { id: 1, name: "test", status: "completed", conclusion: "failure" },
      { id: 2, name: "test", status: "completed", conclusion: "cancelled", app: { slug: "other-app", id: 42 } },
    ], {
      "repos/acme/app/rules/branches/main": { type: "required_status_checks", parameters: { required_status_checks: [{ context: "test", integration_id: 15368 }] } },
    });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("retests a failure on an old base alongside queued checks (already deferred: %s)", async alreadyDeferred => {
    const f = await fixture(false, false, { merge: "direct", options: { ciRecovery: false } });
    const testedBase = "d".repeat(40);
    const comparison = { ahead_by: alreadyDeferred ? 0 : 1, behind_by: 0 };
    headCheckRuns(f, [
      { id: 1, name: "test", status: "queued" },
      { id: 2, name: "fast checks", status: "completed", conclusion: "failure" },
      { id: 3, name: "package tests", status: "queued" },
    ], {
      "repos/acme/app/actions/runs/7": { id: 7, event: "pull_request", head_sha: "a".repeat(40), created_at: new Date().toISOString(), pull_requests: [{ number: 12, base: { ref: "main", sha: testedBase } }] },
      [`repos/acme/app/compare/${testedBase}...main`]: comparison,
    });
    recoveredBase(f, "fast checks");
    const updates = () => f.command.mock.calls.filter(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"));
    try {
      if (alreadyDeferred) {
        await f.reconcile();
        expect(updates()).toHaveLength(0);
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.defer).toBe("checks");
        await f.runtime.inbox.setMeta("idle-wait-sweep-next", Date.now() + 10 * 60_000);
        comparison.ahead_by = 1;
        await f.runtime.inbox.ingest("base-fixed", "push", {
          repository: { full_name: "acme/app" }, ref: "refs/heads/main", after: "c".repeat(40),
        });
        f.events.mockClear();
      }
      await f.reconcile();
      expect(updates()).toHaveLength(1);
      expect(openSession).not.toHaveBeenCalled();
      expect(f.events).toHaveBeenCalledWith("babysitter.wait.kept", expect.objectContaining({ reason: "retest-on-current-base" }));
      expect(f.events).not.toHaveBeenCalledWith("babysitter.wait.kept", expect.objectContaining({ reason: "deferred:running checks" }));
    } finally { await f.runtime.inbox.close(); }
  });

  describe("a failure on the Babysitter's own repair push", () => {
    const testedBase = "d".repeat(40);
    const registerRepair = async (f: Awaited<ReturnType<typeof fixture>>) => {
      await f.runtime.inbox.seed("acme/app", f.pr());
      const [claim] = await f.runtime.inbox.claim(1);
      await f.runtime.inbox.registerProspectivePush(claim!, f.pr().head.sha, { parent: "e".repeat(40), hostOnly: true });
      await f.runtime.inbox.release(claim!);
    };
    const ownRepairFixture = async (runs: Parameters<typeof headCheckRuns>[1], baseAhead = 1, ciRecovery = false) => {
      const f = await fixture(false, false, { merge: "direct", options: { ciRecovery } });
      headCheckRuns(f, runs, {
        "repos/acme/app/actions/runs/7": { id: 7, event: "pull_request", head_sha: "a".repeat(40), status: "in_progress", run_attempt: 1, run_started_at: new Date().toISOString(), created_at: new Date().toISOString(), pull_requests: [{ number: 12, base: { ref: "main", sha: testedBase } }] },
        [`repos/acme/app/compare/${testedBase}...main`]: { ahead_by: baseAhead, behind_by: 0 },
      });
      await registerRepair(f);
      const startCheckout = vi.fn(() => { throw new DOMException("Stop before starting the worker", "AbortError"); });
      f.onCheckout(startCheckout);
      return { ...f, startCheckout };
    };
    const updates = (f: Awaited<ReturnType<typeof fixture>>) => f.command.mock.calls.filter(([args]) => args.includes("repos/acme/app/pulls/12/update-branch"));

    it("uses failedRepairModel only for a failing repair pushed by this host", async () => {
      for (const ownPush of [true, false]) {
        const f = await fixture(false, false, { options: { ciRecovery: false, failedRepairModel: "retry-model" } });
        headCheckRuns(f, [{ id: 1, name: "test", status: "completed", conclusion: "failure" }]);
        try {
          if (ownPush) await registerRepair(f);
          await f.reconcile();
          const model = ownPush ? "retry-model" : "regular-model";
          expect(f.models).toEqual([model]);
          expect(f.events).toHaveBeenCalledWith("babysitter.owner.finished", expect.objectContaining({ model }));
        } finally { await f.runtime.inbox.close(); }
      }
    });

    it("defers an incompatible repair model even when the regular model is supported", async () => {
      const f = await fixture(false, false, { options: { ciRecovery: false, failedRepairModel: "retry-model" } });
      inspectProvider.mockResolvedValue({
        checkedAt: new Date().toISOString(), status: "ready", enabled: true, installed: true,
        auth: { status: "authenticated" }, models: [{ slug: "regular-model" }],
      });
      headCheckRuns(f, [{ id: 1, name: "test", status: "completed", conclusion: "failure" }]);
      try {
        await registerRepair(f);
        await f.reconcile();
        expect(openSession).not.toHaveBeenCalled();
        expect((await f.runtime.inbox.get("acme/app", 12))?.dailyPassBudget?.passes ?? []).toEqual([]);
        expect(f.events).toHaveBeenCalledWith("babysitter.provider.model_unavailable", expect.objectContaining({ model: "retry-model" }));
      } finally { await f.runtime.inbox.close(); }
    });

    it("rejects a blank failedRepairModel", () => {
      expect(() => defineAgent({ extends: babysitter, options: { failedRepairModel: " " } })).toThrow(/failedRepairModel must be/);
    });

    it("repairs it at once instead of a retest on the newer base", async () => {
      const f = await ownRepairFixture([{ id: 1, name: "test", status: "completed", conclusion: "failure" }]);
      try {
        await f.reconcile();
        expect(updates(f)).toHaveLength(0);
        expect(f.events).not.toHaveBeenCalledWith("babysitter.branch.retest", expect.anything());
        expect(f.startCheckout).toHaveBeenCalledOnce();
      } finally { await f.runtime.inbox.close(); }
    });

    it("repairs it without waiting for the head's queued checks", async () => {
      const f = await ownRepairFixture([
        { id: 1, name: "test", status: "completed", conclusion: "failure" },
        { id: 2, name: "package tests", status: "queued" },
      ], 0);
      try {
        await f.reconcile();
        expect(f.events).not.toHaveBeenCalledWith("babysitter.wait.kept", expect.objectContaining({ reason: "deferred:running checks" }));
        expect(f.startCheckout).toHaveBeenCalledOnce();
      } finally { await f.runtime.inbox.close(); }
    });

    it("repairs a failed Actions job before its required aggregate finishes, without a base retest", async () => {
      const f = await ownRepairFixture([
        { id: 1, name: "test", status: "queued" },
        { id: 2, name: "fast checks", status: "completed", conclusion: "failure" },
        { id: 3, name: "package tests", status: "queued" },
      ]);
      try {
        await f.reconcile();
        expect(updates(f)).toHaveLength(0);
        expect(f.startCheckout).toHaveBeenCalledOnce();
      } finally { await f.runtime.inbox.close(); }
    });

    it("wakes a deferred pass for a failed job while the aggregate and sibling are queued", async () => {
      const job = { id: 2, name: "fast checks", status: "queued", conclusion: "" };
      const f = await ownRepairFixture([
        { id: 1, name: "test", status: "queued" }, job, { id: 3, name: "package tests", status: "queued" },
      ]);
      try {
        await f.reconcile();
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.defer).toBe("checks");
        Object.assign(job, { status: "completed", conclusion: "failure" });
        await f.runtime.inbox.ingest("fast-checks-failed", "check_run", {
          repository: { full_name: "acme/app" }, action: "completed",
          check_run: { ...job, completed_at: new Date().toISOString(), head_sha: f.pr().head.sha, pull_requests: [{ number: 12 }], app: { slug: "github-actions", id: 15368 }, html_url: "https://github.com/acme/app/actions/runs/7/job/2" },
        });
        await f.reconcile();
        expect(updates(f)).toHaveLength(0);
        expect(f.startCheckout).toHaveBeenCalledOnce();
      } finally { await f.runtime.inbox.close(); }
    });

    it("repairs a required failure even with automatic CI recovery enabled", async () => {
      const f = await ownRepairFixture([
        { id: 1, name: "test", status: "completed", conclusion: "failure" },
        { id: 2, name: "package tests", status: "queued" },
      ], 0, true);
      try {
        await f.reconcile();
        expect(f.events).not.toHaveBeenCalledWith("babysitter.ci.rerun.waiting", expect.anything());
        expect(f.startCheckout).toHaveBeenCalledOnce();
      } finally { await f.runtime.inbox.close(); }
    });

    it("keeps waiting when the required check is cancelled and a sibling is queued", async () => {
      const sibling = { id: 2, name: "package tests", status: "queued", conclusion: "" };
      const f = await ownRepairFixture([
        { id: 1, name: "test", status: "completed", conclusion: "cancelled" }, sibling,
      ], 0);
      try {
        await f.reconcile();
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.defer).toBe("checks");
        expect(updates(f)).toHaveLength(0);
        expect(f.startCheckout).not.toHaveBeenCalled();
        Object.assign(sibling, { status: "completed", conclusion: "success" });
        await f.runtime.inbox.ingest("package-tests-finished", "check_run", {
          repository: { full_name: "acme/app" }, action: "completed",
          check_run: { ...sibling, completed_at: new Date().toISOString(), head_sha: f.pr().head.sha, pull_requests: [{ number: 12 }], app: { slug: "github-actions", id: 15368 } },
        });
        await f.reconcile();
        expect(updates(f)).toHaveLength(1);
        expect(f.startCheckout).not.toHaveBeenCalled();
      } finally { await f.runtime.inbox.close(); }
    });

    it("does not start early when the failed job also fails on the live base", async () => {
      const f = await ownRepairFixture([
        { id: 1, name: "test", status: "queued" },
        { id: 2, name: "fast checks", status: "completed", conclusion: "failure" },
      ], 0);
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation(async (args, request) => {
        const path = args.find(arg => arg.startsWith("repos/")) ?? "";
        if (path.includes(`/commits/${f.pr().base.sha}/check-runs`)) return { stdout: JSON.stringify({
          id: 4, name: "fast checks", status: "completed", conclusion: "failure",
          app: { slug: "github-actions", id: 15368 }, html_url: "https://github.com/acme/app/actions/runs/8/job/4",
        }), stderr: "" };
        if (/\/actions\/jobs\/[24]\/logs$/.test(path)) return { stdout: failedLog([" FAIL  test/a.test.ts > adds"]), stderr: "" };
        return command(args, request);
      });
      try {
        await f.reconcile();
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.defer).toBe("checks");
        expect(updates(f)).toHaveLength(0);
        expect(f.startCheckout).not.toHaveBeenCalled();
      } finally { await f.runtime.inbox.close(); }
    });
  });

  describe("merge.foldStacks", () => {
    const parent = { number: 7, state: "open", head: { ref: "feat/parent", sha: "d".repeat(40), repo: { full_name: "acme/app", owner: { login: "acme" } } }, base: { ref: "main" } };
    const stackChild = async (options: { merge?: unknown; deleteBranchOnMerge?: boolean; parents?: unknown[]; stack?: unknown } = {}) => {
      const parents = options.parents ?? [parent];
      const f = await fixture(false, false, { merge: options.merge ?? "direct", base: "feat/parent", parents, stack: options.stack });
      const command = f.command.getMockImplementation()!;
      let grandchildBase = "fix";
      f.command.mockImplementation(async (args, request) => {
        const text = args.join(" ");
        const path = args.find(arg => arg.startsWith("repos/")) ?? "";
        if (path.includes("state=open") && path.includes("head=acme%3Afeat%2Fparent")) return { stdout: parents.map(value => JSON.stringify(value)).join("\n"), stderr: "" };
        if (options.deleteBranchOnMerge) {
          if (path === "repos/acme/app") return { stdout: JSON.stringify({ ...JSON.parse((await command(args, request)).stdout), delete_branch_on_merge: true }), stderr: "" };
          if (text.includes("-X PATCH") && path === "repos/acme/app/pulls/13") {
            grandchildBase = args.find(arg => arg.startsWith("base="))!.slice(5);
            return { stdout: JSON.stringify({ number: 13, state: "open", base: { ref: grandchildBase } }), stderr: "" };
          }
          if (path.includes("pulls?") && path.includes("state=open") && path.includes("base=fix")) {
            return { stdout: grandchildBase === "fix" ? JSON.stringify({ number: 13, state: "open", base: { ref: "fix" }, head: { ref: "grandchild", repo: { full_name: "acme/app" } } }) : "", stderr: "" };
          }
        }
        return command(args, request);
      });
      return { ...f, grandchildBase: () => grandchildBase };
    };
    const mergeRequest = (f: Awaited<ReturnType<typeof fixture>>) => f.command.mock.calls.find(([args]) => args.join(" ").includes("-X PUT") && args.join(" ").includes("/merge"))?.[0];

    it("merges a ready stack child into its open parent's branch with a merge commit", async () => {
      const f = await stackChild();
      try {
        await f.reconcile();
        expect(mergeRequest(f)).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12/merge-async", "merge_method=merge", `sha=${"a".repeat(40)}`]));
        expect(f.passes).toHaveLength(0);
        expect(f.events).toHaveBeenCalledWith("babysitter.stack.folded", expect.objectContaining({ child: 12, parent: 7, branch: "feat/parent", head_sha: "a".repeat(40) }));
        expect(f.events).not.toHaveBeenCalledWith("babysitter.owner.merged", expect.anything());
        expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "terminal", mergedHead: "a".repeat(40) });
        expect(await f.runtime.inbox.meta("stack-fold:acme/app:7")).toBeUndefined();
      } finally { await f.runtime.inbox.close(); }
    });

    const stackedChecksOnly = (f: Awaited<ReturnType<typeof stackChild>>) => {
      const command = f.command.getMockImplementation()!;
      f.command.mockImplementation(async (args, request) => (args.find(arg => arg.startsWith("repos/")) ?? "").includes(`/commits/${f.pr().head.sha}/check-runs`)
        ? { stdout: JSON.stringify({ id: 1, name: "stacked / test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", app: { slug: "github-actions", id: 15368 } }), stderr: "" }
        : command(args, request));
    };

    it("folds a child that passed only the checks merge.foldChecks names", async () => {
      const f = await stackChild({ merge: { strategy: "direct", foldChecks: { "Acme/App": ["stacked / test"] } } });
      stackedChecksOnly(f);
      try {
        await f.reconcile();
        expect(mergeRequest(f)).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12/merge-async", "merge_method=merge"]));
      } finally { await f.runtime.inbox.close(); }
    });

    it("does not fold a child without the default branch's required checks unless merge.foldChecks names its checks", async () => {
      const f = await stackChild();
      stackedChecksOnly(f);
      try {
        await f.reconcile();
        expect(mergeRequest(f)).toBeUndefined();
      } finally { await f.runtime.inbox.close(); }
    });

    it("moves grandchildren onto the parent's branch before a fold deletes the child's branch", async () => {
      const f = await stackChild({ deleteBranchOnMerge: true });
      try {
        await f.reconcile();
        expect(f.grandchildBase()).toBe("feat/parent");
        expect(f.events).toHaveBeenCalledWith("babysitter.stack.children_retargeted", expect.objectContaining({ children: [13], base: "feat/parent" }));
        expect(mergeRequest(f)).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12/merge-async"]));
      } finally { await f.runtime.inbox.close(); }
    });

    it("does not fold into a branch that two open pull requests own", async () => {
      const f = await stackChild({ parents: [parent, { ...parent, number: 8, base: { ref: "release" } }] });
      try {
        await f.reconcile();
        expect(mergeRequest(f)).toBeUndefined();
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).toBe("stack-parent");
      } finally { await f.runtime.inbox.close(); }
    });

    it("waits for the parent instead of folding a child that GitHub keeps in a stack", async () => {
      const f = await stackChild({ stack: { number: 3, size: 2, position: 2, base: { ref: "main", sha: "c".repeat(40) } } });
      try {
        await f.reconcile();
        expect(mergeRequest(f)).toBeUndefined();
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).toBe("stack-parent");
      } finally { await f.runtime.inbox.close(); }
    });

    it("waits for the parent with foldStacks: false", async () => {
      const f = await stackChild({ merge: { strategy: "direct", foldStacks: false } });
      try {
        await f.reconcile();
        expect(mergeRequest(f)).toBeUndefined();
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).toBe("stack-parent");
      } finally { await f.runtime.inbox.close(); }
    });

    it("does not fold into a parent whose own merge is in flight", async () => {
      const f = await stackChild();
      try {
        await f.runtime.inbox.setMeta("direct-merge:acme/app:7", { token: "parent", generation: 1, revision: 0, head: "d".repeat(40), startedAt: Date.now(), asynchronous: true });
        await f.reconcile();
        expect(mergeRequest(f)).toBeUndefined();
        expect(f.events).toHaveBeenCalledWith("babysitter.direct_merge.skipped", expect.objectContaining({ reason: "parent #7 has a merge in flight" }));
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.reason).toBe("stack-parent");
        await f.runtime.inbox.deleteMeta("direct-merge:acme/app:7");
        await f.runtime.inbox.ingest("fold-checks-green", "check_run", { repository: { full_name: "acme/app" }, action: "completed",
          check_run: { id: 8, name: "lint", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", app: { id: 6 }, pull_requests: [{ number: 12 }] } });
        await f.reconcile();
        expect(mergeRequest(f)).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12/merge-async", "merge_method=merge"]));
      } finally { await f.runtime.inbox.close(); }
    });
  });

  it("keeps a parent from merging while a child folds into its branch", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    try {
      await f.runtime.inbox.setMeta("direct-merge:acme/app:13", { token: "child", generation: 1, revision: 0, head: "e".repeat(40), startedAt: Date.now(), asynchronous: true, foldInto: 12 });
      await f.runtime.inbox.setMeta("stack-fold:acme/app:12", { child: 13, token: "child" });
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT") && args.join(" ").includes("/merge"))).toBe(false);
      expect((await f.runtime.inbox.get("acme/app", 12))?.lastResult).toContain("stacked pull request #13");
      await f.runtime.inbox.deleteMeta("direct-merge:acme/app:13");
      const now = vi.spyOn(Date, "now").mockReturnValue((await f.runtime.inbox.get("acme/app", 12))!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.command.mock.calls.some(([args]) => args.includes("repos/acme/app/pulls/12/merge-async"))).toBe(true);
    } finally { await f.runtime.inbox.close(); }
  });

  it("repairs a stack child while its parent is open only with repairStackChildren", async () => {
    const parents = [{ number: 7, state: "open", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } }];
    const parked = await fixture(false, false, { merge: "direct", base: "feat/parent", parents });
    try {
      await parked.reconcile();
      expect(parked.passes).toHaveLength(0);
      expect((await parked.runtime.inbox.get("acme/app", 12))?.wait?.reason).toBe("stack-parent");
    } finally { await parked.runtime.inbox.close(); }
    const f = await fixture(false, false, { merge: { strategy: "direct", conventionalTitles: true, ready: () => false }, base: "feat/parent", parents, options: { repairStackChildren: true },
      result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) } });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(f.passes[0]?.prompt).not.toContain("<pull-request-title>");
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT") && args.join(" ").includes("/merge"))).toBe(false);
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      const now = vi.spyOn(Date, "now").mockReturnValue(waiting!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.passes).toHaveLength(1);
      const child = await f.runtime.inbox.get("acme/app", 12);
      expect(child?.wait).toMatchObject({ reason: "stack-parent", wake: { kind: "pull-request", repository: "acme/app", number: 7 } });
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("-X PUT") && args.join(" ").includes("/merge"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it("merges an exhausted head directly once its gate opens", async () => {
    let ready = false;
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => ready || "approval pending" },
      result: { disposition: "park", text: "Reviewed", reviewedHead: "a".repeat(40) }, options: { noProgressBudget: 1 } });
    try {
      await f.reconcile();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.progressBudget?.exhausted).toBe(true);
      ready = true;
      const now = vi.spyOn(Date, "now").mockReturnValue(waiting!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("terminal");
    } finally { await f.runtime.inbox.close(); }
  });

  it("names the closed merge gate when an exhausted head parks", async () => {
    const f = await fixture(false, false, { merge: { strategy: "direct", ready: () => "approval pending" },
      result: { disposition: "park", text: "Ready to merge" }, options: { noProgressBudget: 1 } });
    try {
      await f.reconcile();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.progressBudget?.exhausted).toBe(true);
      const now = vi.spyOn(Date, "now").mockReturnValue(Math.max(waiting!.nextAt, waiting!.wait?.retryAt ?? 0) + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.passes).toHaveLength(1);
      const parked = await f.runtime.inbox.get("acme/app", 12);
      expect(parked?.lastResult).toBe("CI reconciliation completed; the same-head repair budget is exhausted. It does not merge yet: approval pending.");
      expect(parked?.wait?.retryAt).toBeGreaterThan(Date.now());
    } finally { await f.runtime.inbox.close(); }
  });

  it("defers a pass while a review check runs, unless deferral is disabled", async () => {
    for (const deferWhilePending of [true, false]) {
      const f = await fixture(false, false, { options: { reviewChecks: ["review-bot"], deferWhilePending } });
      f.reportCheckRun({ id: 5, name: "review-bot", head_sha: f.pr().head.sha, status: "in_progress", conclusion: null, app: { id: 6 } });
      f.reportCheckRun({ id: 6, name: "lint", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure", app: { id: 6 } });
      f.reportCheckRun({ id: 7, name: "lint", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", app: { id: 6 } });
      try {
        await f.reconcile();
        expect(f.passes).toHaveLength(deferWhilePending ? 0 : 1);
        if (deferWhilePending) {
          expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.defer).toBe("checks");
          expect(f.events).toHaveBeenCalledWith("babysitter.wait.kept", expect.objectContaining({ reason: "deferred:review checks", avoided_invocation: true }));
        }
      } finally { await f.runtime.inbox.close(); }
    }
  });

  it("does not park a completed pass for a superseded pending check", async () => {
    const f = await fixture();
    f.reportCheckRun({ id: 6, name: "lint", head_sha: f.pr().head.sha, status: "in_progress", app: { id: 6 } });
    f.reportCheckRun({ id: 7, name: "lint", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", app: { id: 6 } });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current?.status).toBe("ready");
      expect(current?.wait).toBeUndefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it("keeps review feedback unassessed after a repair push", async () => {
    const f = await fixture();
    f.choose("pushRepair");
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      const assessment = await f.runtime.inbox.meta("review-assessment:acme/app#12");
      expect(assessment).toBeUndefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it("installs dependencies on the host with a scrubbed environment before the provider starts", async () => {
    const script = "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ cwd: process.cwd(), env: process.env }))";
    const directory = await mkdtemp(join(tmpdir(), "vitehub-babysitter-install-"));
    roots.push(directory);
    const report = join(directory, "install.json");
    const g = await fixture(false, false, { gitWorkspace: true, driverEnv: { NODE_OPTIONS: "--max-old-space-size=1024" }, options: { install: { command: process.execPath, args: ["-e", script, report] } } });
    try {
      await g.reconcile();
      expect(g.passes).toHaveLength(1);
      const installed = JSON.parse(await readFile(report, "utf8"));
      expect(installed.env).toMatchObject({ CI: "1", NODE_OPTIONS: "--max-old-space-size=1024" });
      expect(installed.env.PATH).toBeTruthy();
      expect(installed.env).not.toHaveProperty("GH_TOKEN");
      expect(installed.env).not.toHaveProperty("OPENAI_API_KEY");
      const record = JSON.parse(g.passes[0]!.install!);
      expect(record).toMatchObject({ command: `${process.execPath} -e ${script} ${report}`, ok: true });
      expect(g.events).toHaveBeenCalledWith("babysitter.install.finished", expect.objectContaining({ ok: true, pullRequest: 12 }));
    } finally { await g.runtime.inbox.close(); }
  });

  it("detects the package manager from the lockfile and skips the install without one", async () => {
    const f = await fixture(false, false, { gitWorkspace: true, options: { install: false } });
    try {
      await f.reconcile();
      expect(f.events).not.toHaveBeenCalledWith("babysitter.install.finished", expect.anything());
    } finally { await f.runtime.inbox.close(); }
    const g = await fixture(false, false, { gitWorkspace: true });
    try {
      await g.reconcile();
      expect(g.passes).toHaveLength(1);
      expect(g.passes[0]!.install).toBeUndefined();
      expect(g.events).not.toHaveBeenCalledWith("babysitter.install.finished", expect.anything());
    } finally { await g.runtime.inbox.close(); }
    const bin = await mkdtemp(join(tmpdir(), "vitehub-babysitter-bin-"));
    roots.push(bin);
    await writeFile(join(bin, "corepack"), `#!/bin/sh\necho "$@" > "${join(bin, "args")}"\nexit 3\n`, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const h = await fixture(false, false, { gitWorkspace: true, options: { install: { required: true } } });
    await writeFile(join(h.checkout, "package.json"), "{}");
    await writeFile(join(h.checkout, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    try {
      await h.reconcile("babysitter.install.failed");
      expect((await readFile(join(bin, "args"), "utf8")).trim()).toBe("pnpm@10.34.6 install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --config.manage-package-manager-versions=false");
      expect(h.passes).toHaveLength(0);
      expect((await h.runtime.inbox.get("acme/app", 12))?.wait).toMatchObject({ kind: "external" });
      expect(h.events).toHaveBeenCalledWith("babysitter.install.finished", expect.objectContaining({ ok: false, exitCode: 3 }));
    } finally {
      vi.unstubAllEnvs();
      await h.runtime.inbox.close();
    }
  });

  it("retries transient host installation failures without new PR evidence", async () => {
    const f = await fixture(false, false, { gitWorkspace: true, options: { install: { required: true } } });
    await writeFile(join(f.checkout, "package.json"), "{}");
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace")
      .mockRejectedValueOnce(githubInstalls.githubWorkspaceInstallError(new Error("Registry temporarily unavailable.")))
      .mockResolvedValueOnce();
    try {
      await f.reconcile("babysitter.install.failed");
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.status).toBe("waiting");
      expect(waiting?.wait?.retryAt).toEqual(expect.any(Number));
      expect(f.passes).toHaveLength(0);
      f.errors.mockClear();
      const now = vi.spyOn(Date, "now").mockReturnValue(waiting!.wait!.retryAt! + 1);
      try { await f.reconcile(); }
      finally { now.mockRestore(); }
      expect(f.passes).toHaveLength(1);
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("records installer capacity as preparation waiting without spending the model budget", async () => {
    const f = await fixture(false, false, { gitWorkspace: true });
    await writeFile(join(f.checkout, "package.json"), "{}");
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace")
      .mockRejectedValueOnce(githubInstalls.githubWorkspaceInstallError(new Error("Installer capacity is busy"), true, "capacity"));
    try {
      await f.reconcile();
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.wait).toMatchObject({ kind: "external", reasonCode: "install-capacity", retryAt: expect.any(Number) });
      expect(waiting?.progressBudget?.count ?? 0).toBe(0);
      expect(f.passes).toHaveLength(0);
      expect(f.errors).not.toHaveBeenCalled();
      expect(f.events).toHaveBeenCalledWith("babysitter.install.waiting", expect.objectContaining({ reason: "install-capacity" }));
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("keeps durable intake while a host prerequisite blocks model admission", async () => {
    const f = await fixture(false, false, { admission: async () => ({ accepting: false, hostOnly: true, reason: "host-prerequisite", detail: "Install Corepack" }) });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(0);
      await f.runtime.inbox.ingest("feedback-during-preflight", "issue_comment", { repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} }, comment: { id: 99, body: "Please fix this", user: { login: "maintainer" } } });
      await f.reconcile();
      expect(f.passes).toHaveLength(0);
      expect((await f.runtime.inbox.get("acme/app", 12))?.comments["99"]?.body).toBe("Please fix this");
    } finally { await f.runtime.inbox.close(); }
  });

  it("parks a malformed lockfile without retrying unchanged installation inputs", async () => {
    const f = await fixture(false, false, { gitWorkspace: true, options: { install: { required: true } } });
    await writeFile(join(f.checkout, "package.json"), "{}");
    await writeFile(join(f.checkout, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n---\nimporters: [\n");
    try {
      await f.reconcile("babysitter.install.failed");
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.status).toBe("waiting");
      expect(waiting?.wait).toMatchObject({ kind: "external", reason: expect.stringContaining("Flow sequence") });
      expect(waiting?.wait?.retryAt).toBeUndefined();
      expect(f.passes).toHaveLength(0);
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600_000);
      try { await f.reconcile("babysitter.install.failed"); }
      finally { now.mockRestore(); }
      expect(f.events.mock.calls.filter(([event]) => event === "babysitter.owner.started")).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
      await f.runtime.inbox.ingest("installer-fixed", "issue_comment", {
        action: "created", repository: { full_name: "acme/app" }, issue: { number: 12, pull_request: {} },
        comment: { id: 99, body: "Installation inputs fixed. Please retry.", user: { login: "maintainer" } },
      });
      await writeFile(join(f.checkout, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValueOnce();
      try { await f.reconcile("babysitter.install.failed"); }
      finally { install.mockRestore(); }
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("continues a pass without dependencies when the optional install fails", async () => {
    const bin = await mkdtemp(join(tmpdir(), "vitehub-babysitter-bin-"));
    roots.push(bin);
    await writeFile(join(bin, "corepack"), "#!/bin/sh\necho 'registry unreachable' >&2\nexit 3\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const f = await fixture(false, false, { gitWorkspace: true });
    await writeFile(join(f.checkout, "package.json"), "{}");
    await writeFile(join(f.checkout, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    f.choose("commitRepair", { message: "repair value", paths: ["source.ts"] });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(JSON.parse(f.passes[0]!.install!)).toMatchObject({ status: "failed" });
      expect(f.events).toHaveBeenCalledWith("babysitter.install.continued", expect.objectContaining({ pullRequest: 12, reason: expect.stringContaining("Frozen dependency installation failed") }));
      expect(f.commit).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ paths: ["source.ts"] }), { verifyDependencies: false });
    } finally {
      vi.unstubAllEnvs();
      await f.runtime.inbox.close();
    }
  });

  it("keeps worker pnpm commands from reinstalling over the host install", async () => {
    const f = await fixture();
    try {
      await f.reconcile();
      expect(f.passes[0]?.environment?.npm_config_verify_deps_before_run).toBe("false");
      expect(f.passes[0]?.tools).toContain("checkDependencies");
      expect(f.passes[0]?.instructions).toContain("Before local validation, call checkDependencies.");
    } finally {
      await f.runtime.inbox.close();
    }
  });

  it("stops refreshDependencies after the install.refreshes limit of a pass", async () => {
    const f = await fixture(false, false, { options: { install: { refreshes: 1 } }, operationCount: 2, expectedOperationErrorAt: 1 });
    f.choose("refreshDependencies");
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[1])).toContain("refreshDependencies already ran 1 time in this pass, the limit.");
    } finally {
      await f.runtime.inbox.close();
    }
  });

  it("hands a lockfile the required install rejects to one local pass on the same head", async () => {
    const bin = await mkdtemp(join(tmpdir(), "vitehub-babysitter-bin-"));
    roots.push(bin);
    await writeFile(join(bin, "corepack"), "#!/bin/sh\necho 'ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with frozen-lockfile' >&2\nexit 1\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const f = await fixture(false, false, { gitWorkspace: true, options: { install: { required: true } } });
    await writeFile(join(f.checkout, "package.json"), "{}");
    await writeFile(join(f.checkout, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    try {
      await f.reconcile("babysitter.install.failed");
      expect(f.passes).toHaveLength(0);
      const waiting = await f.runtime.inbox.get("acme/app", 12);
      expect(waiting?.wait).toMatchObject({ kind: "external", retryAt: expect.any(Number) });
      expect(await f.runtime.inbox.meta("install-defect:acme/app#12")).toMatchObject({ head: "a".repeat(40), error: expect.stringContaining("ERR_PNPM_OUTDATED_LOCKFILE") });
      f.errors.mockClear();
      const now = vi.spyOn(Date, "now").mockReturnValue(waiting!.wait!.retryAt! + 1);
      try { await f.reconcile(); } finally { now.mockRestore(); }
      expect(f.passes).toHaveLength(1);
      expect(f.passes[0]!.prompt).toContain("<dependency-install-failure>");
      expect(f.passes[0]!.prompt).toContain("ERR_PNPM_OUTDATED_LOCKFILE");
      expect(f.passes[0]!.prompt).toContain("finish with a plain `pnpm install --ignore-scripts`");
    } finally {
      vi.unstubAllEnvs();
      await f.runtime.inbox.close();
    }
  });

  it("preserves the Babysitter mention allowlist through Agent layer configuration", () => {
    const agent = defineAgent({ extends: babysitter, options: { mentionAllowlist: [" Stefina ", "other-user"] } });
    expect(agentSettings(agent)).toMatchObject({ mentionAllowlist: [" Stefina ", "other-user"] });
    expect(agent.options.mentionAllowlist).toEqual([" Stefina ", "other-user"]);
  });

  it("publishes only normalized configured mention recipients to the repair worker", async () => {
    const configured = await fixture(false, false, { mentionAllowlist: [" Stefina ", "stefina", "other-user", "invalid login"] });
    try {
      await configured.reconcile();
      expect(configured.passes[0]?.tools).toContain("mentionOnPullRequest");
      expect(configured.passes[0]?.schemas.mentionOnPullRequest).toMatchObject({
        properties: { login: { enum: ["stefina", "other-user"] } },
      });
    } finally {
      await configured.runtime.inbox.close();
    }
  });

  it("retargets a stacked PR to the default branch after its parent merged there", async () => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents });
    try {
      await f.reconcile();
      const patch = f.command.mock.calls.find(([args]) => args.includes("PATCH"));
      expect(patch?.[0]).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12", "base=main"]));
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("leaves the base of a PR that GitHub keeps in a stack for GitHub to move after its parent merged", async () => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents, stack: { number: 3, size: 2, position: 2, base: { ref: "main", sha: "c".repeat(40) } } });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH"))).toBe(false);
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("parks a native stack whose external trunk was merged but retained", async () => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents, stack: { number: 3, size: 2, position: 1, base: { ref: "feat/parent", sha: "c".repeat(40) } } });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH"))).toBe(false);
      expect(openSession).not.toHaveBeenCalled();
      const snapshot = await f.runtime.inbox.get("acme/app", 12);
      expect(snapshot?.wait).toMatchObject({ kind: "external", reason: "native-stack-trunk" });
      expect(snapshot?.lastResult).toContain("rebase this stack onto main");
    } finally { await f.runtime.inbox.close(); }
  });

  it("keeps a stacked PR on its base while the parent is unmerged or landed elsewhere", async () => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "feat/grandparent" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH"))).toBe(false);
      expect(openSession).toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("retargets a stacked PR to the open branch its parent folded into", async () => {
    const parents = [{ state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "feat/grandparent" } }];
    const f = await fixture(false, false, { base: "feat/parent", parents });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => (args.find(arg => arg.startsWith("repos/")) ?? "").includes("head=acme%3Afeat%2Fgrandparent")
      ? { stdout: JSON.stringify({ number: 5, state: "open", head: { ref: "feat/grandparent" } }), stderr: "" } : command(args, request));
    try {
      await f.reconcile();
      const patch = f.command.mock.calls.find(([args]) => args.includes("PATCH"));
      expect(patch?.[0]).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12", "base=feat/grandparent"]));
    } finally { await f.runtime.inbox.close(); }
  });

  it("retargets a stacked PR past a merged chain of folded parents to the default branch", async () => {
    const b = { state: "closed", merged_at: "2026-10-01T00:00:00Z", head: { ref: "feat/parent", repo: { owner: { login: "acme" } } }, base: { ref: "feat/grandparent" } };
    const a = { number: 5, state: "closed", merged_at: "2026-10-02T00:00:00Z", head: { ref: "feat/grandparent", repo: { owner: { login: "acme" } } }, base: { ref: "main" } };
    const f = await fixture(false, false, { base: "feat/parent", parents: [b] });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => (args.find(arg => arg.startsWith("repos/")) ?? "").includes("head=acme%3Afeat%2Fgrandparent")
      ? { stdout: JSON.stringify(a), stderr: "" } : command(args, request));
    try {
      await f.reconcile();
      const patch = f.command.mock.calls.find(([args]) => args.includes("PATCH"));
      expect(patch?.[0]).toEqual(expect.arrayContaining(["repos/acme/app/pulls/12", "base=main"]));
    } finally { await f.runtime.inbox.close(); }
  });

  it("wakes a pushed head for a new failing check, not for its pending checks", async () => {
    const f = await fixture();
    f.choose("pushRepair");
    try {
      await f.reconcile();
      f.choose(undefined);
      const head = f.pr().head.sha;
      const check = (id: number, status: string, conclusion: string | null) => f.runtime.inbox.ingest(`check-${id}-${status}`, "check_run", {
        repository: { full_name: "acme/app" }, action: status === "completed" ? "completed" : "created",
        check_run: { id, name: "test", head_sha: head, status, conclusion, app: { id: 1 }, pull_requests: [{ number: 12 }] },
      });
      await f.runtime.inbox.ingest("head-pushed", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
      await check(2, "in_progress", null);
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      await check(2, "completed", "failure");
      f.reportCheckRun({ id: 2, name: "test", head_sha: head, status: "completed", conclusion: "failure", app: { id: 1 } });
      await f.reconcile();
      expect(f.passes).toHaveLength(2);
    } finally { await f.runtime.inbox.close(); }
  });

  it("ends a pass that keeps running after its repair push and parks on the pushed head", async () => {
    const f = await fixture(false, false, { postPushGraceMs: 10 });
    f.choose("pushRepair");
    const implementation = openSession.getMockImplementation()!;
    openSession.mockImplementation(async (...args: unknown[]) => {
      const runtime = await implementation(...args);
      const start = runtime.start;
      return { ...runtime, start: async (input: unknown) => { await start(input); return await new Promise(() => {}); } };
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      const state = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(state.status).toBe("waiting");
      expect(state.wait?.headSha).toBe("b".repeat(40));
      expect(state.lease).toBeNull();
    } finally { await f.runtime.inbox.close(); }
  });

  it("starts one recovery probe for six ready PRs and never retries the probe on a 429", async () => {
    const f = await fixture(false, false, { concurrency: 6, providerRetryDelayMs: 1 });
    const provider = openSession.getMockImplementation()!;
    openSession.mockImplementation(async (...args: unknown[]) => {
      const session = await provider(...args);
      return { ...session, start: async () => quotaTurn("429 Too Many Requests") };
    });
    try {
      await f.runtime.inbox.seed("acme/app", f.pr());
      for (let n = 13; n <= 17; n++) await f.openPullRequest(n);
      await f.runtime.inbox.setMeta("provider-quota-blocked-until", Date.now() - 1);
      await f.runtime.inbox.setMeta("provider-quota-strikes", 2);
      await f.reconcile();
      expect(f.events).toHaveBeenCalledWith("babysitter.queue.selected", expect.objectContaining({ selected: 6 }));
      expect(openSession).toHaveBeenCalledOnce();
      expect(await f.runtime.inbox.metaNumber("provider-quota-strikes")).toBe(3);
      expect(await f.runtime.inbox.metaNumber("provider-quota-blocked-until")).toBeGreaterThan(Date.now());
      for (let n = 12; n <= 17; n++) {
        const pr = await f.runtime.inbox.get("acme/app", n);
        expect(pr?.lease).toBeNull();
        expect(pr?.dailyPassBudget?.passes ?? []).toEqual([]);
        expect(pr?.progressBudget?.count ?? 0).toBe(0);
      }
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it("merges a ready PR directly while the provider waits for a recovery probe", async () => {
    const f = await fixture(false, false, { merge: "direct" });
    try {
      await f.runtime.inbox.setMeta("provider-quota-blocked-until", Date.now() - 1);
      await f.runtime.inbox.setMeta("provider-quota-strikes", 2);
      await f.reconcile();
      expect(merged(f)).toBe(true);
      expect(openSession).not.toHaveBeenCalled();
      expect(inspectProvider).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("checks model compatibility before the first charged pass and shares the check across owners", async () => {
    const f = await fixture(false, false, { concurrency: 2 });
    inspectProvider.mockResolvedValue({
      checkedAt: new Date().toISOString(), status: "ready", enabled: true, installed: true,
      auth: { status: "authenticated" }, models: [{ slug: "another-model" }],
    });
    try {
      await f.openPullRequest(13);
      await f.reconcile();
      expect(inspectProvider).toHaveBeenCalledOnce();
      expect(f.prepare).not.toHaveBeenCalled();
      expect(openSession).not.toHaveBeenCalled();
      for (const n of [12, 13]) {
        const pr = await f.runtime.inbox.get("acme/app", n);
        expect(pr).toMatchObject({ status: "waiting", lease: null, wait: { retryAt: expect.any(Number) } });
        expect(pr?.dailyPassBudget?.passes ?? []).toEqual([]);
        expect(pr?.progressBudget?.count ?? 0).toBe(0);
      }
      expect(await f.runtime.inbox.metaNumber("provider-quota-strikes")).toBeUndefined();
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([true, false])("limits model compatibility checks to Sandboxes that share the host provider (%s)", async sharesHostProvider => {
    const release = vi.fn();
    const place = () => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, sharesHostProvider, release });
    const f = await fixture(false, false, { placement: { place } });
    inspectProvider.mockResolvedValue({
      checkedAt: new Date().toISOString(), status: "ready", enabled: true, installed: true,
      auth: { status: "authenticated" }, models: [{ slug: "another-model" }],
    });
    try {
      await f.reconcile();
      expect(release).toHaveBeenCalledOnce();
      expect(inspectProvider).toHaveBeenCalledTimes(sharesHostProvider ? 1 : 0);
      expect(openSession).toHaveBeenCalledTimes(sharesHostProvider ? 0 : 1);
      if (sharesHostProvider) {
        expect(sandboxDefinitions).not.toHaveBeenCalled();
        expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "waiting", lease: null });
      }
    } finally { await f.runtime.inbox.close(); }
  });

  it("opens the provider cooldown on the first rate limit with providerRetries 0 and gives back the daily pass", async () => {
    const f = await fixture(false, false, { providerRetryDelayMs: 1, options: { providerRetries: 0 } });
    const provider = openSession.getMockImplementation()!;
    openSession.mockImplementation(async (...args: unknown[]) => {
      const runtime = await provider(...args);
      return { ...runtime, start: async () => quotaTurn("429 Too Many Requests") };
    });
    try {
      await f.reconcile();
      expect(openSession).toHaveBeenCalledOnce();
      expect(await f.runtime.inbox.metaNumber("provider-quota-blocked-until")).toBeGreaterThan(Date.now());
      expect((await f.runtime.inbox.get("acme/app", 12))?.dailyPassBudget?.passes).toEqual([]);
      expect(f.events).toHaveBeenCalledWith("babysitter.daily_pass_budget.released", expect.objectContaining({ reason: expect.stringContaining("429") }));
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    "429 Too Many Requests",
    "You’ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Nov 2nd, 2026 7:49 AM.",
  ])("retries a provider quota failure, then resumes after the cooldown: %s", async (message) => {
    const f = await fixture(false, false, { providerRetryDelayMs: 1 });
    const provider = openSession.getMockImplementation()!;
    openSession.mockImplementation(async (...args: unknown[]) => {
      const runtime = await provider(...args);
      return { ...runtime, start: async () => quotaTurn(message) };
    });
    try {
      const startedAt = Date.now();
      await f.reconcile();
      expect(openSession).toHaveBeenCalledTimes(4);
      const blockedUntil = (await f.runtime.inbox.metaNumber("provider-quota-blocked-until"))!;
      expect(blockedUntil).toBeGreaterThanOrEqual(startedAt + 5 * 60_000);
      expect(blockedUntil).toBeLessThan(Date.now() + 5 * 60_000 + 1000);
      expect(await f.runtime.inbox.metaNumber("provider-quota-strikes")).toBe(1);
      const parked = await f.runtime.inbox.get("acme/app", 12);
      expect(parked).toMatchObject({ status: "waiting", wait: { retryAt: blockedUntil } });
      expect(parked?.progressBudget?.count ?? 0).toBe(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.owner.deferred", expect.objectContaining({ reason: "provider-rate-limit" }));
      await f.runtime.inbox.ingest("new-feedback", "issue_comment", { repository: { full_name: "acme/app" }, action: "created",
        issue: { number: 12, pull_request: {} }, comment: { id: 9, body: "Please fix", user: { login: "human", type: "User" } } });
      openSession.mockClear();
      await f.reconcile().catch(() => {});
      expect(openSession).not.toHaveBeenCalled();
      const clock = vi.spyOn(Date, "now").mockReturnValue(blockedUntil + 1);
      try {
        openSession.mockImplementation(provider);
        await f.reconcile();
        expect(openSession).toHaveBeenCalledOnce();
        expect(f.passes).toHaveLength(1);
      } finally { clock.mockRestore(); }
    } finally { await f.runtime.inbox.close(); }
  }, 30_000);

  it.each([
    new Error("Invalid usage limit configuration."),
    new Error("Invocation setup failed", { cause: new Error("Invalid usage limit configuration.") }),
    agentDiagnostics.AGENT_R0725({ message: "Invalid usage limit configuration." }),
  ])("keeps internal failures out of provider quota recovery: %s", async (error) => {
    const f = await fixture(false, false, { providerRetryDelayMs: 1 });
    const provider = openSession.getMockImplementation()!;
    openSession.mockImplementation(async () => { throw error });
    try {
      await f.reconcile("babysitter.owner.failed");
      expect(openSession).toHaveBeenCalledOnce();
      expect(await f.runtime.inbox.metaNumber("provider-quota-blocked-until")).toBeUndefined();
      expect(await f.runtime.inbox.metaNumber("provider-quota-strikes")).toBeUndefined();
      const failed = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(failed.progressBudget?.count).toBe(1);
      openSession.mockImplementation(provider);
      openSession.mockClear();
      f.errors.mockClear();
      await f.runtime.inbox.ingest("retry-feedback", "issue_comment", { repository: { full_name: "acme/app" }, action: "created",
        issue: { number: 12, pull_request: {} }, comment: { id: 9, body: "Please retry", user: { login: "human", type: "User" } } });
      await f.reconcile();
      expect(openSession).toHaveBeenCalledOnce();
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    new Error("Codex initialize timed out"),
    new AggregateError([new Error("Codex thread/start timed out"), new Error("close failed")]),
    new AggregateError([new RateLimitedError("rate limited", 429, ""), new DOMException("Cleanup cancelled", "AbortError")]),
    new AggregateError([new DOMException("Host stopped", "AbortError")]),
    new AggregateError([new Error("close failed")], "[vitehub] Provider Agent Driver cleanup failed."),
  ])("defers infrastructure failures without charging progress: %s", async error => {
    const f = await fixture(false, false, { options: { providerRetries: 0 } });
    openSession.mockImplementation(async () => { throw error });
    try {
      await f.reconcile();
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.progressBudget?.count ?? 0).toBe(0);
      expect(current.nextAt).toBeGreaterThan(Date.now());
      expect(current.nextAt).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
      if (error instanceof AggregateError && error.errors[0] instanceof RateLimitedError) {
        expect(f.events).toHaveBeenCalledWith("babysitter.owner.deferred", expect.objectContaining({ reason: "github-rate-limit" }));
      }
    } finally { await f.runtime.inbox.close(); }
  });

  it("preserves provider quota provenance through a cause without treating cancellation as quota", () => {
    const quota = agentDiagnostics.AGENT_R0726({ message: "You've hit your usage limit." });
    expect(isProviderRateLimit(new Error("Invocation failed", { cause: quota }))).toBe(true);
    expect(isProviderRateLimit(new AggregateError([new Error("close failed"), quota]))).toBe(true);
    expect(isProviderRateLimit(Object.assign(new Error("Aborted", { cause: quota }), { name: "AbortError" }))).toBe(false);
    expect(isProviderRateLimit(new Error("usage limit", { cause: agentDiagnostics.AGENT_R0726({ message: "Invalid model." }) }))).toBe(false);
  });

  it("leaves PRs queued while admission is refused and logs each pause reason once", async () => {
    let decision: { accepting: boolean; reason?: string; retryAt?: number; detail?: string } = { accepting: false, reason: "tmp-space-low", detail: "100 MiB free" };
    const f = await fixture(false, false, { admission: async () => decision });
    const skips = () => f.events.mock.calls.filter(([name]) => name === "babysitter.admission.skipped");
    try {
      await f.reconcile();
      await f.reconcile();
      expect(openSession).not.toHaveBeenCalled();
      expect(await f.runtime.inbox.get("acme/app", 12)).toBeUndefined();
      expect(skips()).toHaveLength(1);
      expect(await f.runtime.inbox.meta("admission-skipped")).toMatchObject({ reason: "tmp-space-low", detail: "100 MiB free" });
      decision = { accepting: false, reason: "token-budget-hourly", retryAt: Date.now() + 60_000 };
      await f.reconcile();
      expect(skips()).toHaveLength(2);
      expect(skips()[1]![1]).toMatchObject({ trigger: "test", reason: "token-budget-hourly" });
      decision = { accepting: true };
      await f.reconcile();
      expect(openSession).toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("keeps host-only work running while model admission is paused", async () => {
    let decision: { accepting: boolean; hostOnly?: boolean; reason?: string } = { accepting: false, hostOnly: true, reason: "token-budget-hourly" };
    const f = await fixture(false, false, { admission: async () => decision, options: { reviewChecks: ["review-bot"] } });
    const finished = () => f.events.mock.calls.filter(([name]) => name === "babysitter.owner.finished").map(([, properties]) => properties.outcome);
    try {
      await f.reconcile();
      await f.reconcile();
      expect(openSession).not.toHaveBeenCalled();
      expect(finished()).toEqual(["admission-paused"]);
      const released = await f.runtime.inbox.get("acme/app", 12);
      expect(released?.lease).toBeNull();
      expect(released?.status).toBe("ready");
      const review = { id: 5, name: "review-bot", head_sha: f.pr().head.sha, status: "in_progress", conclusion: null, app: { id: 6 } };
      f.reportCheckRun(review);
      await f.runtime.inbox.ingest("review-started", "check_run", { repository: { full_name: "acme/app" }, action: "created", check_run: { ...review, pull_requests: [{ number: 12 }] } });
      await f.runtime.inbox.ingest("comment", "issue_comment", {
        repository: { full_name: "acme/app" }, issue: { number: 12, pull_request: {} }, action: "created",
        comment: { id: 70, body: "Please also cover the empty case", user: { login: "developer", type: "User" } },
      });
      await f.reconcile();
      expect(openSession).not.toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.defer).toBe("checks");
      decision = { accepting: false, hostOnly: false, reason: "token-budget-hourly" };
      await f.runtime.inbox.ingest("comment-2", "issue_comment", {
        repository: { full_name: "acme/app" }, issue: { number: 12, pull_request: {} }, action: "created",
        comment: { id: 71, body: "One more case", user: { login: "developer", type: "User" } },
      });
      const before = finished().length;
      await f.reconcile();
      expect(finished()).toHaveLength(before);
    } finally { await f.runtime.inbox.close(); }
  });

  it("never merges into a base other than the default branch", () => {
    const head = "a".repeat(40);
    const live = { state: "open", draft: false, mergeable_state: "clean", head: { sha: head }, base: { ref: "feat/parent", repo: { default_branch: "main" } } };
    expect(liveMergeReadiness(live, head)).toEqual({ ready: false, reason: "base feat/parent is not the default branch" });
    expect(liveMergeReadiness({ ...live, base: { ref: "main", repo: { default_branch: "main" } } }, head)).toEqual({ ready: true, head });
    expect(liveMergeReadiness({ ...live, base: { ref: "main", repo: { default_branch: "main" } } }, "b".repeat(40))).toMatchObject({ ready: false, reason: "head changed" });
  });

  it("selects the Claude Code driver", () => {
    const agent = defineAgent({ extends: babysitter, options: { driver: "claude-code" } });
    expect(agentSettings(agent)?.driver).toMatchObject({ kind: "claude-code", permissions: "allow-edits-unattended" });
    expect(agent.options.driver).toBe("claude-code");
  });

  it.each([
    { config: { url: "https://agents.example.test" }, discovered: false },
    { config: { agents: { babysitter: "https://agents.example.test" } }, discovered: false },
    { config: { agents: { babysitter: "https://agents.example.test" } }, discovered: true },
  ])("links the session to the worker Agent invocation with %j", async ({ config, discovered }) => {
    vi.stubGlobal("__VITEHUB_PUBLIC_URL__", config);
    const createRun = vi.spyOn(githubRuns, "createGitHubPullRequestRun");
    const f = await fixture(false, discovered);
    try {
      await f.reconcile();
      expect(createRun).toHaveBeenCalledOnce();
      const options = createRun.mock.calls[0]![2];
      expect(options.agentName).toBe("babysitter-worker");
      const run = await createRun.mock.results[0]!.value;
      expect(run.activity?.links).toEqual([{
        label: "Current session",
        url: hostedConsoleLink("https://agents.example.test", `/agents/babysitter-worker/invocations/${await agentInvocationId(options.runId, "babysitter-worker")}`),
      }]);
    } finally {
      await f.runtime.inbox.close();
      vi.unstubAllGlobals();
      createRun.mockRestore();
    }
  });

  it.each(["first-babysitter", "second-babysitter"])("scopes the repair worker to discovered Agent %s", async (agentName) => {
    const createRun = vi.spyOn(githubRuns, "createGitHubPullRequestRun");
    const f = await fixture(false, true, { agentName });
    try {
      await f.reconcile();
      expect(createRun).toHaveBeenCalledOnce();
      expect(createRun.mock.calls[0]![2].agentName).toBe(`${agentName}-worker`);
    } finally {
      await f.runtime.inbox.close();
      createRun.mockRestore();
    }
  });

  it("allows the metadata tool to clear the pull request body", async () => {
    const f = await fixture();
    f.choose("updatePullRequest", { body: "" });
    try {
      await f.reconcile();
      expect(f.command.mock.calls.some(([args]) => args.includes("PATCH") && args.includes("body="))).toBe(true);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["reclaimed", "expired"])("fences an admitted push when its lease is %s", async (loss) => {
    const f = await fixture();
    f.choose("pushRepair");
    f.onAdmission(() => {});
    let rejected = false;
    f.push.mockImplementationOnce(async (_target, options) => {
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      if (loss === "reclaimed") {
        await f.runtime.inbox.release({ token: current.lease!, generation: current.generation, snapshot: current });
        await f.runtime.inbox.claim(1);
      } else {
        vi.spyOn(Date, "now").mockReturnValue(current.leaseUntil);
      }
      try { await options?.beforePush?.(); }
      catch (error) { rejected = true; throw error; }
      return "b".repeat(40);
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      expect(f.push).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(rejected).toBe(true));
    } finally { vi.restoreAllMocks(); await f.runtime.inbox.close(); }
  });

  it("aborts an in-flight push when another owner reclaims the lease", async () => {
    const f = await fixture();
    f.choose("pushRepair");
    let aborted = false;
    f.push.mockImplementationOnce(async (_target, options) => {
      if (!options?.signal) throw new Error("Missing push cancellation signal");
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      await f.runtime.inbox.release({ token: current.lease!, generation: current.generation, snapshot: current });
      await f.runtime.inbox.claim(1);
      return await new Promise<string>((_resolve, reject) => {
        options.signal!.addEventListener("abort", () => {
          aborted = true;
          reject(options.signal!.reason);
        }, { once: true });
      });
    });
    try {
      await f.reconcile();
      expect(aborted).toBe(true);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["pushRepair", "requestAutoMerge"] as const)("fences %s when another owner reclaims during admission", async (operation) => {
    const f = await fixture(true);
    f.choose(operation);
    let replacementToken: string | undefined;
    f.onAdmission(async () => {
      if (replacementToken) return;
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      await f.runtime.inbox.release({ token: current.lease!, generation: current.generation, snapshot: current });
      replacementToken = (await f.runtime.inbox.claim(1))[0]!.token;
    });
    try {
      await f.reconcile();
      expect(replacementToken).toBeDefined();
      expect(f.push).not.toHaveBeenCalled();
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("enablePullRequestAutoMerge"))).toBe(false);
      expect((await f.runtime.inbox.get("acme/app", 12))?.lease).toBe(replacementToken);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    ["commitRepair", "title"], ["commitRepair", "body"],
    ["pushRepair", "title"], ["pushRepair", "body"],
    ["commitRepair", "draft"], ["pushRepair", "draft"],
  ] as const)("fences %s after same-head PR %s requirements change", async (operation, field) => {
    const f = await fixture(true);
    f.choose(operation, operation === "commitRepair" ? { message: "repair value", paths: ["source.ts"] } : {});
    let edited = false;
    f.onAdmission(async () => {
      if (edited) return;
      edited = true;
      await f.runtime.inbox.ingest("metadata-edited", "pull_request", {
        repository: { full_name: "acme/app" },
        action: "edited",
        pull_request: { ...f.pr(), [field]: field === "draft" ? true : "Updated validation requirements." },
      });
    });
    try {
      await f.reconcile();
      expect(edited).toBe(true);
      expect(f.commit).not.toHaveBeenCalled();
      expect(f.push).not.toHaveBeenCalled();
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("enablePullRequestAutoMerge"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each((["successful check", "base advance", "failing check turns green", "failing status turns green"] as const).flatMap(change =>
    ([{ sandbox: false, operation: "pushRepair" }, { sandbox: true, operation: "pushRepair" }, { sandbox: true, operation: "commitRepair" }] as const).map(configuration => ({ change, ...configuration })),
  ))("keeps $operation available after a same-head $change with Sandbox=$sandbox", async ({ change, sandbox, operation }) => {
    const f = await fixture(true, false, { allowOperationAfterAdmission: true, sandbox, remoteSandbox: sandbox });
    f.choose(operation, operation === "commitRepair" ? { message: "Repair source", paths: ["source.ts"] } : {});
    let changed = false;
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const result = await command(args, request);
      if (!changed && change === "failing check turns green" && args.some(arg => arg.includes("/check-runs?"))) {
        return { ...result, stdout: result.stdout + "\n" + JSON.stringify({ id: 2, name: "repair-test", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure", app: { id: 1 } }) };
      }
      if (!changed && change === "failing status turns green" && args.some(arg => arg.includes("/statuses?"))) {
        return { ...result, stdout: JSON.stringify({ context: "repair-test", sha: f.pr().head.sha, state: "failure" }) };
      }
      return result;
    });
    if (change === "failing check turns green" || change === "failing status turns green") {
      await f.runtime.inbox.seed("acme/app", f.pr());
      await f.runtime.inbox.ingest("initial-failure", change === "failing check turns green" ? "check_run" : "status", {
        repository: { full_name: "acme/app" }, action: "completed",
        ...(change === "failing check turns green" ? { check_run: { id: 2, name: "repair-test", head_sha: f.pr().head.sha, status: "completed", conclusion: "failure", app: { id: 1 }, pull_requests: [{ number: 12 }] } }
          : { context: "repair-test", sha: f.pr().head.sha, state: "failure" }),
      });
    }
    f.onRepair(async () => {
      if (changed) return;
      const before = await f.runtime.inbox.get("acme/app", 12);
      if (!before?.lease) throw new Error("The provider must own an active claim before the evidence changes.");
      expect(f.passes).toHaveLength(1);
      changed = true;
      if (change === "base advance") {
        f.advanceBase("d".repeat(40));
        await f.runtime.inbox.ingest("base-advanced", "pull_request", {
          repository: { full_name: "acme/app" }, action: "edited", pull_request: f.pr(),
        });
      } else if (change === "failing status turns green") {
        await f.runtime.inbox.ingest("status-succeeded", "status", {
          repository: { full_name: "acme/app" }, context: "repair-test", sha: f.pr().head.sha, state: "success",
        });
      } else {
        await f.runtime.inbox.ingest("check-succeeded", "check_run", {
          repository: { full_name: "acme/app" }, action: "completed",
          check_run: { id: 2, name: change === "failing check turns green" ? "repair-test" : "test", head_sha: f.pr().head.sha,
          status: "completed", conclusion: "success", app: { id: 1 }, pull_requests: [{ number: 12 }] },
        });
      }
      expect((await f.runtime.inbox.get("acme/app", 12))?.generation).toBeGreaterThan(before.generation);
    });
    try {
      await f.reconcile();
      expect(changed).toBe(true);
      expect(operation === "commitRepair" ? f.commit : f.push).toHaveBeenCalledOnce();
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["commitRepair", "pushRepair"] as const)("fences %s when an existing review thread is reopened", async operation => {
    const f = await fixture(true);
    f.choose(operation, operation === "commitRepair" ? { message: "repair value", paths: ["source.ts"] } : {});
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => args.some(arg => arg.includes("reviewThreads"))
      ? { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
        nodes: [{ id: "PRRT_1", isResolved: true, comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } }],
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } } }), stderr: "" } : await command(args, request));
    let reopened = false;
    f.onAdmission(async () => {
      if (reopened) return;
      reopened = true;
      await f.runtime.inbox.ingest("thread-reopened", "pull_request_review_thread", {
        repository: { full_name: "acme/app" }, action: "unresolved", pull_request: f.pr(),
        thread: { node_id: "PRRT_1", comments: [] },
      });
    });
    try {
      await f.reconcile();
      expect(reopened).toBe(true);
      expect(f.commit).not.toHaveBeenCalled();
      expect(f.push).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("still fences merge authorization after same-head metadata changes", async () => {
    const f = await fixture(true);
    f.choose("requestAutoMerge");
    let edited = false;
    f.onAdmission(async () => {
      if (edited) return;
      edited = true;
      await f.runtime.inbox.ingest("metadata-edited", "pull_request", {
        repository: { full_name: "acme/app" }, action: "edited",
        pull_request: { ...f.pr(), body: "Updated merge requirements." },
      });
    });
    try {
      await f.reconcile();
      expect(edited).toBe(true);
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("enablePullRequestAutoMerge"))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["commitRepair", "pushRepair"] as const)("fences %s when the source branch is renamed on the same head", async operation => {
    const f = await fixture(true);
    f.choose(operation, operation === "commitRepair" ? { message: "repair value", paths: ["source.ts"] } : {});
    f.onAdmission(() => {});
    f.onRepair(async () => {
      await f.runtime.inbox.ingest("source-renamed", "pull_request", {
        repository: { full_name: "acme/app" }, action: "edited",
        pull_request: { ...f.pr(), head: { ...f.pr().head, ref: "renamed" } },
      });
    });
    try {
      await f.reconcile();
      expect(f.commit).not.toHaveBeenCalled();
      expect(f.push).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("renews a slow repair push against a validated same-head base advance", async () => {
    const f = await fixture(true, false, { allowOperationAfterAdmission: true });
    f.choose("pushRepair");
    let changed = false;
    f.onAdmission(async () => {
      if (changed) return;
      changed = true;
      await f.runtime.inbox.ingest("metadata-edited", "pull_request", {
        repository: { full_name: "acme/app" }, action: "edited",
        pull_request: { ...f.pr(), base: { ...f.pr().base, sha: "d".repeat(40) } },
      });
    });
    const timers = vi.spyOn(globalThis, "setInterval");
    const renew = vi.spyOn(f.runtime.inbox, "renew");
    const originalPush = f.push.getMockImplementation()!;
    f.push.mockImplementationOnce(async (...args) => {
      const renewal = timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      if (!renewal) throw new Error("Missing push renewal timer");
      renewal();
      await vi.waitFor(() => expect(renew).toHaveBeenCalledOnce());
      expect(await renew.mock.results[0]?.value).toBe(true);
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(renew.mock.calls[0]?.[0].generation).toBe(current.generation);
      return await originalPush(...args);
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
    } finally {
      timers.mockRestore();
      renew.mockRestore();
      await f.runtime.inbox.close();
    }
  });

  it("keeps an in-flight renewal alive after a push while the head webhook is pending", async () => {
    const f = await fixture(true, false, { allowOperationAfterAdmission: true });
    f.choose("pushRepair");
    const timers = vi.spyOn(globalThis, "setInterval");
    const getOriginal = f.runtime.inbox.get.bind(f.runtime.inbox);
    const get = vi.spyOn(f.runtime.inbox, "get");
    let release!: () => void, entered!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const renew = vi.spyOn(f.runtime.inbox, "renew");
    let completed = false;
    f.push.mockImplementationOnce(async (_target, options) => {
      get.mockImplementationOnce(async (...args) => { entered(); await blocked; return await getOriginal(...args); });
      const renewal = timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      if (!renewal) throw new Error("Missing push renewal timer");
      renewal();
      await started;
      await options?.afterPush?.("b".repeat(40));
      release();
      await vi.waitFor(() => {
        if (options?.signal?.aborted) throw options.signal.reason;
        expect(renew).toHaveBeenCalledOnce();
      });
      expect(await renew.mock.results[0]?.value).toBe(true);
      completed = true;
      return "b".repeat(40);
    });
    try {
      await f.reconcile();
      expect(completed).toBe(true);
    } finally { release?.(); timers.mockRestore(); get.mockRestore(); renew.mockRestore(); await f.runtime.inbox.close(); }
  });

  it.each([{ published: false, lateOwn: false, rollback: false }, { published: true, lateOwn: false, rollback: false }, { published: true, lateOwn: true, rollback: false }, { published: true, lateOwn: false, rollback: true }])("fences source pushes before synchronize, published=$published lateOwn=$lateOwn rollback=$rollback", async ({ published, lateOwn, rollback }) => {
    const f = await fixture();
    f.choose("pushRepair");
    f.onAdmission(() => {});
    const timers = vi.spyOn(globalThis, "setInterval");
    const renew = vi.spyOn(f.runtime.inbox, "renew");
    let rejected = false;
    const otherHead = rollback ? f.pr().head.sha : "c".repeat(40);
    f.push.mockImplementationOnce(async (_target, options) => {
      if (published) await options?.afterPush?.("b".repeat(40));
      await f.runtime.inbox.ingest("other-source-push", "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: otherHead,
      });
      expect((await f.runtime.inbox.get("acme/app", 12))?.sourcePushHead).toBe(otherHead);
      if (lateOwn) await f.runtime.inbox.ingest("delayed-own-source-push", "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: "b".repeat(40),
      });
      const renewal = timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      if (!renewal) throw new Error("Missing push renewal timer");
      renewal();
      await vi.waitFor(() => expect(options?.signal?.aborted).toBe(true));
      rejected = true;
      options?.signal?.throwIfAborted();
      return "b".repeat(40);
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(rejected).toBe(true));
      expect(renew).not.toHaveBeenCalled();
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.status).toBe("ready");
      expect(current.wait).toBeUndefined();
    } finally { timers.mockRestore(); renew.mockRestore(); await f.runtime.inbox.close(); }
  });

  it.each([ ["check", false], ["status", false], ["check", true], ["status", true] ] as const)("fences a failed %s for an owned push before synchronize, CI first=%s", async (evidence, ciFirst) => {
    const f = await fixture(false, false, { operationCount: 2, expectedOperationErrorAt: 1 });
    f.choose("pushRepair");
    const head = "b".repeat(40);
    f.push.mockImplementationOnce(async (_target, options) => {
      await options?.beforePush?.(head);
      if (!ciFirst) await f.runtime.inbox.ingest("early-push", "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: head,
      });
      if (evidence === "check") await f.runtime.inbox.ingest("early-failure", "check_run", {
        repository: { full_name: "acme/app" }, check_run: { id: 99, name: "new failure", head_sha: head, status: "completed", conclusion: "failure", pull_requests: [{ number: 12 }] },
      });
      else await f.runtime.inbox.ingest("early-failure", "status", {
        repository: { full_name: "acme/app" }, sha: head, context: "new failure", state: "failure",
      });
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(evidence === "check" ? current.checks["check_run:99"]?.conclusion : current.statuses["new failure"]?.state).toBe("failure");
      if (ciFirst) await f.runtime.inbox.ingest("late-push", "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: head,
      });
      f.advanceHead(head);
      await f.runtime.inbox.ingest("late-synchronize", "pull_request", {
        repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr(),
      });
      await expect(options?.afterPush?.(head)).rejects.toThrow("evidence changed");
      return head;
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.headSha).toBe(head);
    } finally { await f.runtime.inbox.close(); }
  });

  it("parks all verified repair pushes when retry admission closes", async () => {
    let accepting = true;
    const retryAt = Date.now() + 300_000;
    const admission = async () => ({ accepting, retryAt, accounting: "best-effort-retained-journal" as const, hostOnly: true,
      reason: "token-budget-hourly" as const, limits: resolveBabysitterAdmissionLimits(),
      state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" } });
    const f = await fixture(false, false, { sandbox: true, admission, operationCount: 2, providerRetryDelayMs: 1 });
    f.choose("pushRepair");
    let count = 0;
    f.push.mockImplementation(async (_target, options) => {
      const head = (++count === 1 ? "b" : "d").repeat(40);
      f.advanceHead(head);
      await options?.afterPush?.(head);
      await f.runtime.inbox.ingest(`owned-push-${count}`, "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: head,
      });
      return head;
    });
    const implementation = openSession.getMockImplementation()!;
    openSession.mockImplementation(async (...args: unknown[]) => {
      const runtime = await implementation(...args);
      const start = runtime.start;
      return { ...runtime, start: async (input: unknown) => {
        await start(input); accepting = false; throw agentDiagnostics.AGENT_R0726({ message: "429 Too Many Requests" });
      } };
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledTimes(2);
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.status).toBe("waiting");
      expect(current.wait?.headSha).toBe("d".repeat(40));
      expect(current.wait?.retryAt).toBe(retryAt);
      expect(current.lastResult).toContain("host admission");
      expect(openSession).toHaveBeenCalledOnce();
    } finally { await f.runtime.inbox.close(); }
  });

  it("keeps a declared check wait when check progress arrives during the pass", async () => {
    const head = "a".repeat(40);
    const f = await fixture(false, false, { options: { deferWhilePending: false }, result: { disposition: "park", text: "Waiting for the remaining job.",
      wait: { kind: "checks", headSha: head } } });
    const check = { id: 99, name: "package tests", head_sha: head, status: "queued", conclusion: null,
      app: { slug: "github-actions" }, pull_requests: [{ number: 12 }] };
    f.reportCheckRun(check);
    f.beforeResult(async () => {
      check.status = "in_progress";
      await f.runtime.inbox.ingest("check-progress-during-pass", "check_run", {
        repository: { full_name: "acme/app" }, action: "in_progress", check_run: check,
      });
    });
    try {
      await f.reconcile();
      expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "waiting",
        lastResult: "Waiting for the remaining job.", wait: { headSha: head, reason: "checks" } });
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("does not park an old check wait after an external push during the pass", async () => {
    const head = "a".repeat(40);
    const f = await fixture(false, false, { result: { disposition: "park", text: "Waiting for the old head.",
      wait: { kind: "checks", headSha: head } } });
    f.beforeResult(async () => {
      f.advanceHead("b".repeat(40));
      await f.runtime.inbox.ingest("external-push-during-pass", "pull_request", {
        repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr(),
      });
    });
    try {
      await f.reconcile();
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current?.pr?.head?.sha).toBe("b".repeat(40));
      expect(current?.wait).toBeUndefined();
      expect(current?.status).toBe("ready");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("records a verified thread resolution without a webhook, already resolved=%s", async alreadyResolved => {
    const head = "a".repeat(40);
    const f = await fixture(false, false, { result: { disposition: "park", text: "Reviewed this head.", reviewedHead: head,
      wait: { kind: "checks", headSha: head } } });
    f.choose("resolveReviewThread", { id: "PRRT_1", outcome: "fixed" });
    let resolved = alreadyResolved;
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const query = args.join(" ");
      if (query.includes("reviewThreads")) return { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
        nodes: [{ id: "PRRT_1", isResolved: resolved, comments: { nodes: [threadComment], pageInfo: { hasNextPage: false, endCursor: null } } }],
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } } }), stderr: "" };
      if (query.includes("node(id:") && !query.includes("ReviewThreadOutcomeComments")) return { stdout: JSON.stringify({ data: { node: { id: "PRRT_1", pullRequest: { id: "PR_12" }, isResolved: resolved } } }), stderr: "" };
      if (query.includes("resolveReviewThread(input:")) {
        resolved = true;
        return { stdout: JSON.stringify({ data: { resolveReviewThread: { thread: { id: "PRRT_1" } } } }), stderr: "" };
      }
      return await command(args, request);
    });
    try {
      await f.reconcile();
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current?.threads[0]?.isResolved).toBe(true);
      expect(current?.status).toBe("waiting");
      expect(current?.lastResult).toBe("Reviewed this head.");
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("keeps owned thread resolutions while fencing external reopens=%s", async reopen => {
    const f = await fixture(false, false, { activityBarrier: Promise.resolve(), operationCount: 2, operationInputs: [{ id: "PRRT_1", outcome: "fixed" }, { id: "PRRT_2", outcome: "fixed" }],
      ...(reopen ? { expectedOperationErrorAt: 1 } : {}) });
    f.choose("resolveReviewThread");
    const resolved = new Set<string>();
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const query = args.join(" ");
      if (query.includes("reviewThreads")) return { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: {
        nodes: ["PRRT_1", "PRRT_2"].map(id => ({ id, isResolved: resolved.has(id), comments: { nodes: [threadComment], pageInfo: { hasNextPage: false, endCursor: null } } })),
        pageInfo: { hasNextPage: false, endCursor: null },
      } } } } }), stderr: "" };
      if (query.includes("node(id:") && !query.includes("ReviewThreadOutcomeComments")) return { stdout: JSON.stringify({ data: { node: { id: args.find(arg => arg.startsWith("id="))!.slice(3), pullRequest: { id: "PR_12" }, isResolved: false } } }), stderr: "" };
      if (query.includes("/comments/501/replies")) {
        await f.runtime.inbox.ingest(`owned-answer-${resolved.size}`, "pull_request_review_comment", {
          repository: { full_name: "acme/app" }, action: "created", pull_request: f.pr(),
          comment: { id: 900 + resolved.size, body: args.find(arg => arg.startsWith("body="))!.slice(5), user: { login: "repair-bot", type: "Bot" } },
        });
      }
      if (query.includes("resolveReviewThread(input:")) {
        const id = args.find(arg => arg.startsWith("id="))!.slice(3);
        resolved.add(id);
        await f.runtime.inbox.ingest(`owned-resolve-${id}`, "pull_request_review_thread", {
          repository: { full_name: "acme/app" }, action: "resolved", pull_request: f.pr(), thread: { node_id: id, comments: [] },
        });
        if (reopen && id === "PRRT_1") await f.runtime.inbox.ingest("external-reopen", "pull_request_review_thread", {
          repository: { full_name: "acme/app" }, action: "unresolved", pull_request: f.pr(), thread: { node_id: id, comments: [] },
        });
        return { stdout: JSON.stringify({ data: { resolveReviewThread: { thread: { id } } } }), stderr: "" };
      }
      return await command(args, request);
    });
    try {
      await f.reconcile();
      expect([...resolved]).toEqual(reopen ? ["PRRT_1"] : ["PRRT_1", "PRRT_2"]);
    } finally { await f.runtime.inbox.close(); }
  });

  it("retains an accepted worker push before the local push command returns", async () => {
    const f = await fixture();
    f.choose("pushRepair");
    const head = "b".repeat(40);
    const timers = vi.spyOn(globalThis, "setInterval");
    const renew = vi.spyOn(f.runtime.inbox, "renew");
    let completed = false;
    f.push.mockImplementationOnce(async (_target, options) => {
      await options?.beforePush?.(head);
      f.advanceHead(head);
      await f.runtime.inbox.ingest("early-own-source-push", "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: head,
      });
      const renewal = timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      if (!renewal) throw new Error("Missing push renewal timer");
      renewal();
      await vi.waitFor(() => {
        options?.signal?.throwIfAborted();
        expect(renew).toHaveBeenCalledOnce();
      });
      expect(await renew.mock.results[0]?.value).toBe(true);
      await options?.afterPush?.(head);
      completed = true;
      return head;
    });
    try {
      await f.reconcile();
      expect(completed).toBe(true);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.headSha).toBe(head);
    } finally { timers.mockRestore(); renew.mockRestore(); await f.runtime.inbox.close(); }
  });

  it.each(["comment", "failed check"])("rechecks %s before publication after successive verified pushes", async feedback => {
    const f = await fixture(false, false, { operationCount: 3, expectedOperationErrorAt: 2 });
    f.choose("pushRepair");
    const first = "b".repeat(40), second = "d".repeat(40);
    f.push.mockImplementationOnce(async (_target, options) => {
      f.advanceHead(first);
      await options?.afterPush?.(first);
      await f.runtime.inbox.ingest("first-head-synchronized", "pull_request", {
        repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr(),
      });
      return first;
    });
    f.push.mockImplementationOnce(async (_target, options) => {
      f.advanceHead(second);
      await options?.afterPush?.(second);
      if (feedback === "comment") await f.runtime.inbox.ingest("new-requirement", "issue_comment", {
        repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
        comment: { id: 99, body: "Preserve the existing API contract.", user: { login: "reviewer" } },
      });
      else await f.runtime.inbox.ingest("new-failure", "check_run", {
        repository: { full_name: "acme/app" }, check_run: { id: 99, name: "new requirement", head_sha: first, status: "completed", conclusion: "failure", pull_requests: [{ number: 12 }] },
      });
      return second;
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledTimes(2);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.headSha).toBe(second);
    } finally { await f.runtime.inbox.close(); }
  });

  it("revalidates an equivalent generation arriving between renewal read and CAS", async () => {
    const f = await fixture(true, false, { allowOperationAfterAdmission: true });
    f.choose("pushRepair");
    const timers = vi.spyOn(globalThis, "setInterval");
    const originalRenew = f.runtime.inbox.renew.bind(f.runtime.inbox);
    const renew = vi.spyOn(f.runtime.inbox, "renew");
    renew.mockImplementationOnce(async (...args) => {
      await f.runtime.inbox.ingest("renewal-metadata-edited", "pull_request", {
        repository: { full_name: "acme/app" }, action: "edited",
        pull_request: { ...f.pr(), base: { ...f.pr().base, sha: "d".repeat(40) } },
      });
      return await originalRenew(...args);
    });
    const originalPush = f.push.getMockImplementation()!;
    let completed = false;
    f.push.mockImplementationOnce(async (...args) => {
      const renewal = timers.mock.calls.find(([, delay]) => delay === 30_000)?.[0];
      if (!renewal) throw new Error("Missing push renewal timer");
      renewal();
      await vi.waitFor(() => expect(renew).toHaveBeenCalledTimes(2));
      expect(await renew.mock.results[1]?.value).toBe(true);
      args[1]?.signal?.throwIfAborted();
      completed = true;
      return await originalPush(...args);
    });
    try {
      await f.reconcile();
      expect(completed).toBe(true);
    } finally {
      timers.mockRestore();
      renew.mockRestore();
      await f.runtime.inbox.close();
    }
  });

  it.each(["pushRepair", "requestAutoMerge"] as const)("fences %s when feedback advances the claimed generation during admission", async (operation) => {
    const f = await fixture(true);
    f.choose(operation);
    let generation: number | undefined;
    f.onAdmission(async () => {
      if (generation !== undefined) return;
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      generation = current.generation;
      await f.runtime.inbox.ingest("new-inline-feedback", "pull_request_review_comment", {
        repository: { full_name: "acme/app" },
        action: "created",
        pull_request: f.pr(),
        comment: { id: 99, body: "Fix this regression before merging.", user: { login: "reviewer", type: "User" } },
      });
      const updated = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(updated.generation).toBeGreaterThan(generation);
      expect(updated.lease).toBe(current.lease);
    });
    try {
      await f.reconcile();
      expect(generation).toBeDefined();
      expect(f.push).not.toHaveBeenCalled();
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("enablePullRequestAutoMerge"))).toBe(false);
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      expect(current.handled).toBeLessThan(current.generation);
      expect(current.status).toBe("ready");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["pushRepair", "requestAutoMerge"] as const)("fences %s after lease expiry without waiting for recovery", async (operation) => {
    const f = await fixture(true);
    f.choose(operation);
    f.onAdmission(async () => {
      const current = (await f.runtime.inbox.get("acme/app", 12))!;
      vi.spyOn(Date, "now").mockReturnValue(current.leaseUntil);
    });
    try {
      await f.reconcile();
      expect(f.push).not.toHaveBeenCalled();
      expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("enablePullRequestAutoMerge"))).toBe(false);
    } finally {
      vi.restoreAllMocks();
      await f.runtime.inbox.close();
    }
  });

  it.each([
    new DOMException("Checkout cancelled", "AbortError"),
    new RateLimitedError("rate limited", 429, ""),
    new Error("Checkout cleanup failed"),
  ])("parks a successful push after checkout failure: %s", async (error) => {
    const f = await fixture();
    f.choose("pushRepair");
    f.failCheckout(error);
    await f.reconcile();
    expect(f.push).toHaveBeenCalledOnce();
    const state = (await f.runtime.inbox.get("acme/app", 12))!;
    expect(state.status).toBe("waiting");
    expect(state.handled).toBe(state.generation);
    expect(state.attempts).toBe(0);
    expect(state.wait?.headSha).toBe("b".repeat(40));
    expect(f.events).toHaveBeenCalledWith("babysitter.owner.finished", expect.objectContaining({ outcome: "waiting", pushed_head: f.pr().head.sha }));
    await f.runtime.inbox.ingest("head-pushed", "pull_request", {
      repository: { full_name: "acme/app" },
      action: "synchronize",
      pull_request: f.pr(),
    });
    expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("waiting");
  });

  it("bounds repeated checkout failures on the same head", async () => {
    const f = await fixture();
    f.failCheckout(new Error("Checkout cleanup failed"));
    const now = vi.spyOn(Date, "now");
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        f.errors.mockClear();
        if (attempt > 1) await f.runtime.inbox.ingest(`retry-${attempt}`, "issue_comment", {
          repository: { full_name: "acme/app" }, action: "created", issue: { number: 12, pull_request: {} },
          comment: { id: 800 + attempt, body: "Retry the repair", user: { login: "developer" } },
        });
        await f.reconcile();
        const state = (await f.runtime.inbox.get("acme/app", 12))!;
        expect(state.progressBudget?.count).toBe(attempt);
        if (attempt < 3) {
          expect(state.status).toBe("ready");
          now.mockReturnValue(state.nextAt + 1);
        } else {
          expect(state.status).toBe("waiting");
          expect(state.progressBudget?.exhausted).toBe(true);
        }
      }
      expect(f.push).not.toHaveBeenCalled();
      expect(await f.runtime.inbox.claim(1)).toHaveLength(0);
    } finally {
      now.mockRestore();
      await f.runtime.inbox.close();
    }
  });


  it("pushes the committed remote Sandbox HEAD and keeps only the host checkout", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-babysitter-remote-"));
    roots.push(root);
    const workspaces = createPullRequestWorkspaces({ root, minFreePercent: 0 });
    const f = await fixture(false, false, { sandbox: true, remoteSandbox: true, workspaces });
    f.choose("pushRepair");
    await f.reconcile();
    expect(f.push).toHaveBeenCalledOnce();
    expect(await workspaces.sweep(async () => "open")).toMatchObject({ kept: 1, removed: [] });
    const next = await workspaces.acquire("acme/app", 12);
    expect(next.existed).toBe(false);
    expect(next.previous?.ok).toBe(false);
    await next.release();
    await f.runtime.inbox.close();
  });

  it("commits uncommitted remote Sandbox edits through the protected host repair index", async () => {
    const f = await fixture(false, false, { sandbox: true, remoteSandbox: true });
    f.choose("commitRepair", { message: "Repair source", paths: ["source.ts"] });
    await f.reconcile();
    expect(f.commit).toHaveBeenCalledOnce();
    const committed = await promisify(execFile)("git", ["-C", f.checkout, "show", "HEAD:source.ts"]);
    expect(committed.stdout).toBe("export const value = 2\n");
  });

  it.each([false, true])("prepares the live target branch when the PR base snapshot is stale (Sandbox: %s)", async sandbox => {
    const baseBranchHead = "e".repeat(40);
    const f = await fixture(false, false, { sandbox, mergeableState: "dirty", baseBranchHead });
    try {
      await f.reconcile();
      expect(f.pr().base.sha).not.toBe(baseBranchHead);
      expect(f.passes).toHaveLength(1);
      expect(prepareGitHubRepairBase).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ expectedHead: f.pr().head.sha, base: baseBranchHead, fetch: { url: "https://github.com/acme/app.git", env: expect.objectContaining({ GH_TOKEN: "host-secret" }) } }));
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("logs host-resolved conflicts and names them in the prompt (Sandbox: %s)", async sandbox => {
    const f = await fixture(false, false, { sandbox, mergeableState: "dirty" });
    vi.mocked(prepareGitHubRepairBase).mockImplementationOnce(async () => ({
      conflicted: ["package.json", "pnpm-lock.yaml", "src/a.ts"],
      resolved: [{ path: "package.json", rule: "package-json" }, { path: "pnpm-lock.yaml", rule: "pnpm-lockfile" }],
      remaining: ["src/a.ts"],
    }));
    try {
      await f.reconcile();
      expect(f.events).toHaveBeenCalledWith("babysitter.conflict.prepared", expect.objectContaining({
        head_sha: f.pr().head.sha, conflicted: 3, resolved: 2, remaining: 1,
        resolved_files: ["package.json (package-json)", "pnpm-lock.yaml (pnpm-lockfile)"], remaining_files: ["src/a.ts"],
      }));
      expect(f.passes[0]!.prompt).toContain("<host-resolved-conflicts>\nThe host resolved and staged these merge conflicts mechanically. Review them instead of redoing them:\n- package.json (package-json)\n- pnpm-lock.yaml (pnpm-lockfile)\nStill conflicted: src/a.ts.");
    } finally { await f.runtime.inbox.close(); }
  });

  describe("host-resolved conflicts", () => {
    const resolvedMerge = { conflicted: ["docs/guide.md", "package.json"], resolved: [{ path: "docs/guide.md", rule: "markdown-union" as const }, { path: "package.json", rule: "package-json" as const }], remaining: [] };
    async function conflictOnly(preset: Parameters<typeof fixture>[2] = {}) {
      const f = await fixture(false, false, { mergeableState: "dirty", gitWorkspace: true, ...preset, options: { noFindingsReviews: ["Fix value"], dailyPushBudget: 2, ...preset.options } });
      vi.mocked(prepareGitHubRepairBase).mockResolvedValue(resolvedMerge);
      const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockImplementation(async directory => {
        await writeFile(join(directory, ".git", "vitehub-install.json"), JSON.stringify({ status: "installed" }));
      });
      const current = vi.spyOn(githubInstalls, "hasCurrentGitHubDependencies").mockResolvedValue(true);
      const verify = vi.spyOn(githubInstalls, "assertGitHubDependenciesCurrent").mockResolvedValue();
      const restore = () => { install.mockRestore(); current.mockRestore(); verify.mockRestore(); vi.mocked(prepareGitHubRepairBase).mockReset(); };
      return { ...f, install, verify, restore };
    }

    it.each([true, false])("pushes the merge without a model pass or daily pass (model admission open: %s)", async accepting => {
      const admission = async () => ({ accepting, accounting: "best-effort-retained-journal" as const, hostOnly: true, reason: "token-budget-hourly" as const, limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" } });
      const f = await conflictOnly({ admission });
      let pushed = "";
      let cancelled = false;
      f.commit.mockImplementationOnce(async directory => {
        const git = (...args: string[]) => promisify(execFile)("git", ["-C", directory, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args]);
        await git("commit", "--allow-empty", "--quiet", "-m", "Merge main into fix");
        pushed = (await git("rev-parse", "HEAD")).stdout.trim();
        return pushed;
      });
      f.push.mockImplementationOnce(async (_target, options) => {
        await options?.beforePush?.(pushed);
        f.advanceHead(pushed);
        await options?.afterPush?.(pushed);
        await f.runtime.inbox.ingest("own-merge-synchronize", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
        await new Promise(resolve => setTimeout(resolve, 2500));
        cancelled = options?.signal?.aborted === true;
        return pushed;
      });
      try {
        await f.reconcile();
        expect(openSession).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(0);
        expect(prepareGitHubRepairBase).toHaveBeenCalledOnce();
        const [directory] = f.prepare.mock.calls[0]!;
        expect(f.prepare.mock.calls[0]![1]).toEqual({ complete: true });
        expect(f.commit).toHaveBeenCalledExactlyOnceWith(directory, { message: "Merge main into fix", paths: ["docs/guide.md", "package.json"] }, { verifyDependencies: true });
        expect(f.verify).toHaveBeenCalled();
        expect(f.push).toHaveBeenCalledOnce();
        expect(cancelled).toBe(false);
        expect(f.events).toHaveBeenCalledWith("babysitter.conflict.host_pushed", expect.objectContaining({
          head_sha: "a".repeat(40), pushed_head: pushed, resolved_files: ["docs/guide.md (markdown-union)", "package.json (package-json)"],
        }));
        const current = (await f.runtime.inbox.get("acme/app", 12))!;
        expect(current).toMatchObject({ status: "waiting", lease: null, wait: { headSha: pushed } });
        expect(current.lastResult).toContain("without a model pass");
        expect(current.dailyPassBudget?.passes ?? []).toEqual([]);
        expect(await f.runtime.inbox.meta("repair-pushes:acme/app#12")).toHaveLength(1);
        expect(current.progressBudget?.count ?? 0).toBe(0);
        expect(await f.runtime.inbox.meta("review-assessment:acme/app#12")).toBeUndefined();
        await expect(readFile(join(directory as string, ".git", "vitehub-install.json"))).rejects.toThrow();
      } finally { f.restore(); await f.runtime.inbox.close(); }
    }, 15_000);

    it("starts no conflict preparation while sampled memory admits no worker", async () => {
      const hostCapacity = vi.fn(async () => ({ concurrency: 0, reason: "resource pressure (cpu=0.02, memory=0.31)" }));
      const f = await conflictOnly({ hostCapacity });
      try {
        await f.reconcile();
        expect(hostCapacity).toHaveBeenCalledWith(expect.objectContaining({ active: 0 }));
        expect(f.prepare).not.toHaveBeenCalled();
        expect(prepareGitHubRepairBase).not.toHaveBeenCalled();
        expect(f.install).not.toHaveBeenCalled();
        expect(f.push).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(0);
        const current = (await f.runtime.inbox.get("acme/app", 12))!;
        expect(current).toMatchObject({ status: "waiting", lease: null });
        expect(current.wait?.retryAt).toBeGreaterThan(Date.now());
        expect(current.lastResult).toContain("resource pressure (cpu=0.02, memory=0.31)");
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("places the model fallback only after the host push is ruled out", async () => {
      const release = vi.fn();
      const place = vi.fn(async () => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, release }));
      const f = await conflictOnly({ placement: { place } });
      vi.mocked(prepareGitHubRepairBase).mockResolvedValue({ ...resolvedMerge, conflicted: [...resolvedMerge.conflicted, "src/a.ts"], remaining: ["src/a.ts"] });
      try {
        await f.reconcile();
        expect(place).toHaveBeenCalledOnce();
        expect(f.install).not.toHaveBeenCalled();
        expect(vi.mocked(prepareGitHubRepairBase).mock.invocationCallOrder[0]).toBeLessThan(place.mock.invocationCallOrder[0]!);
        expect(vi.mocked(prepareGitHubRepairBase).mock.calls.at(-1)?.[0]).toBe(f.checkout);
        expect(sandboxDefinitions).toHaveBeenCalled();
        expect(f.passes).toHaveLength(1);
        expect(release).toHaveBeenCalledOnce();
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("waits for placement capacity when the model fallback finds none", async () => {
      const place = vi.fn(() => { throw new BabysitterPlacementCapacityError("All hosts are full.", 45_000); });
      const f = await conflictOnly({ placement: { place } });
      vi.mocked(prepareGitHubRepairBase).mockResolvedValue({ ...resolvedMerge, conflicted: [...resolvedMerge.conflicted, "src/a.ts"], remaining: ["src/a.ts"] });
      try {
        await f.reconcile();
        expect(place).toHaveBeenCalledOnce();
        expect(f.passes).toHaveLength(0);
        expect((await f.runtime.inbox.get("acme/app", 12))?.wait).toMatchObject({ kind: "external", reasonCode: "placement-capacity" });
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("lets placement admit a conflict that needs the model while this host's memory admits none", async () => {
      const release = vi.fn();
      const place = vi.fn(async () => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, release }));
      const hostCapacity = vi.fn(async () => ({ concurrency: 0, reason: "waiting for capacity (0 B memory headroom)" }));
      const f = await conflictOnly({ placement: { place }, hostCapacity, options: { noFindingsReviews: [] } });
      try {
        await f.reconcile();
        expect(hostCapacity).not.toHaveBeenCalled();
        expect(place).toHaveBeenCalledOnce();
        expect(f.passes).toHaveLength(1);
        expect(f.events).not.toHaveBeenCalledWith("babysitter.conflict.capacity_waiting", expect.anything());
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("keeps host admission for a conflict that an install defect keeps off placement", async () => {
      const place = vi.fn(async () => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, release: vi.fn() }));
      const hostCapacity = vi.fn(async () => ({ concurrency: 0, reason: "waiting for capacity (0 B memory headroom)" }));
      const f = await conflictOnly({ placement: { place }, hostCapacity, options: { noFindingsReviews: [] } });
      await f.runtime.inbox.setMeta("install-defect:acme/app#12", { head: "a".repeat(40), error: "ERR_PNPM_OUTDATED_LOCKFILE" });
      try {
        await f.reconcile();
        expect(hostCapacity).toHaveBeenCalledOnce();
        expect(place).not.toHaveBeenCalled();
        expect(f.install).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(0);
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("pushes a host-resolved merge without asking placement", async () => {
      const place = vi.fn(async () => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, release: vi.fn() }));
      const f = await conflictOnly({ placement: { place }, hostCapacity: async () => ({ concurrency: 1 }) });
      try {
        await f.reconcile();
        expect(place).not.toHaveBeenCalled();
        expect(f.push).toHaveBeenCalledOnce();
        expect(f.passes).toHaveLength(0);
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("leaves the conflict queued when host pressure closes admission", async () => {
      const admission = async () => ({ accepting: false, accounting: "best-effort-retained-journal" as const, hostOnly: true, reason: "memory-pressure", limits: resolveBabysitterAdmissionLimits(), state: { windows: babysitterBudgetWindows(Date.now()), tmpDir: "/tmp" } });
      const f = await conflictOnly({ admission });
      try {
        await f.reconcile();
        expect(f.prepare).not.toHaveBeenCalled();
        expect(f.push).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(0);
        expect(f.events).toHaveBeenCalledWith("babysitter.conflict.host_push_skipped", expect.objectContaining({ blockers: ["host-admission"] }));
        expect((await f.runtime.inbox.get("acme/app", 12))).toMatchObject({ status: "ready", lease: null });
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("hands a merge with remaining conflicts to the model in the prepared tree", async () => {
      const f = await conflictOnly();
      vi.mocked(prepareGitHubRepairBase).mockResolvedValue({ ...resolvedMerge, conflicted: [...resolvedMerge.conflicted, "src/a.ts"], remaining: ["src/a.ts"] });
      try {
        await f.reconcile();
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(1);
        expect(f.passes[0]!.prompt).toContain("Still conflicted: src/a.ts.");
        expect(prepareGitHubRepairBase).toHaveBeenCalledOnce();
        expect(f.install).toHaveBeenCalledOnce();
        expect(f.cwds[0]).toBe(f.prepare.mock.calls[0]![0]);
        expect(f.events).toHaveBeenCalledWith("babysitter.conflict.host_push_skipped", expect.objectContaining({ reason: "conflicts-remain" }));
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("hands a fully resolved merge to the model while other work is pending", async () => {
      const f = await conflictOnly({ options: { noFindingsReviews: [] } });
      try {
        await f.reconcile();
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.push).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(1);
        expect(f.passes[0]!.prompt).toContain("No conflicted file remains; review the merge, validate it and pass these paths to commitRepair.");
        expect(f.events).toHaveBeenCalledWith("babysitter.conflict.host_push_skipped", expect.objectContaining({ reason: "model-work", blockers: ["feedback"] }));
        expect((await f.runtime.inbox.get("acme/app", 12))!.dailyPassBudget?.passes).toHaveLength(1);
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("hands the merge to the model when dependency verification fails", async () => {
      const f = await conflictOnly();
      f.verify.mockRejectedValueOnce(new Error("Dependency inputs changed since the install."));
      try {
        await f.reconcile();
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.push).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(1);
        expect(prepareGitHubRepairBase).toHaveBeenCalledOnce();
        expect(f.events).toHaveBeenCalledWith("babysitter.conflict.host_push_skipped", expect.objectContaining({ reason: "commit: Dependency inputs changed since the install." }));
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("retries the claim when the push is refused", async () => {
      const f = await conflictOnly();
      f.push.mockRejectedValueOnce(new Error("! [rejected] fix -> fix (stale info)"));
      try {
        await f.reconcile("babysitter.owner.failed");
        expect(f.passes).toHaveLength(0);
        const current = (await f.runtime.inbox.get("acme/app", 12))!;
        expect(current).toMatchObject({ status: "ready", lease: null });
        expect(current.wait?.headSha).toBeUndefined();
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("retries the claim when another push takes the lease before the host push", async () => {
      const f = await conflictOnly();
      f.commit.mockImplementationOnce(async () => {
        f.advanceHead("e".repeat(40));
        await f.runtime.inbox.ingest("external-push", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
        return "a".repeat(40);
      });
      try {
        await f.reconcile();
        expect(f.push).not.toHaveBeenCalled();
        expect(f.passes).toHaveLength(0);
        expect((await f.runtime.inbox.get("acme/app", 12))).toMatchObject({ status: "ready", lease: null });
      } finally { f.restore(); await f.runtime.inbox.close(); }
    });

    it("admits one conflict preparation when two overlapping samples allow one", async () => {
      let release!: () => void;
      const barrier = new Promise<void>(resolve => { release = resolve; });
      const hostCapacity = vi.fn(async () => { await barrier; return { concurrency: 1 }; });
      const f = await conflictOnly({ concurrency: 2, hostCapacity });
      let finish!: () => void;
      const held = new Promise<void>(resolve => { finish = resolve; });
      vi.mocked(prepareGitHubRepairBase).mockImplementation(async () => { await held; return { conflicted: ["src/a.ts"], resolved: [], remaining: ["src/a.ts"] }; });
      const tracked: Promise<unknown>[] = [];
      const reconcile = () => f.runtime.reconcile("test", { track: (work: Promise<unknown>) => { tracked.push(work); } } as Parameters<typeof f.runtime.reconcile>[1]);
      try {
        await f.openPullRequest(13, "dirty");
        await reconcile();
        await vi.waitFor(() => expect(hostCapacity).toHaveBeenCalledTimes(2), { timeout: 30_000 });
        release();
        await vi.waitFor(() => expect(f.events).toHaveBeenCalledWith("babysitter.conflict.capacity_waiting", expect.anything()), { timeout: 30_000 });
        await vi.waitFor(() => expect(prepareGitHubRepairBase).toHaveBeenCalled(), { timeout: 30_000 });
        expect(prepareGitHubRepairBase).toHaveBeenCalledOnce();
      } finally {
        release(); finish();
        while (tracked.length) await Promise.all(tracked.splice(0));
        f.restore(); await f.runtime.inbox.close();
      }
    }, 60_000);

    it("samples host capacity without the passes that still wait for a worker slot", async () => {
      let workerOpen = false;
      const sample = vi.fn(() => ({ concurrency: workerOpen ? 1 : 0 }));
      const hostCapacity = vi.fn(async () => ({ concurrency: 1 }));
      const f = await conflictOnly({ mergeableState: "clean", concurrency: 2, hostCapacity, options: { noFindingsReviews: [] },
        workerCapacity: { concurrency: 1, queue: { maxPending: 2, timeout: 60_000 }, adaptive: { sample, intervalMs: 100 } } });
      const tracked: Promise<unknown>[] = [];
      const reconcile = () => f.runtime.reconcile("test", { track: (work: Promise<unknown>) => { tracked.push(work); } } as Parameters<typeof f.runtime.reconcile>[1]);
      try {
        await reconcile();
        await vi.waitFor(() => expect(sample).toHaveBeenCalled(), { timeout: 30_000 });
        await f.openPullRequest(13, "dirty");
        await reconcile();
        await vi.waitFor(() => expect(prepareGitHubRepairBase).toHaveBeenCalledOnce(), { timeout: 30_000 });
        expect(hostCapacity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ active: 0 }));
        expect(f.events).not.toHaveBeenCalledWith("babysitter.conflict.capacity_waiting", expect.anything());
      } finally {
        workerOpen = true;
        while (tracked.length) await Promise.all(tracked.splice(0));
        f.restore(); await f.runtime.inbox.close();
      }
    }, 60_000);

    it.each(["completes", "fails", "is cancelled"] as const)("counts a pass in host capacity while its provider runs until it %s", async ending => {
      const hostCapacity = vi.fn(async () => ({ concurrency: 1 }));
      const f = await conflictOnly({ mergeableState: "clean", concurrency: 2, hostCapacity, options: { noFindingsReviews: [] }, providerRetryDelayMs: 1 });
      const tracked: Promise<unknown>[] = [];
      const reconcile = () => f.runtime.reconcile("test", { track: (work: Promise<unknown>) => { tracked.push(work); } } as Parameters<typeof f.runtime.reconcile>[1]);
      let started!: () => void;
      const running = new Promise<void>(resolve => { started = resolve; });
      let finish!: () => void;
      const finished = new Promise<void>(resolve => { finish = resolve; });
      f.beforeResult(async () => {
        started();
        await finished;
        if (ending === "fails") throw new Error("Provider crashed.");
      });
      const close = (key: string) => f.runtime.inbox.ingest(key, "pull_request", { repository: { full_name: "acme/app" }, action: "closed", pull_request: { ...f.pr(), state: "closed" } });
      try {
        await reconcile();
        await running;
        await f.openPullRequest(13, "dirty");
        await reconcile();
        await vi.waitFor(() => expect(hostCapacity).toHaveBeenCalledOnce(), { timeout: 30_000 });
        expect(hostCapacity).toHaveBeenLastCalledWith(expect.objectContaining({ active: 1 }));
        if (ending === "is cancelled") await close("close-12");
        else finish();
        while (tracked.length) await Promise.all(tracked.splice(0));
        if (ending !== "is cancelled") await close("close-12");
        await f.openPullRequest(14, "dirty");
        await reconcile();
        await vi.waitFor(() => expect(hostCapacity).toHaveBeenCalledTimes(2), { timeout: 30_000 });
        expect(hostCapacity).toHaveBeenLastCalledWith(expect.objectContaining({ active: 0 }));
      } finally {
        finish();
        while (tracked.length) await Promise.all(tracked.splice(0));
        f.restore(); await f.runtime.inbox.close();
      }
    }, 60_000);
  });

  it("denies CI reads after the repair pass loses its lease", async () => {
    const f = await fixture(false, false, { mergeableState: "dirty", expectedOperationErrorAt: 0 });
    f.choose("readBaseCheckEvidence");
    f.onRepair(() => { vi.spyOn(f.runtime.inbox, "claimState").mockResolvedValueOnce(undefined); });
    try {
      await f.reconcile();
      expect(JSON.stringify(f.operationResults[0])).toContain("Pull request lease lost");
    } finally { await f.runtime.inbox.close(); }
  });

  it("passes the requested log range through the repair tool", async () => {
    const f = await fixture(false, false);
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/"))?.split("?")[0];
      if (path === "repos/acme/app/actions/runs/42")
        return { stdout: JSON.stringify({ id: 42, name: "CI", status: "completed", conclusion: "failure", head_sha: f.pr().head.sha, repository: { full_name: "acme/app" }, pull_requests: [] }), stderr: "" };
      if (path === "repos/acme/app/actions/runs/42/jobs")
        return { stdout: JSON.stringify({ total_count: 1, jobs: [{ id: 7, name: "test", status: "completed", conclusion: "failure" }] }), stderr: "" };
      if (path === "repos/acme/app/actions/jobs/7/logs")
        return { stdout: ["setup", "selected line", "cleanup"].join("\n"), stderr: "" };
      return await command(args, request);
    });
    f.choose("readCheckLogs", { runId: 42, startLine: 3, endLine: 3 });
    try {
      await f.reconcile();
      const result = JSON.stringify(f.operationResults[0]);
      expect(result).toContain("selected line");
      expect(result).not.toContain("cleanup");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([
    [false, "readBaseCheckEvidence"], [true, "readBaseCheckEvidence"],
    [false, "readBaseCheckLogs"], [true, "readBaseCheckLogs"],
  ] as const)("pins %s conflict repair CI tools to the prepared live base through %s", async (sandbox, operation) => {
    const liveBase = "e".repeat(40);
    const f = await fixture(false, false, { sandbox, mergeableState: "dirty", baseBranchHead: liveBase });
    const staleBase = f.pr().base.sha;
    vi.mocked(prepareGitHubRepairBase).mockImplementationOnce(async () => { f.advanceBase(liveBase); });
    const command = f.command.getMockImplementation()!;
    f.command.mockImplementation(async (args, request) => {
      const path = args.find(arg => arg.startsWith("repos/"));
      const url = path ? new URL(path, "https://api.github.test/") : undefined;
      if (url?.pathname === `/repos/acme/app/commits/${liveBase}/check-runs` || url?.pathname === `/repos/acme/app/commits/${liveBase}/status`)
        return { stdout: "", stderr: "" };
      if (url?.pathname === "/repos/acme/app/actions/runs" && url.searchParams.get("head_sha") === liveBase)
        return { stdout: JSON.stringify({ total_count: 0, workflow_runs: [] }), stderr: "" };
      if (url?.pathname === "/repos/acme/app/actions/runs/42")
        return { stdout: JSON.stringify({ id: 42, name: "CI", status: "completed", conclusion: "failure", head_sha: liveBase, head_branch: "main", html_url: "https://github.com/acme/app/actions/runs/42", run_attempt: 1, repository: { full_name: "acme/app" } }), stderr: "" };
      return await command(args, request);
    });
    const snapshots = vi.spyOn(f.runtime.inbox, "get");
    f.onRepair(() => { snapshots.mockClear(); });
    f.beforeResult(() => { expect(snapshots).not.toHaveBeenCalled(); });
    f.choose(operation, operation === "readBaseCheckLogs" ? { runId: 42 } : {});
    try {
      await f.reconcile();
      expect(staleBase).not.toBe(liveBase);
      expect(f.passes).toHaveLength(1);
      expect(f.command.mock.calls.some(([args]) => args.some(arg => operation === "readBaseCheckEvidence"
        ? arg.includes(`/commits/${liveBase}/check-runs`)
        : arg === "repos/acme/app/actions/runs/42"))).toBe(true);
      expect(f.command.mock.calls.some(([args]) => args.some(arg => arg.includes(`/commits/${staleBase}/`)))).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each(["commitRepair", "pushRepair"] as const)("rejects %s when the live base moves but the PR snapshot stays stale", async operation => {
    const settings = { mergeableState: "dirty", baseBranchHead: "e".repeat(40) };
    const f = await fixture(false, false, settings);
    const staleBase = f.pr().base.sha;
    f.choose(operation, operation === "commitRepair" ? { message: "resolve base conflict", paths: ["source.ts"] } : {});
    f.onAdmission(() => { settings.baseBranchHead = "f".repeat(40); });
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(f.pr().base.sha).toBe(staleBase);
      expect(f.commit).not.toHaveBeenCalled();
      expect(f.push).not.toHaveBeenCalled();
      expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("ready");
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("retains the publication chain while synchronize webhooks lag, first observed=%s", async observed => {
    const f = await fixture(false, false, { operationCount: 2 });
    f.choose("pushRepair");
    const first = "b".repeat(40), second = "d".repeat(40);
    const originalPush = f.push.getMockImplementation()!;
    let completed = false;
    f.push.mockImplementationOnce(async (_target, options) => {
      await originalPush(_target, options);
      await options?.afterPush?.(first);
      await f.runtime.inbox.ingest("first-repair-push", "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: first,
      });
      if (observed) await f.runtime.inbox.ingest("first-repair-synchronize", "pull_request", {
        repository: { full_name: "acme/app" }, action: "synchronize",
        pull_request: { ...f.pr(), head: { ...f.pr().head, sha: first } },
      });
      return first;
    });
    f.push.mockImplementationOnce(async (_target, options) => {
      await options?.afterPush?.(second);
      await f.runtime.inbox.ingest("second-repair-push", "push", {
        repository: { full_name: "acme/app" }, ref: `refs/heads/${f.pr().head.ref}`, after: second,
      });
      options?.signal?.throwIfAborted();
      completed = true;
      return second;
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledTimes(2);
      expect(completed).toBe(true);
      expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.headSha).toBe(second);
    } finally { await f.runtime.inbox.close(); }
  });

  it("records repair publication when the live base advances after the remote push", async () => {
    const settings = { mergeableState: "dirty", baseBranchHead: "e".repeat(40) };
    const f = await fixture(false, false, settings);
    f.choose("pushRepair");
    const originalPush = f.push.getMockImplementation()!;
    f.push.mockImplementationOnce(async (...args) => {
      await args[1]?.beforePush?.();
      const head = await originalPush(...args);
      settings.baseBranchHead = "f".repeat(40);
      if (args[1]?.afterPush) await args[1].afterPush(head);
      else await args[1]?.beforePush?.();
      return head;
    });
    try {
      await f.reconcile();
      const stored = await f.runtime.inbox.get("acme/app", 12);
      expect(f.push).toHaveBeenCalledOnce();
      expect(stored?.status).toBe("waiting");
      expect(stored?.wait?.headSha).toBe("b".repeat(40));
    } finally { await f.runtime.inbox.close(); }
  });

  it("rejects a live base move at the push boundary before mutating the remote", async () => {
    const settings = { mergeableState: "dirty", baseBranchHead: "e".repeat(40) };
    const f = await fixture(false, false, settings);
    f.choose("pushRepair");
    const originalPush = f.push.getMockImplementation()!;
    let remoteMutated = false;
    f.push.mockImplementationOnce(async (...args) => {
      settings.baseBranchHead = "f".repeat(40);
      await args[1]?.beforePush?.();
      remoteMutated = true;
      return await originalPush(...args);
    });
    try {
      await f.reconcile();
      expect(f.push).toHaveBeenCalledOnce();
      expect(remoteMutated).toBe(false);
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([false, true])("keeps direct merges available with no worker slots (local paused: %s)", async paused => {
    const place = vi.fn(() => ({ release() {} }));
    const f = await fixture(false, false, { merge: "direct", localPaused: () => paused, placement: { place, admitted: () => 0 } });
    try {
      await f.reconcile();
      expect(merged(f)).toBe(true);
      expect(place).not.toHaveBeenCalled();
      expect(openSession).not.toHaveBeenCalled();
    } finally { await f.runtime.inbox.close(); }
  });

  it("defers local work under webhook pressure without consuming a pass and resumes after relief", async () => {
    let paused = true;
    const f = await fixture(false, false, { localPaused: () => paused });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue(undefined);
    try {
      await f.reconcile();
      expect(f.passes).toHaveLength(0);
      expect(install).not.toHaveBeenCalled();
      const pr = await f.runtime.inbox.get("acme/app", 12);
      expect(pr).toMatchObject({ status: "ready", lease: null });
      expect(pr?.dailyPassBudget?.passes ?? []).toEqual([]);
      paused = false;
      await f.reconcile();
      expect(f.passes).toHaveLength(1);
      expect(install).toHaveBeenCalledOnce();
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("rechecks webhook pressure during checkout and releases a local placement without installing", async () => {
    let paused = false;
    const release = vi.fn();
    const f = await fixture(false, false, { localPaused: () => paused, placement: { place: () => ({ release }) } });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue(undefined);
    f.onCheckout(() => { paused = true; });
    try {
      await f.reconcile();
      expect(release).toHaveBeenCalledOnce();
      expect(f.passes).toHaveLength(0);
      expect(install).not.toHaveBeenCalled();
      expect(await f.runtime.inbox.get("acme/app", 12)).toMatchObject({ status: "waiting", lease: null, wait: { reasonCode: "placement-capacity" } });
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("returns the reserved pass when webhook pressure starts while reporting the first local dispatch", async () => {
    let paused = false;
    const f = await fixture(false, false, {
      verifyHostIdentity: true, localPaused: () => paused, options: { status: { comment: false, checkRun: true } },
    });
    const reportRunning = f.runtime.inbox.reportRunning.bind(f.runtime.inbox);
    const report = vi.spyOn(f.runtime.inbox, "reportRunning").mockImplementationOnce(async claim => {
      await reportRunning(claim);
      paused = true;
    });
    try {
      await f.reconcile();
      expect(report).toHaveBeenCalledOnce();
      expect(openSession).not.toHaveBeenCalled();
      const pr = await f.runtime.inbox.get("acme/app", 12);
      expect(pr).toMatchObject({ status: "waiting", lease: null, wait: { reasonCode: "placement-capacity" } });
      expect(pr?.dailyPassBudget?.passes).toEqual([]);
      expect(pr?.progressBudget?.count ?? 0).toBe(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.daily_pass_budget.released", expect.anything());
    } finally { report.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("returns the reserved pass when webhook pressure starts in the first local install queue", async () => {
    let paused = false;
    const f = await fixture(false, false, { localPaused: () => paused, options: { install: { concurrency: 1 } } });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockImplementationOnce(async (_cwd, signal, _run, options) => {
      const slots = options!.slots!;
      const release = await slots.acquire(signal);
      const queued = slots.acquire(signal);
      paused = true;
      release();
      const free = await queued;
      free();
    });
    try {
      await f.reconcile();
      expect(install).toHaveBeenCalledOnce();
      expect(openSession).not.toHaveBeenCalled();
      const pr = await f.runtime.inbox.get("acme/app", 12);
      expect(pr).toMatchObject({ status: "waiting", lease: null, wait: { reasonCode: "placement-capacity" } });
      expect(pr?.dailyPassBudget?.passes).toEqual([]);
      expect(pr?.progressBudget?.count ?? 0).toBe(0);
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("keeps the original pass budget entry when webhook pressure starts during a provider retry", async () => {
    let paused = false;
    const f = await fixture(false, false, { localPaused: () => paused, providerRetryDelayMs: 1 });
    const provider = openSession.getMockImplementation()!;
    openSession.mockImplementationOnce(async (...args: unknown[]) => {
      const session = await provider(...args);
      paused = true;
      return { ...session, start: async () => quotaTurn("429 Too Many Requests") };
    });
    try {
      await f.reconcile();
      expect(openSession).toHaveBeenCalledTimes(2);
      expect(f.passes).toHaveLength(1);
      expect((await f.runtime.inbox.get("acme/app", 12))?.dailyPassBudget?.passes).toHaveLength(1);
    } finally { await f.runtime.inbox.close(); }
  });

  it("sends new passes to healthy remote capacity under webhook pressure", async () => {
    const release = vi.fn();
    const place = vi.fn(() => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, release }));
    const admitted = vi.fn(() => 1);
    const f = await fixture(false, false, { localPaused: () => true, placement: { place, admitted } });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue(undefined);
    try {
      await f.reconcile();
      expect(admitted).toHaveBeenCalledWith(expect.any(AbortSignal), true);
      expect(place).toHaveBeenCalledWith({ repository: "acme/app", number: 12, localPaused: true });
      expect(f.passes).toHaveLength(1);
      expect(install).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("places a pass in a Sandbox before any host install and releases the placement", async () => {
    const release = vi.fn();
    const place = vi.fn(async () => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, release }));
    const f = await fixture(false, false, { placement: { place } });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue(undefined);
    try {
      f.choose("pushRepair");
      await f.reconcile();
      expect(place).toHaveBeenCalledOnce();
      expect(place).toHaveBeenCalledWith({ repository: "acme/app", number: f.pr().number });
      expect(sandboxDefinitions).toHaveBeenCalled();
      expect(install).not.toHaveBeenCalled();
      expect(f.push).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("runs a placed Sandbox pass while this host's worker capacity admits nothing", async () => {
    const release = vi.fn();
    const place = vi.fn(async () => ({ sandbox: { runtime: "trusted-host" as const, requires: ["sh"] }, release }));
    const sample = vi.fn(() => ({ concurrency: 0 }));
    const f = await fixture(false, false, { placement: { place },
      workerCapacity: { concurrency: 1, queue: { maxPending: 1, timeout: 2_000 }, adaptive: { sample, intervalMs: 100 } } });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue(undefined);
    try {
      f.choose("pushRepair");
      await f.reconcile();
      expect(place).toHaveBeenCalledOnce();
      expect(f.push).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  }, 30_000);

  it("runs a pass on this host when placement returns no Sandbox", async () => {
    const release = vi.fn();
    const f = await fixture(false, false, { placement: { place: () => ({ release }) } });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue(undefined);
    try {
      await f.reconcile();
      expect(sandboxDefinitions).not.toHaveBeenCalled();
      expect(install).toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("waits for placement capacity instead of failing the pass", async () => {
    const place = vi.fn(() => { throw new BabysitterPlacementCapacityError("All hosts are full.", 45_000); });
    const f = await fixture(false, false, { placement: { place } });
    try {
      const before = Date.now();
      await f.reconcile();
      expect(place).toHaveBeenCalledOnce();
      expect(f.passes).toHaveLength(0);
      const current = await f.runtime.inbox.get("acme/app", 12);
      expect(current).toMatchObject({ status: "waiting", lease: null, wait: { kind: "external", reason: "All hosts are full.", reasonCode: "placement-capacity" } });
      expect(current?.wait?.retryAt).toBeGreaterThanOrEqual(before + 45_000);
      expect(current?.progressBudget?.count ?? 0).toBe(0);
      expect(f.events).toHaveBeenCalledWith("babysitter.placement.waiting", expect.objectContaining({ reason: "placement-capacity" }));
    } finally { await f.runtime.inbox.close(); }
  });

  it.each([[0, 0], [1, 1]])("claims no more PRs than placement admits (%i admitted)", async (admitted, placed) => {
    const release = vi.fn();
    const place = vi.fn(() => ({ release }));
    const f = await fixture(false, false, { placement: { place, admitted: async () => admitted } });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockResolvedValue(undefined);
    try {
      await f.reconcile();
      expect(place).toHaveBeenCalledTimes(placed);
      expect(f.passes).toHaveLength(placed);
      if (!placed) expect((await f.runtime.inbox.get("acme/app", 12))?.status).toBe("ready");
    } finally { install.mockRestore(); await f.runtime.inbox.close(); }
  });

  it("prepares the exact conflict base and frozen dependencies before opening a Sandbox", async () => {
    const f = await fixture(false, false, { sandbox: true, mergeableState: "dirty" });
    const install = vi.spyOn(githubInstalls, "installGitHubPullRequestWorkspace").mockImplementation(async directory => {
      expect(f.prepare).not.toHaveBeenCalled();
      expect(sandboxDefinitions).not.toHaveBeenCalled();
      await writeFile(join(directory, "dependencies.ready"), "installed\n");
    });
    try {
      await f.reconcile();
      expect(prepareGitHubRepairBase).toHaveBeenCalledWith(f.checkout, expect.objectContaining({ expectedHead: f.pr().head.sha, base: f.pr().base.sha }));
      expect(install).toHaveBeenCalledOnce();
      expect(await readFile(join(f.checkout, "dependencies.ready"), "utf8")).toBe("installed\n");
      expect(f.passes).toHaveLength(1);
    } finally { install.mockRestore(); }
  });

  it.each([false, true])("repairs through a trusted-host Sandbox using the prepared PR working tree (inherited checkout: %s)", async (sandboxCheckout) => {
    const f = await fixture(false, false, { sandbox: true, sandboxCheckout });
    f.choose("pushRepair");
    await f.reconcile();
    expect(f.prepare).not.toHaveBeenCalled();
    expect(sandboxDefinitions).toHaveBeenCalledWith(expect.objectContaining({ requires: ["sh", "git", expect.any(String)] }));
    expect(f.push.mock.calls[0]?.[0]).toBe(f.checkout);
    expect(f.passes).toHaveLength(1);
  });

  it("repairs through broker tools, parks without polling, and resumes on new evidence with merge disabled", async () => {
    const f = await fixture();
    f.choose("pushRepair");
    await f.reconcile();
    expect(f.push).toHaveBeenCalledOnce();
    expect(f.prepare).toHaveBeenCalledOnce();
    expect(f.passes[0]?.runtimeMode).toBe("auto-accept-edits");
    expect(f.passes[0]?.approvalPolicy).toBe("never");
    expect(f.passes[0]?.tools).not.toContain("requestAutoMerge");
    expect(f.passes[0]?.tools).toContain("internalCheck");
    expect(f.passes[0]?.prompt).toContain("new-review-bot[bot]");
    expect(f.passes[0]?.instructions).toContain("Preserve the documented API contract.");
    expect(f.passes[0]?.instructions).toContain("Use hosted CI for full typechecks");
    expect(f.passes[0]?.instructions).toContain("stop after a memory-limit failure");
    expect(f.passes[0]?.instructions).not.toContain("{{{ instructions }}}");
    expect(f.passes[0]?.instructions).toContain("After pushing, resolve the review threads that push fixes, then stop");
    expect(f.passes[0]?.descriptions.pushRepair).toContain("resolve any review threads fixed by the push before ending the pass");
    const environment = openSession.mock.calls[0]?.[0].environment;
    expect(environment).not.toHaveProperty("GH_TOKEN");
    expect(environment).not.toHaveProperty("GITHUB_TOKEN");
    expect(environment).not.toHaveProperty("GIT_CONFIG_KEY_0");
    expect(environment).toHaveProperty("OPENAI_API_KEY", "provider-only");
    const commitRoot = await mkdtemp(join(tmpdir(), "vitehub-babysitter-commit-"));
    roots.push(commitRoot);
    const git = promisify(execFile);
    const execution = { cwd: commitRoot, env: environment };
    await git("git", ["init", "--quiet"], execution);
    await writeFile(join(commitRoot, "repair.txt"), "verified repair");
    await git("git", ["add", "repair.txt"], execution);
    await git("git", ["commit", "--quiet", "-m", "Repair"], execution);
    const author = await git("git", ["log", "-1", "--format=%an <%ae>"], execution);
    expect(author.stdout.trim()).toBe("Repair bot <repair@example.test>");
    const requests = f.command.mock.calls.length;
    await f.reconcile();
    expect(f.passes).toHaveLength(1);
    expect(f.command).toHaveBeenCalledTimes(requests);
    f.choose(undefined);
    await f.runtime.inbox.ingest("head-pushed", "pull_request", {
      repository: { full_name: "acme/app" },
      action: "synchronize",
      pull_request: f.pr(),
    });
    await f.runtime.inbox.ingest("check-pending", "check_run", {
      repository: { full_name: "acme/app" }, action: "created",
      check_run: { id: 2, name: "test", head_sha: f.pr().head.sha, status: "in_progress", conclusion: null, app: { id: 1 }, pull_requests: [{ number: 12 }] },
    });
    await f.reconcile();
    expect(f.passes).toHaveLength(1);
    await f.runtime.inbox.ingest("new-feedback", "pull_request_review", {
      repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
      review: { id: 42, body: "Check this follow-up", user: { login: "another-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
    });
    await f.reconcile();
    expect(f.passes).toHaveLength(1);
    expect((await f.runtime.inbox.get("acme/app", 12))?.wait?.defer).toBe("checks");
    f.reportCheckRun({ id: 3, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success" });
    await f.runtime.inbox.ingest("check-passed", "check_run", {
      repository: { full_name: "acme/app" }, action: "completed",
      check_run: { id: 3, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", pull_requests: [{ number: 12 }] },
    });
    await f.reconcile();
    expect(f.passes).toHaveLength(2);
    expect(new Set(f.passes.map(pass => pass.session)).size).toBe(2);
    expect(f.runtime.workload()).toEqual({ running: 0 });
    await f.runtime.inbox.close();
  });

  it.each([[false, false], [true, false], [true, true]])("keeps the PR workspace after a push with resumeThreads %s and provider resume %s", async (resumeThreads, providerResumes) => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-babysitter-kept-"));
    roots.push(root);
    const workspaces = createPullRequestWorkspaces({ root, resumeThreads });
    const f = await fixture(false, false, { workspaces, providerResumes });
    const work = join(root, "acme+app+12", "work");
    f.choose("pushRepair");
    await f.reconcile();
    expect(f.prepare).toHaveBeenCalledExactlyOnceWith(work, { reuse: false, reason: "cold" });
    expect(f.events).toHaveBeenCalledWith("babysitter.owner.finished", expect.objectContaining({ outcome: "waiting", workspace: "reset", workspace_reason: "cold" }));
    f.choose(undefined);
    await f.runtime.inbox.ingest("head-pushed", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
    await f.runtime.inbox.ingest("new-feedback", "pull_request_review", {
      repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
      review: { id: 42, body: "Check this follow-up", user: { login: "another-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
    });
    f.reportCheckRun({ id: 3, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success" });
    await f.runtime.inbox.ingest("check-passed", "check_run", {
      repository: { full_name: "acme/app" }, action: "completed",
      check_run: { id: 3, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", pull_requests: [{ number: 12 }] },
    });
    await f.reconcile();
    expect(f.passes).toHaveLength(2);
    expect(f.prepare).toHaveBeenLastCalledWith(work, { reuse: true, reason: "warm" });
    expect(f.cwds).toEqual([work, work]);
    expect(f.passes[1]?.session === f.passes[0]?.session).toBe(resumeThreads);
    expect(f.passes[1]?.prompt.includes("<resumed-pass>")).toBe(resumeThreads);
    expect(openSession.mock.lastCall?.[0].cursor).toBe(resumeThreads ? "pr-cursor" : undefined);
    expect(f.passes[1]?.prompt.includes("<unchangedContext>")).toBe(resumeThreads && !providerResumes);
    expect(f.passes[1]?.prompt.includes("<pullRequestChanges>")).toBe(resumeThreads);
    expect(f.passes[1]?.prompt).toContain("<review><id>41</id>");
    await f.runtime.inbox.close();
  });

  it("tells placement when a kept workspace already holds the current head", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-babysitter-warm-placement-"));
    roots.push(root);
    const place = vi.fn(() => ({ release() {} }));
    const f = await fixture(false, false, { workspaces: createPullRequestWorkspaces({ root }), placement: { place } });
    f.choose("pushRepair");
    await f.reconcile();
    f.choose(undefined);
    await f.runtime.inbox.ingest("head-pushed", "pull_request", { repository: { full_name: "acme/app" }, action: "synchronize", pull_request: f.pr() });
    await f.runtime.inbox.ingest("new-feedback", "pull_request_review", {
      repository: { full_name: "acme/app" }, action: "submitted", pull_request: f.pr(),
      review: { id: 42, body: "Check this follow-up", user: { login: "another-bot[bot]", type: "Bot" }, state: "COMMENTED", commit_id: f.pr().head.sha },
    });
    f.reportCheckRun({ id: 3, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success" });
    await f.runtime.inbox.ingest("check-passed", "check_run", {
      repository: { full_name: "acme/app" }, action: "completed",
      check_run: { id: 3, name: "test", head_sha: f.pr().head.sha, status: "completed", conclusion: "success", pull_requests: [{ number: 12 }] },
    });
    await f.reconcile();
    expect(place.mock.calls).toEqual([[{ repository: "acme/app", number: 12 }], [{ repository: "acme/app", number: 12, warm: true }]]);
    await f.runtime.inbox.close();
  });

  it("cancels host operations when the checkout is revoked", async () => {
    const f = await fixture(true);
    f.choose("requestAutoMerge");
    f.abortOnOperation();
    await f.reconcile();
    expect(f.command.mock.calls.some(([args]) => args.join(" ").includes("enablePullRequestAutoMerge"))).toBe(false);
    expect(f.runtime.workload()).toEqual({ running: 0 });
    await f.runtime.inbox.close();
  });

  it("enables native auto-merge only through the configured host operation", async () => {
    const f = await fixture(true);
    f.choose("requestAutoMerge");
    await f.reconcile();
    expect(f.passes[0]?.tools).toContain("requestAutoMerge");
    expect(
      f.command.mock.calls.some(([args]) => args.join(" ").includes("enablePullRequestAutoMerge")),
    ).toBe(true);
    expect(f.command.mock.calls.some(([args]) => args.some(arg => /\/pulls\/\d+\/merge/.test(arg)))).toBe(false);
    await f.runtime.inbox.close();
  });
  it("keeps queue reconciliation available while a saved status is being published", async () => {
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const f = await fixture(false, false, { activityBarrier: barrier });
    await f.reconcile();
    expect(await f.runtime.inbox.pendingStatusDeliveries()).toHaveLength(1);
    const tracked: Promise<unknown>[] = [];
    const second = f.runtime.reconcile("test", { track: work => { tracked.push(work); return work; } });
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([second, new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => reject(new Error("Status publication blocked reconciliation.")), 1_000);
      })]);
      expect(tracked.length).toBeGreaterThan(0);
      let settled = false;
      const publication = Promise.all(tracked).then(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(settled).toBe(false);
      release();
      await publication;
    } finally {
      clearTimeout(deadline);
      release();
      await second;
      await Promise.all(tracked);
      await vi.waitFor(async () => expect(await f.runtime.inbox.metaEntries("status-outbox:v1:")).toHaveLength(0));
      await f.runtime.inbox.close();
    }
  });

});
