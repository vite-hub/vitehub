import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

it("returns the Sandbox Task code when the Durable Object has no Container, across Durable Object RPC", async () => {
  const bundle = await build({
    bundle: true,
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:*", "node:*"],
    format: "esm",
    platform: "neutral",
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `
        import { DurableObject } from "cloudflare:workers";
        import { createCloudflareSandboxDurableObject } from "../src/internal/cloudflare-durable-object.ts";
        import { checkCloudflareSandbox } from "../src/cloudflare.ts";
        import { resolveCloudflareSandbox } from "../src/internal/cloudflare.ts";
        import { toSandboxTaskError } from "../src/task/runtime/error-normalization.ts";
        export class Sandbox extends createCloudflareSandboxDurableObject({
          DurableObject, Files: class {}, SandboxFileError: { is: () => false },
        }) {}
        export default {
          async fetch(request, env) {
            const started = Date.now();
            try {
              if (new URL(request.url).pathname === "/check") await checkCloudflareSandbox(env.SANDBOX);
              const sandbox = await resolveCloudflareSandbox({ namespace: env.SANDBOX, sandboxId: "test" }, []);
              const session = await sandbox.open();
              await session.exec("true");
              return new Response("no error");
            } catch (error) {
              return Response.json({ code: error.code, taskCode: toSandboxTaskError(error).code, ms: Date.now() - started });
            }
          },
        };
      `,
    },
    write: false,
  });
  const worker = new Miniflare({
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { SANDBOX: "Sandbox" },
    modules: true,
    script: bundle.outputFiles![0]!.text,
  });
  try {
    for (const path of ["/", "/check"]) {
      const response = await worker.dispatchFetch(`https://example.com${path}`);
      const body = await response.json() as { code: string, ms: number, taskCode: string };
      expect(body).toMatchObject({ code: "SANDBOX_CLOUDFLARE_CONTAINER_MISSING", taskCode: "SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING" });
      expect(body.ms).toBeLessThan(5_000);
    }
  } finally {
    await worker.dispose();
  }
}, 30_000);
