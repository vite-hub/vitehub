import type { AgentInvocationContextStore } from "@vite-hub/agent";
import { defineCapability } from "@vite-hub/agent";
import { presetsErrorDiagnostics } from "../error-diagnostics.ts";
import type { GitHubPullRequestOperations } from "../github/index.ts";
import { isRuntimeRecord, hasRuntimeType } from "../internal/runtime-type.ts";
import { isGitHubLockfileDefect, isGitHubWorkspaceInstallError, isReviewThreadOutcome, normalizeGitHubMentionAllowlist, reviewThreadOutcomes } from "../github/index.ts";

const noArguments = { type: "object", properties: {}, additionalProperties: false } as const;

function stringField(input: unknown, key: string, allowEmpty = false): string {
  if (!input || typeof input !== "object" || !(key in input)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_FIELD_MISSING({ key });
  const value = (input as Record<string, unknown>)[key];
  if (typeof value !== "string" || (!allowEmpty && !value.trim()))
    throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_FIELD_INVALID({ key, expected: allowEmpty ? "a string" : "a non-empty string" });
  return value;
}

export function repairCapability(operations: GitHubPullRequestOperations, autoMerge: boolean, mentionAllowlist: readonly string[] = [], beforePush?: (context: AgentInvocationContextStore) => Promise<void>, workspace?: {
  beforeRepair(context: AgentInvocationContextStore, paths?: readonly string[]): Promise<void>;
  afterRefresh(context: AgentInvocationContextStore): Promise<void>;
  /** Charges one refresh against the pass and returns a refund for a retryable failure. Throws when none are left. */
  admitRefresh?(): () => void;
  runRepair?<T>(execute: () => Promise<T>): Promise<T>;
  reviewCommit?(): Promise<unknown>;
  readState?(): Promise<unknown>;
  readFeedback?(input: unknown): Promise<unknown>;
}) {
  const withinRepair = <T>(execute: () => Promise<T>) => workspace?.runRepair ? workspace.runRepair(execute) : execute();
  const readState = workspace?.readState;
  const readFeedback = workspace?.readFeedback;
  const allowedMentions = normalizeGitHubMentionAllowlist(mentionAllowlist)
  let refreshing: Promise<{ refreshed: true }> | undefined;
  const refresh = async (context: AgentInvocationContextStore) => {
    const refund = workspace?.admitRefresh?.();
    try {
      await workspace?.beforeRepair(context);
      await operations.refreshDependencies();
      await workspace?.afterRefresh(context);
      return { refreshed: true as const };
    } catch (error) {
      if (isGitHubWorkspaceInstallError(error) && error.retryable && !isGitHubLockfileDefect(error)) refund?.();
      throw error;
    }
  };
  return defineCapability({
    id: "babysitter.github",
    tools: context => ({
      ...(workspace?.reviewCommit ? { reviewCommit: {
        name: "reviewCommit",
        description: "Ask the host reviewer to check the current commit against the assigned PR base. Returns private findings.",
        inputSchema: noArguments,
        execute: workspace.reviewCommit,
      } } : {}),
      ...(readState ? { readRepairState: {
        name: "readRepairState",
        description: "Read the assigned PR head/base, verified publication, installation result and current claim from the host. This reads local state, not GitHub polling.",
        inputSchema: noArguments,
        execute: () => readState(),
      } } : {}),
      ...(readFeedback ? { readFeedback: {
        name: "readFeedback",
        description: "Read a full review or comment body from this PR's durable snapshot in bounded pages. Continue using next.offset and next.version; changed feedback requires reading from offset zero.",
        inputSchema: {
          type: "object",
          properties: { kind: { type: "string", enum: ["comment", "review", "review-comment"] }, id: { type: "string", minLength: 1, maxLength: 256 }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 16000 }, version: { type: "string", pattern: "^[a-f0-9]{64}$" } },
          required: ["kind", "id"], additionalProperties: false,
        },
        execute: (input: unknown) => readFeedback(input),
      } } : {}),
      readCheckLogs: {
        name: "readCheckLogs",
        description: "Read failed logs for a GitHub Actions run associated with this PR head. Logs are stripped of color codes and branch listings. Without a range the result is a failure-focused excerpt; use tailLines for the end of the log or startLine/endLine for up to 1000 complete lines it omitted. Line numbers count this tool's log, not the preloaded ciEvidence.",
        inputSchema: {
          type: "object",
          properties: {
            runId: { type: "integer", minimum: 1 },
            startLine: { type: "integer", minimum: 1 },
            endLine: { type: "integer", minimum: 1 },
            tailLines: { type: "integer", minimum: 1, maximum: 1000 },
          },
          required: ["runId"],
          additionalProperties: false,
        },
        execute: (input: unknown) => {
          if (
            !input ||
            typeof input !== "object" ||
            !("runId" in input) ||
            typeof input.runId !== "number"
          )
            throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_RUN_ID_MISSING();
          const { runId, ...selection } = input;
          return operations.readCheckLogs(runId, selection);
        },
      },
      readBaseCheckEvidence: {
        name: "readBaseCheckEvidence",
        description: "Read bounded checks, statuses and workflow runs for this PR's exact assigned base commit. Use it to compare a suspected base regression without GitHub shell credentials.",
        inputSchema: noArguments,
        execute: () => operations.readBaseCheckEvidence(),
      },
      readBaseCheckLogs: {
        name: "readBaseCheckLogs",
        description: "Read bounded failed logs for a workflow run on this PR's exact assigned base commit. A synthetic merge run is not base evidence.",
        inputSchema: {
          type: "object",
          properties: { runId: { type: "integer", minimum: 1 } },
          required: ["runId"],
          additionalProperties: false,
        },
        execute: (input: unknown) => {
          if (!input || typeof input !== "object" || !("runId" in input) || typeof input.runId !== "number") throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_RUN_ID_MISSING();
          return operations.readBaseCheckLogs(input.runId);
        },
      },
      checkDependencies: {
        name: "checkDependencies",
        description: "Check dependency inputs before validation. Lists the manifests, lockfiles, patches and local dependency files that changed since the last install. If current is false, call refreshDependencies before running checks.",
        inputSchema: noArguments,
        execute: () => withinRepair(async () => {
          await workspace?.beforeRepair(context.context);
          return await operations.checkDependencies();
        }),
      },
      refreshDependencies: {
        name: "refreshDependencies",
        description: "Install frozen dependencies after resolving dependency conflicts or changing manifests or lockfiles. Run before validation.",
        inputSchema: noArguments,
        execute: () => refreshing ??= withinRepair(() => refresh(context.context)).finally(() => { refreshing = undefined; }),
      },
      commitRepair: {
        name: "commitRepair",
        description: "Stage the named repair files and commit them on the host. Git metadata is read-only in the provider sandbox. A base merge is rejected when it undoes changes of the base or of this PR, unless baseOverrides or prOverrides names each such file with a reason. Call pushRepair after validation and this commit.",
        inputSchema: {
          type: "object",
          properties: {
            message: { type: "string", minLength: 1 },
            paths: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
            baseOverrides: {
              type: "array",
              description: "Files where this PR deliberately replaces a change the base made, each with a one-sentence reason.",
              items: { type: "object", properties: { path: { type: "string", minLength: 1 }, reason: { type: "string", minLength: 1 } }, required: ["path", "reason"], additionalProperties: false },
            },
            prOverrides: {
              type: "array",
              description: "Files where the base version deliberately replaces a change this PR made, each with a one-sentence reason.",
              items: { type: "object", properties: { path: { type: "string", minLength: 1 }, reason: { type: "string", minLength: 1 } }, required: ["path", "reason"], additionalProperties: false },
            },
          },
          required: ["message", "paths"],
          additionalProperties: false,
        },
        execute: (input: unknown) => withinRepair(async () => {
          if (!isRuntimeRecord(input) || !Array.isArray(input.paths) || !input.paths.every(path => hasRuntimeType(path, "string"))) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_PATHS_MISSING();
          await workspace?.beforeRepair(context.context, input.paths);
          const overrides = (key: "baseOverrides" | "prOverrides") => {
            const entries = input[key];
            if (entries === undefined) return undefined;
            if (!Array.isArray(entries)) throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_FIELD_INVALID({ key, expected: "an array" });
            return entries.map((entry: unknown) => ({ path: stringField(entry, "path"), reason: stringField(entry, "reason") }));
          };
          const baseOverrides = overrides("baseOverrides");
          const prOverrides = overrides("prOverrides");
          const head = await operations.commitRepair({ message: stringField(input, "message"), paths: input.paths, ...baseOverrides && { baseOverrides }, ...prOverrides && { prOverrides } });
          return { head };
        }),
      },
      pushRepair: {
        name: "pushRepair",
        description:
          "Push committed repairs to this PR's pinned source branch. After pushing, resolve any review threads fixed by the push before ending the pass.",
        inputSchema: noArguments,
        execute: () => withinRepair(async () => {
          await beforePush?.(context.context);
          const head = await operations.push();
          return { pushed: true, head };
        }),
      },
      commentOnPullRequest: {
        name: "commentOnPullRequest",
        description: "Comment on this PR with a verified finding or external blocker.",
        inputSchema: {
          type: "object",
          properties: { body: { type: "string" } },
          required: ["body"],
          additionalProperties: false,
        },
        execute: async (input: unknown) => {
          await operations.comment(stringField(input, "body"));
          return { commented: true };
        },
      },
      ...(allowedMentions.length ? {
        mentionOnPullRequest: {
          name: "mentionOnPullRequest",
          description: `Mention one configured human (${allowedMentions.map(login => `@${login}`).join(", ")}) about a verified blocker that needs their action. This sends a notification; use it sparingly.`,
          inputSchema: {
            type: "object",
            properties: { login: { type: "string", enum: allowedMentions }, body: { type: "string" } },
            required: ["login", "body"],
            additionalProperties: false,
          },
          execute: async (input: unknown) => {
            await operations.mention(stringField(input, "login"), stringField(input, "body"));
            return { mentioned: true };
          },
        },
      } : {}),
      resolveReviewThread: {
        name: "resolveReviewThread",
        description: "Answer and resolve a review thread belonging to this PR. The outcome and reason are posted as a reply on the thread before it is resolved: fixed (the current code fixes it; reason optional, name the commit), disproved (the finding is wrong for the current code), declined (valid, but out of this PR's scope or below the severity bar; start the reason with its class, for example 'P2: ...'; a P0 or P1 is never declined, and declining a finding its reviewer labeled P0 or P1 leaves the thread open for a person), pre-existing (the PR did not introduce it) or duplicate (already answered in another thread). Every outcome other than fixed needs a one-sentence reason.",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
            outcome: { type: "string", enum: Object.keys(reviewThreadOutcomes) },
            reason: { type: "string" },
          },
          required: ["id", "outcome"],
          additionalProperties: false,
        },
        execute: async (input: unknown) => {
          const outcome = stringField(input, "outcome");
          if (!isReviewThreadOutcome(outcome)) throw presetsErrorDiagnostics.PRESETS_REVIEW_OUTCOME_INVALID();
          const reason = isRuntimeRecord(input) && "reason" in input ? stringField(input, "reason", true) : undefined;
          const { held } = await operations.resolveThread(stringField(input, "id"), { outcome, reason });
          return held
            ? { resolved: false, held: true, note: "The reviewer labeled this finding P0 or P1, so the reply is posted and the thread stays open. The PR does not merge until a person resolves or answers it, or a later pass fixes it. Say so in the result." }
            : { resolved: true };
        },
      },
      updatePullRequest: {
        name: "updatePullRequest",
        description: "Update this PR's title or body while preserving unrelated content.",
        inputSchema: {
          type: "object",
          properties: { title: { type: "string" }, body: { type: "string" } },
          additionalProperties: false,
        },
        execute: async (input: unknown) => {
          if (!input || typeof input !== "object") throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_UPDATE_EMPTY();
          const title = "title" in input ? stringField(input, "title") : undefined;
          const body = "body" in input ? stringField(input, "body", true) : undefined;
          if (title === undefined && body === undefined)
            throw presetsErrorDiagnostics.PRESETS_BABYSITTER_TOOL_UPDATE_EMPTY();
          await operations.updateMetadata({ title, body });
          return { updated: true };
        },
      },
          ...(autoMerge
        ? {
            requestAutoMerge: {
              name: "requestAutoMerge",
              description:
                "Request GitHub native auto-merge for the verified PR head. Repository checks and reviews remain required.",
              inputSchema: noArguments,
              execute: () => operations.requestAutoMerge(),
            },
          }
        : {}),
    }),
  });
}

/** Provider authentication can pass through; GitHub authority stays on the host. */
export function repairEnvironment(
  environment: Record<string, string | undefined> = {},
  githubConfigDirectory: string,
  identity: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const result = Object.fromEntries(
    Object.entries(environment).filter(([key]) => !/^(?:GH_|GITHUB_|GIT_)/i.test(key)),
  );
  for (const key of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) {
    const value = identity[key] ?? environment[key];
    if (value !== undefined) result[key] = value;
  }
  return {
    ...result,
    GH_CONFIG_DIR: githubConfigDirectory,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}
