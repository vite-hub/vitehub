import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { env } from "@vite-hub/env";
import { createRuntimeEnvRegistry } from "@vite-hub/env/vite";
import { createBuilder } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { renderEnvStartCheck } from "../src/env-start-check-vite.ts";
import { vitehub } from "../src/index.ts";

let root: string;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (!address || typeof address === "string") throw new TypeError("Expected a TCP address.");
  return address.port;
}

async function startBuiltServer(serverEnv: Record<string, string>): Promise<{ output: string; status: number }> {
  const port = await freePort();
  const { START_CHECK_TOKEN: _token, ...hostEnv } = process.env;
  const server = spawn(process.execPath, [join(root, ".output/server/index.mjs")], {
    cwd: root,
    env: { ...hostEnv, ...serverEnv, HOST: "127.0.0.1", PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  server.stdout.on("data", (chunk: Buffer) => (output += chunk));
  server.stderr.on("data", (chunk: Buffer) => (output += chunk));
  try {
    const deadline = Date.now() + 15_000;
    while (true) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/ping`);
        return { output, status: response.status };
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((done) => setTimeout(done, 100));
      }
    }
  } finally {
    server.kill();
  }
}

describe("renderEnvStartCheck", () => {
  const required = createRuntimeEnvRegistry({ token: env({ secret: true, source: env.source("START_CHECK_TOKEN") }) });

  it("checks at start on Node and on the first request on Cloudflare without statically importing the Env runtime", () => {
    const node = renderEnvStartCheck(required, "node");
    expect(node).not.toMatch(/^import\b/m);
    expect(node).toContain("import(");
    expect(node).toContain("warnMissingServerEnv(registry)");
    const cloudflare = renderEnvStartCheck(required, "cloudflare");
    expect(cloudflare).not.toMatch(/^import\b/m);
    expect(cloudflare).toContain(`nitroApp.hooks.hook("request"`);
    expect(cloudflare).toContain("import(");
    expect(cloudflare).toContain("warnMissingServerEnv(registry, event)");
  });

  it("loads no Env runtime when no value is required", () => {
    const optional = createRuntimeEnvRegistry({
      region: env({ default: "eu", source: env.source("START_CHECK_REGION") }),
      webhook: env({ optional: true, source: env.source("START_CHECK_WEBHOOK") }),
    });
    for (const registry of [undefined, optional]) {
      expect(renderEnvStartCheck(registry, "node")).toBe("export default function viteHubEnvStartCheckPlugin() {}\n");
    }
  });

  it("collects required groups inside a namespace that has a child named source", () => {
    const nested = createRuntimeEnvRegistry({
      storage: {
        source: env({ source: env.source("START_CHECK_STORAGE_SOURCE") }),
        token: env({ secret: true, source: env.source("START_CHECK_STORAGE_TOKEN") }),
      },
    });
    const rendered = renderEnvStartCheck(nested, "cloudflare");
    expect(rendered).toContain("START_CHECK_STORAGE_SOURCE");
    expect(rendered).toContain("START_CHECK_STORAGE_TOKEN");
  });
});

describe("a Node build", () => {
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "vitehub-env-start-check-"));
    await mkdir(join(root, "server/api"), { recursive: true });
    await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(root, "node_modules"), "dir");
    await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module" }));
    await writeFile(join(root, "server/api/ping.get.ts"), `export default () => ({ ok: true })\n`);
    await writeFile(join(root, "provider.mjs"), `if (!process.env.START_CHECK_PROVIDER_URL) throw new Error("Provider evaluated at startup");\nexport default { read: () => ({}) };\n`);
    const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown };
    const builder = await createBuilder({
      logLevel: "silent",
      nitro: { prerender: { routes: ["/api/ping"], failOnError: true } },
      plugins: [
        nitro() as never,
        vitehub({ host: "node", env: {
          providers: { vault: "./provider.mjs" },
          server: {
            token: env({ secret: true, source: env.source("START_CHECK_TOKEN") }),
            vault: env({ optional: true, source: env.provider("vault", "token") }),
          },
        } }),
      ],
      root,
    });
    await builder.buildApp();
  }, 120_000);

  afterAll(async () => {
    if (root) await rm(root, { force: true, recursive: true, maxRetries: 3 });
  });

  it("warns once at start for a missing required value and still serves", async () => {
    const result = await startBuiltServer({});
    expect(result.status).toBe(200);
    expect(result.output.match(/ENV_SERVER_VALUES_MISSING/g)).toHaveLength(1);
    expect(result.output).toContain("env.server.token (set VITEHUB_TOKEN or START_CHECK_TOKEN)");
  }, 30_000);

  it("does not warn when the value is set", async () => {
    const result = await startBuiltServer({ START_CHECK_TOKEN: "set-in-the-host" });
    expect(result.status).toBe(200);
    expect(result.output).not.toContain("ENV_SERVER_VALUES_MISSING");
  }, 30_000);
});

it.for([".", "app"])("prerenders a route that reads Server Env with Vite root %s", { timeout: 120_000 }, async (dir, { onTestFinished }) => {
  const project = await mkdtemp(join(tmpdir(), "vitehub-env-prerender-"));
  const app = join(project, dir);
  onTestFinished(() => rm(project, { force: true, recursive: true, maxRetries: 3 }));
  await mkdir(join(app, "server/api"), { recursive: true });
  await symlink(resolve(import.meta.dirname, "../../../node_modules"), join(project, "node_modules"), "dir");
  await writeFile(join(project, "package.json"), JSON.stringify({ private: true, type: "module" }));
  await writeFile(join(app, "server/api/greeting.get.ts"), `import { useServerEnv } from "vite-hub/env"\nexport default () => useServerEnv().greeting\n`);
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown };
  const builder = await createBuilder({
    logLevel: "silent",
    nitro: { prerender: { routes: ["/api/greeting"], failOnError: true } },
    plugins: [nitro() as never, vitehub({ host: "node", env: { projectRoot: dir === "app" ? ".." : undefined, server: { greeting: env({ default: "hello", source: env.source("PRERENDER_GREETING") }) } } })],
    root: app,
  });
  await builder.buildApp();
  expect(await readFile(join(app, ".output/public/api/greeting"), "utf8")).toBe("hello");
});
