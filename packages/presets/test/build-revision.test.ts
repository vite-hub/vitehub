import { test } from "vitest";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { presetsBuildRevision } from "../src/internal/build-revision.ts";
import { tempDir, writeFiles } from "./support/git.ts";

test("the package build revision tracks source changes with an unchanged manifest version", async () => {
  const root = await tempDir("agent-build-revision-");
  await writeFiles(root, {
    "package.json": JSON.stringify({ version: "0.0.4" }),
    "src/internal/provider.ts": "export const repaired = false;",
  });
  const source = join(root, "src", "internal", "provider.ts");
  const original = presetsBuildRevision(root);
  assert.equal(presetsBuildRevision(root), original, "a restart or unchanged rebuild must not wake work again");
  await writeFiles(root, { "test/provider.test.ts": "// Test-only changes are not a worker release." });
  assert.equal(presetsBuildRevision(root), original);
  await writeFile(source, "export const repaired = true;");
  const repaired = presetsBuildRevision(root);
  assert.notEqual(repaired, original);
  assert.equal(presetsBuildRevision(root), repaired);
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "0.0.4", dependencies: { provider: "2.0.0" } }));
  assert.notEqual(presetsBuildRevision(root), repaired, "provider dependency updates must change the revision too");
});

for (const changed of ['lockfile', 'catalog', 'bundled source', 'transitive source', 'build config', 'shared build tsconfig']) {
  test(`the recovery revision tracks resolved workspace ${changed} changes`, async () => {
    const workspace = await tempDir('agent-workspace-revision-');
    const root = join(workspace, 'packages', 'agent');
    const workspaceFiles: Record<string, string> = {
      'pnpm-workspace.yaml': 'packages: [packages/*]\ncatalog: { provider: 1.0.0 }\n',
      'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
      'packages/agent/vite.config.ts': 'export default { pack: {} };',
    };
    for (const name of ['agent', 'internal', 'runtime', 'unrelated']) {
      workspaceFiles[`packages/${name}/src/index.ts`] = 'export const fixed = false;';
      workspaceFiles[`packages/${name}/package.json`] = JSON.stringify({
        name: `@vite-hub/${name}`, version: '0.0.4',
        ...(name === 'agent' ? { devDependencies: { '@vite-hub/internal': 'workspace:*' } } : {}),
        ...(name === 'internal' ? { dependencies: { '@vite-hub/runtime': 'workspace:*' } } : {}),
      });
    }
    await writeFiles(workspace, workspaceFiles);
    const original = presetsBuildRevision(root);
    await writeFile(join(workspace, 'packages', 'unrelated', 'src', 'index.ts'), 'export const fixed = true;');
    assert.equal(presetsBuildRevision(root), original, 'unreferenced sibling sources are not a worker release');
    const files: Record<string, string> = {
      lockfile: join(workspace, 'pnpm-lock.yaml'),
      catalog: join(workspace, 'pnpm-workspace.yaml'),
      'bundled source': join(workspace, 'packages', 'internal', 'src', 'index.ts'),
      'transitive source': join(workspace, 'packages', 'runtime', 'src', 'index.ts'),
      'build config': join(root, 'vite.config.ts'),
      'shared build tsconfig': join(workspace, 'tsconfig.build.base.json'),
    };
    await writeFile(files[changed]!, 'changed resolved build input');
    assert.notEqual(presetsBuildRevision(root), original);
    assert.equal(presetsBuildRevision(root), presetsBuildRevision(root), 'unchanged rebuilds retain their revision');
  });
}
