import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

it("transfers generated process logs across a Workers Durable Object RPC boundary", async () => {
  const bundle = await build({
    bundle: true,
    external: ["cloudflare:*"],
    format: "esm",
    platform: "neutral",
    stdin: {
      resolveDir: import.meta.dirname,
      contents: `
        import { DurableObject } from "cloudflare:workers";
        import { createCloudflareSandboxDurableObject } from "../src/internal/cloudflare-durable-object.ts";
        const Implementation = createCloudflareSandboxDurableObject({
          DurableObject: class {}, Files: class {}, SandboxFileError: { is: () => false },
        });
        export class Sandbox extends DurableObject {
          async execWithInput(stdin) {
            let finish;
            const result = new Promise(resolve => finish = resolve);
            const written = [];
            const container = {
              running: true,
              async exec(command, options) {
                if (options.stdin !== "pipe" || command[0] !== "timeout" || command[2] !== "180s") throw new Error("missing stdin pipe or exec deadline");
                return {
                  output: () => result,
                  stdin: new WritableStream({
                    write(chunk) { written.push(...chunk); },
                    close() {
                      const stdout = new Uint8Array(1024 * 1024 + 1);
                      stdout.set(written);
                      finish({ exitCode: 3, stdout: stdout.buffer, stderr: new TextEncoder().encode("warning").buffer });
                    },
                  }),
                };
              },
            };
            return await new Implementation({ container }, {}).exec("command", { stdin, timeout: 180_000 });
          }
          async logs() {
            const encode = text => new TextEncoder().encode(text);
            const container = {
              running: true,
              async exec() {
                return {
                  exitCode: Promise.resolve(0),
                  stdout: new ReadableStream({ start(c) { c.enqueue(encode("output")); c.close(); } }),
                  stderr: new ReadableStream({ start(c) { c.enqueue(encode("warning")); c.close(); } }),
                };
              },
            };
            const sandbox = new Implementation({ container }, {});
            const process = await sandbox.startProcess("short-command");
            const stream = await sandbox.streamProcessLogs(process.id);
            // RPC documents a byte source even on runtimes that also accept default streams.
            const reader = stream.getReader({ mode: "byob" });
            reader.releaseLock();
            return stream;
          }
        }
        export default {
          async fetch(request, env) {
            const sandbox = env.SANDBOX.get(env.SANDBOX.idFromName("test"));
            if (new URL(request.url).pathname === "/exec") {
              const { exitCode, stderr, stdout } = await sandbox.execWithInput(Uint8Array.of(0, 65));
              return Response.json({ exitCode, stderr, length: stdout.length, prefix: stdout.slice(0, 2) });
            }
            return new Response(await sandbox.logs());
          },
        };
      `,
    },
    write: false,
  });
  const worker = new Miniflare({
    compatibilityDate: "2026-07-30",
    durableObjects: { SANDBOX: "Sandbox" },
    modules: true,
    script: bundle.outputFiles![0]!.text,
  });
  try {
    const response = await worker.dispatchFetch("https://example.com/");
    const events = await response.text();
    expect(response.status).toBe(200);
    expect(events).toContain('"data":"output","type":"stdout"');
    expect(events).toContain('"data":"warning","type":"stderr"');
    expect(events).toContain('"exitCode":0,"type":"exit"');
    const exec = await worker.dispatchFetch("https://example.com/exec");
    expect(await exec.json()).toEqual({ exitCode: 3, stderr: "warning", length: 1024 * 1024 + 1, prefix: "\0A" });
  } finally {
    await worker.dispose();
  }
}, 30_000);
