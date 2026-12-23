import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  adapters: [] as Array<Record<string, unknown>>,
  generateText: vi.fn(async () => ({ text: "Requested model title" })),
  generate: vi.fn(async (context: { input?: { prompt?: string }; prompt?: string }) => ({
    text: (context.prompt ?? context.input?.prompt ?? "").includes("Generate a title")
      ? "Inherited provider title"
      : "Main answer",
  })),
}));

vi.mock("../src/provider-agent.ts", () => ({
  createProviderAgentAdapter: (options: Record<string, unknown>) => {
    mocks.adapters.push(options);
    return {
      generate: mocks.generate,
      metadata: async () => ({}),
      name: options.provider,
      stream: mocks.generate,
    };
  },
}));

vi.mock("../src/internal/ai-sdk-runtime.ts", () => ({
  loadAiSdk: async () => ({ generateText: mocks.generateText }),
}));

import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context";
import { codexLaunchArgs } from "../src/internal/codex-launch-args.ts";
import type { AgentProviderEnvironmentResolver } from "../src/types.ts";
import { isAgentTypeDiagnostic } from "../src/agent-diagnostics.ts";
import { title } from "../src/capabilities.ts";
import { telegram } from "@vite-hub/channels/adapters";
import { claudeCodeDriver, codexDriver, createMessage, defineAgent, geminiDriver } from "../src/index.ts";
import { runAgentWithContext } from "../src/internal/agent-run.ts"

describe("title provider inheritance", () => {
  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2_147_483_648])(
    "rejects unsupported title timeout: %s",
    (timeoutMs) => {
      expect(() => title({ timeoutMs })).toThrow("must be an integer between 1 and 2147483647 milliseconds");
    },
  );

  it.each([undefined, 1, 20_000, 2_147_483_647])("accepts supported title timeout: %s", (timeoutMs) => {
    expect(() => title({ timeoutMs })).not.toThrow();
  });

  it.each(["", " ", "\t\n"])("rejects empty title reasoning effort: %j", (reasoningEffort) => {
    expect(() => title({ reasoningEffort })).toThrow("must be a non-empty model-advertised value");
  });

  it.each(["", " ", "\t\n"])("rejects empty title model: %j", (model) => {
    expect(() => title({ model })).toThrow("title({ model }) must be a non-empty string");
  });

  it.each([
    { options: { model: "" }, code: "AGENT_R0925" },
    { options: { timeoutMs: 0 }, code: "AGENT_R0926" },
    { options: { reasoningEffort: "" }, code: "AGENT_R0927" },
  ])("identifies invalid title options with $code", ({ options, code }) => {
    let diagnostic: unknown;
    try {
      title(options);
    } catch (error) {
      diagnostic = error;
    }
    expect(diagnostic).toMatchObject({ code });
    expect(isAgentTypeDiagnostic(diagnostic)).toBe(true);
  });

  afterEach(() => {
    mocks.adapters.length = 0;
    mocks.generate.mockClear();
    mocks.generateText.mockClear();
  });

  it.each([false, true])("honors a non-string title model override (resolver: %s)", async (resolver) => {
    const model = {
      specificationVersion: "v3" as const,
      provider: "test",
      modelId: "title-only",
      supportedUrls: {},
      doGenerate: vi.fn(),
      doStream: vi.fn(),
    };
    const resolveModel = vi.fn(() => model);
    const finish = vi.fn();
    const agent = defineAgent({
      capabilities: [title({ model: resolver ? resolveModel : model })],
      driver: codexDriver({ model: "gpt-main" }),
      hooks: { "agent:finish": finish },
    });
    await runAgentWithContext(agent, { memo: vi.fn(), runtime: "unknown", waitUntil: vi.fn() }, {
      messages: [createMessage({ role: "user", text: "Explain model routing" })],
    });
    expect(finish.mock.calls[0]![0].extensions.get("title")).toEqual({ title: "Requested model title" });
    expect(mocks.generateText).toHaveBeenCalledOnce();
    expect(mocks.generateText).toHaveBeenCalledWith(expect.objectContaining({
      model: expect.objectContaining({ modelId: "title-only" }),
    }));
    expect(mocks.adapters).toHaveLength(1);
    if (resolver) expect(resolveModel).toHaveBeenCalled();
  });

  it.each([false, true])("uses the Agent model for a provider Channel title (explicit override: %s)", async (override) => {
    const model = {
      specificationVersion: "v3" as const,
      provider: "test",
      modelId: "agent-model",
      supportedUrls: {},
      doGenerate: vi.fn(),
      doStream: vi.fn(),
    }
    const finish = vi.fn()
    const agent = defineAgent({
      capabilities: [title(override ? { model: { ...model, modelId: "explicit-title-model" } } : {})],
      channels: { support: telegram({ driver: codexDriver() }) },
      driver: { model: () => model },
      hooks: { "agent:finish": finish },
    })

    await runAgentWithContext(agent, {
      memo: vi.fn(), run: { channelId: "support", origin: "support", runId: "support-run" }, runtime: "unknown", waitUntil: vi.fn(),
    }, { messages: [createMessage({ role: "user", text: "Explain model routing" })] })

    expect(mocks.adapters).toHaveLength(1)
    expect(mocks.generateText).toHaveBeenCalledWith(expect.objectContaining({
      model: expect.objectContaining({ modelId: override ? "explicit-title-model" : "agent-model" }),
    }))
    expect(finish.mock.calls[0]![0].extensions.get("title")).toEqual({ title: "Requested model title" })
  })

  it("uses a title reasoning effort with an inherited Claude Driver", async () => {
    const agent = defineAgent({
      capabilities: [title({ model: "claude-title", reasoningEffort: "low" })],
      driver: claudeCodeDriver({ model: "claude-main", reasoningEffort: "high" }),
      hooks: { "agent:finish": vi.fn() },
    });
    await runAgentWithContext(agent, { memo: vi.fn(), runtime: "unknown", waitUntil: vi.fn() }, {
      messages: [createMessage({ role: "user", text: "Explain model routing" })],
    });
    expect(mocks.adapters.find(adapter => adapter.model === "claude-main")).toMatchObject({ reasoningEffort: "high" });
    expect(mocks.adapters.find(adapter => adapter.model === "claude-title")).toMatchObject({ reasoningEffort: "low" });
  });

  it.each([
    [claudeCodeDriver({ model: "main" }), "AGENT_R0927", "must be one of: low, medium, high, xhigh, max"],
    [geminiDriver({ model: "main", permissions: "allow-all" }), "AGENT_R0924", "requires an inherited Codex or Claude Code provider"],
  ])("rejects a title reasoning effort that the inherited Driver cannot use %#", async (driver, code, message) => {
    const agent = defineAgent({ capabilities: [title({ reasoningEffort: "ultra" })], driver });
    await expect(runAgentWithContext(agent, { memo: vi.fn(), runtime: "unknown", waitUntil: vi.fn() }, {
      messages: [createMessage({ role: "user", text: "Explain model routing" })],
    })).rejects.toMatchObject({
      code,
      message: expect.stringContaining(message),
    });
  });

  it.each([
    { expectedModel: "gpt-main", titleOptions: {}, reasoningEffort: "medium" },
    { expectedModel: "gpt-main", titleOptions: { instructions: "Use a short subject title" }, reasoningEffort: "medium" },
    { expectedModel: "gpt-cheap", titleOptions: { model: "gpt-cheap" }, reasoningEffort: "medium" },
    { expectedModel: "gpt-cheap", titleOptions: { model: "gpt-cheap" }, reasoningEffort: undefined },
    { expectedModel: "gpt-cheap", titleOptions: { model: "  gpt-cheap  " }, reasoningEffort: undefined },
    { expectedModel: "gpt-cheap", titleOptions: { model: "gpt-cheap", reasoningEffort: "low" }, reasoningEffort: "medium" },
    { expectedModel: "gpt-main", titleOptions: { reasoningEffort: "low" }, reasoningEffort: "medium" },
    { expectedModel: "gpt-main", titleOptions: { reasoningEffort: "  low  " }, reasoningEffort: "medium" },
    { expectedModel: "gpt-main", titleOptions: { reasoningEffort: "low" }, reasoningEffort: undefined },
  ])(
    "reuses the normalized provider configuration with model $expectedModel",
    async ({ expectedModel, titleOptions, reasoningEffort }) => {
      const credentials = vi.fn(() => JSON.stringify({ token: "secret" }));
      const environment = vi.fn(() => ({
        CODEX_HOME: "/agent/codex",
        ...(reasoningEffort === undefined
          ? { VITEHUB_CODEX_LAUNCH_ARGS: '--sandbox read-only -c model_reasoning_effort="high"' }
          : {}),
      }));
      const finish = vi.fn();
      const agent = defineAgent({
        capabilities: [title(titleOptions)],
        driver: codexDriver({
          credentials,
          credentialProfile: "primary-profile",
          instructions: "Primary agent policy",
          env: environment,
          launch: { args: ["codex"], command: "ssh" },
          model: "gpt-main",
          permissions: "allow-all",
          reasoningEffort,
        }),
        hooks: { "agent:finish": finish },
      });

      await runAgentWithContext(
        agent,
        { memo: vi.fn(), runtime: "unknown", waitUntil: vi.fn() },
        {
          messages: [createMessage({ role: "user", text: "Explain item 18807" })],
        },
      );

      const mainDriver = mocks.adapters.find(
        (adapter) => adapter.model === "gpt-main" && adapter.reasoningEffort === reasoningEffort,
      );
      const titleDriver = mocks.adapters.find(
        (adapter) => adapter.model === expectedModel && adapter !== mainDriver,
      );
      expect(mainDriver).toBeDefined();
      expect(titleDriver).toMatchObject({
        credentials,
        launch: { args: ["codex"], command: "ssh" },
        model: expectedModel,
        permissions: "allow-all",
        provider: "codex",
        reasoningEffort: titleOptions.reasoningEffort === undefined ? reasoningEffort : undefined,
      });
      expect(titleDriver?.instructions).toBe(titleOptions.instructions);
      expect(titleDriver?.credentialProfile).toBeUndefined();
      expect(mainDriver?.instructions).toBe("Primary agent policy");
      expect(mainDriver?.credentialProfile).toBe("primary-profile");
      expect(titleDriver?.credentials).toBe(mainDriver?.credentials);
      expect(mainDriver?.env).toBe(environment);
      if (titleOptions.reasoningEffort === undefined) {
        expect(titleDriver?.env).toBe(mainDriver?.env);
      } else {
        const resolverContext = finish.mock.calls[0]![0];
        const resolved = await resolveRuntimeValue(titleDriver?.env as AgentProviderEnvironmentResolver, resolverContext);
        expect(resolved).toEqual({
          ...environment(),
          VITEHUB_CODEX_LAUNCH_ARGS: [environment().VITEHUB_CODEX_LAUNCH_ARGS, codexLaunchArgs({ reasoningEffort: "low" })].filter(Boolean).join(" "),
        });
        expect(environment).toHaveBeenCalledWith(resolverContext);
        expect(environment().VITEHUB_CODEX_LAUNCH_ARGS).toBe(reasoningEffort === undefined ? '--sandbox read-only -c model_reasoning_effort="high"' : undefined);
      }
      expect(titleDriver?.launch).toBe(mainDriver?.launch);
      expect(finish.mock.calls[0]![0].extensions.get("title")).toEqual({
        title: "Inherited provider title",
      });
    },
  );
});
