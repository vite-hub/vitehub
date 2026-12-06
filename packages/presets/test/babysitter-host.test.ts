import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBabysitterProcessHost, ensureBabysitterLabels, readGitHubAppEnvironment } from "../src/babysitter/host.ts";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })));
});

it("normalizes escaped PEM newlines from host environment secrets", async () => {
  const { privateKey } = await import("node:crypto").then(({ generateKeyPairSync }) => generateKeyPairSync("rsa", { modulusLength: 2048 }));
  const pem = privateKey.export({ format: "pem", type: "pkcs1" }).toString();
  vi.stubEnv("VITEHUB_GITHUB_APP_ID", "123");
  vi.stubEnv("VITEHUB_GITHUB_INSTALLATION_ID", "456");
  vi.stubEnv("VITEHUB_GITHUB_APP_OWNER", "acme");
  vi.stubEnv("VITEHUB_GITHUB_PRIVATE_KEY", pem.replaceAll("\n", "\\n"));

  await expect(readGitHubAppEnvironment()).resolves.toMatchObject({ appId: 123, installationId: 456, privateKey: pem });
});

it("fails on a fixed installation without its owner", async () => {
  vi.stubEnv("VITEHUB_GITHUB_APP_ID", "123");
  vi.stubEnv("VITEHUB_GITHUB_PRIVATE_KEY", "key");
  vi.stubEnv("VITEHUB_GITHUB_INSTALLATION_ID", "456");
  vi.stubEnv("VITEHUB_GITHUB_APP_OWNER", "");
  await expect(readGitHubAppEnvironment()).rejects.toMatchObject({ code: "FORGE_INVALID_ENV", why: expect.stringContaining("VITEHUB_GITHUB_INSTALLATION_ID needs VITEHUB_GITHUB_APP_OWNER") });
  vi.stubEnv("VITEHUB_GITHUB_INSTALLATION_ID", "");
  vi.stubEnv("VITEHUB_GITHUB_APP_INSTALLATIONS", "{\"Acme\":\"7\"}");
  await expect(readGitHubAppEnvironment()).resolves.toMatchObject({ installations: { acme: 7 } });
  vi.stubEnv("VITEHUB_GITHUB_APP_INSTALLATIONS", "[7]");
  await expect(readGitHubAppEnvironment()).rejects.toMatchObject({ code: "FORGE_INVALID_ENV" });
});

it("names a missing webhook secret at startup with the App settings present", async () => {
  vi.stubEnv("VITEHUB_GITHUB_APP_ID", "123");
  vi.stubEnv("VITEHUB_GITHUB_PRIVATE_KEY", "key");
  vi.stubEnv("VITEHUB_GITHUB_WEBHOOK_SECRET", "");
  await expect(readGitHubAppEnvironment({}, { webhookSecret: true })).rejects.toMatchObject({ code: "PRESETS_BABYSITTER_ENV_MISSING", message: expect.stringContaining("without VITEHUB_GITHUB_WEBHOOK_SECRET.") });
  vi.stubEnv("VITEHUB_GITHUB_WEBHOOK_SECRET", "secret");
  await expect(readGitHubAppEnvironment({}, { webhookSecret: true })).resolves.toMatchObject({ appId: 123 });
});

it("creates the filter labels that a repository lacks", async () => {
  const requests: string[] = [];
  const github = {
    async forge({ repository }: { repository?: string }) {
      if (repository === "acme/down") throw new Error("no installation");
      return {
        async request(method: string, path: string, { body }: { body: { name: string } }) {
          requests.push(`${method} ${path} ${body.name}`);
          if (body.name === "babysitter:skip" && repository === "acme/app") throw Object.assign(new Error("exists"), { status: 422 });
          return {};
        },
      };
    },
  } as unknown as Parameters<typeof ensureBabysitterLabels>[0];
  await expect(ensureBabysitterLabels(github, ["acme/app", "acme/other", "acme/down"], ["babysitter:skip"])).resolves.toEqual({
    created: ["acme/other:babysitter:skip"],
    failed: ["acme/down:babysitter:skip"],
  });
  expect(requests).toEqual(["POST /repos/acme/app/labels babysitter:skip", "POST /repos/acme/other/labels babysitter:skip"]);
});

it("starts without a repository allow list and reaches the GitHub App setup", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "vitehub-babysitter-installations-"));
  roots.push(dataDir);
  vi.stubEnv("VITEHUB_GITHUB_APP_ID", "");
  vi.stubEnv("VITEHUB_GITHUB_PRIVATE_KEY", "");
  vi.stubEnv("VITEHUB_GITHUB_PRIVATE_KEY_PATH", "");
  await expect(createBabysitterProcessHost({
    agent: { options: { filter: { repository: { deny: ["acme/private"] } }, concurrency: 1 } },
    dataDir,
  } as Parameters<typeof createBabysitterProcessHost>[0])).rejects.toMatchObject({ code: "PRESETS_BABYSITTER_ENV_MISSING", message: expect.stringContaining("VITEHUB_GITHUB_APP_ID") });
});
