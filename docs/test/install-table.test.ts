import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { installTablePaths, readDrizzleVersion, replaceInstallTable } from "../scripts/install-table.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const regenerate = "Run node docs/scripts/install-table.mjs";

async function markdownFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile() && entry.name.endsWith(".md")).map(entry => join(entry.parentPath, entry.name));
}

describe("feature package tables", () => {
  it.each(installTablePaths)("keeps %s in sync with the feature catalog", async (path) => {
    const source = await readFile(resolve(repoRoot, path), "utf8");

    expect(replaceInstallTable(source, await readDrizzleVersion(), path), regenerate).toBe(source);
  });

  it("names the Drizzle version of the workspace catalog and no other", async () => {
    const drizzle = await readDrizzleVersion();
    const readmes = (await readdir(resolve(repoRoot, "packages"))).map(name => join(repoRoot, "packages", name, "README.md"));
    const files = [...(await markdownFiles(resolve(repoRoot, "docs/content"))), ...readmes];
    const sources = await Promise.all(files.map(async file => [file, await readFile(file, "utf8").catch(() => "")] as const));
    const pinned = sources.flatMap(([file, source]) =>
      [...source.matchAll(/drizzle-(?:orm|kit)@([^\s`,;)|"']+)/g)]
        .filter(([, version]) => version !== drizzle)
        .map(([match]) => `${file.replace(`${repoRoot}/`, "")}: ${match}`));

    expect(pinned, `Drizzle is ${drizzle} in pnpm-workspace.yaml`).toEqual([]);
  }, 30_000);
});
