import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { tempDir } from "./support/env.ts";

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, "../../..");

it("schedules the docs dependency graph without an Agent/Env cycle", async () => {
  const root = await tempDir("vitehub-env-graph-");
  await writeFile(join(root, "package.json"), JSON.stringify({ private: true }));
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
  const entries = await readdir(join(repoRoot, "packages"), { withFileTypes: true });
  for (const entry of entries.filter(entry => entry.isDirectory())) {
    const manifest = JSON.parse(await readFile(join(repoRoot, "packages", entry.name, "package.json"), "utf8"));
    manifest.scripts = { "identity-graph-check": 'node -e ""' };
    const dir = join(root, "packages", entry.name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  }
  const { stderr } = await execFileAsync(process.execPath, [
    fileURLToPath(import.meta.resolve("vite-plus/bin")),
    "run", "--filter", "@vite-hub/agent...", "--filter", "@vite-hub/ui...", "identity-graph-check",
  ], { cwd: root, timeout: 20_000 });
  expect(stderr).not.toContain("Cycle dependency detected");
}, 30_000);
