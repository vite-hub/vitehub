import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { docsWorkerFirst } from "../nuxt.config";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(resolve(tmpdir(), "worker-first-")); });
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("docs Worker routing", () => {
  it("serves snapshot parts and project manifests from static assets, so their _headers apply", async () => {
    for (const path of ["_nuxt/app.js", "_tutorials/snapshots/agent.abc.0.bin", "_tutorials/projects/playground.json", "playground.html", "templates/agent.html"]) {
      await mkdir(resolve(dir, path, ".."), { recursive: true });
      await writeFile(resolve(dir, path), "");
    }
    await writeFile(resolve(dir, "_headers"), "");

    const rules = await docsWorkerFirst(dir);
    const runsWorker = (path: string) => rules.some(rule => !rule.startsWith("!") && new RegExp(`^${rule.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(path));
    expect(runsWorker("/_tutorials/snapshots/agent.abc.0.bin")).toBe(false);
    expect(runsWorker("/_tutorials/projects/playground.json")).toBe(false);
    expect(runsWorker("/templates/agent")).toBe(true);
    expect(runsWorker("/playground")).toBe(true);
    expect(runsWorker("/_headers")).toBe(true);
  });
});
