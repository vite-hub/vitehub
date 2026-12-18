import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGitHubInstallSnapshot, publishGitHubInstallSnapshot } from "../src/github/install-snapshot.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function checkoutFixture() {
  const root = await mkdtemp(join(tmpdir(), "vitehub-install-snapshot-"));
  roots.push(root);
  await mkdir(join(root, ".git"));
  return root;
}

describe("GitHub install snapshot", () => {
  it("copies workspace inputs with modes and verbatim symlinks while excluding generated outputs", async () => {
    const root = await checkoutFixture();
    await mkdir(join(root, "packages", "a", "bin"), { recursive: true });
    await mkdir(join(root, "packages", "a", "node_modules", "stale"), { recursive: true });
    await mkdir(join(root, "packages", "a", ".git"), { recursive: true });
    await mkdir(join(root, "node_modules", "root-stale"), { recursive: true });
    await mkdir(join(root, ".yarn", "cache"), { recursive: true });
    await mkdir(join(root, ".yarn", "releases"), { recursive: true });
    await mkdir(join(root, "sub", ".yarn", "cache"), { recursive: true });

    await writeFile(join(root, "package.json"), '{"name":"root"}\n');
    await writeFile(join(root, ".pnp.cjs"), "root-pnp\n");
    await writeFile(join(root, "packages", "a", ".pnp.cjs"), "nested-pnp\n");
    await writeFile(join(root, "packages", "a", "bin", "cli.js"), "#!/usr/bin/env node\n", { mode: 0o755 });
    await chmod(join(root, "packages", "a", "bin", "cli.js"), 0o755);
    await writeFile(join(root, "packages", "a", "node_modules", "stale", "index.js"), "old\n");
    await writeFile(join(root, "packages", "a", ".git", "config"), "nested-git\n");
    await writeFile(join(root, ".yarn", "cache", "pkg.zip"), "cache\n");
    await writeFile(join(root, ".yarn", "releases", "yarn.cjs"), "release\n");
    await writeFile(join(root, "sub", ".yarn", "cache", "keep.txt"), "nested-yarn-cache\n");
    await symlink("../missing-target", join(root, "packages", "a", "dangling-link"));

    const snapshot = await createGitHubInstallSnapshot(root);
    try {
      expect((await lstat(snapshot.directory)).mode & 0o777).toBe(0o700);
      expect(snapshot.managedDirectories).toEqual(new Set(["", join("packages", "a")]));
      expect(snapshot.identities.has("")).toBe(true);
      expect(snapshot.identities.has(join("packages", "a"))).toBe(true);
      expect(snapshot.identities.has(join("packages", "a", "node_modules"))).toBe(false);

      expect(await readFile(join(snapshot.directory, "package.json"), "utf8")).toBe('{"name":"root"}\n');
      await writeFile(join(root, "package.json"), '{"name":"mutated-after-snapshot"}\n');
      expect(await readFile(join(snapshot.directory, "package.json"), "utf8")).toBe('{"name":"root"}\n');
      expect((await lstat(join(snapshot.directory, "packages", "a", "bin", "cli.js"))).mode & 0o111).toBeTruthy();
      expect(await readlink(join(snapshot.directory, "packages", "a", "dangling-link"))).toBe("../missing-target");
      expect(await readFile(join(snapshot.directory, "packages", "a", ".pnp.cjs"), "utf8")).toBe("nested-pnp\n");
      expect(await readFile(join(snapshot.directory, ".yarn", "releases", "yarn.cjs"), "utf8")).toBe("release\n");
      expect(await readFile(join(snapshot.directory, "sub", ".yarn", "cache", "keep.txt"), "utf8")).toBe("nested-yarn-cache\n");

      for (const excluded of [".pnp.cjs", "node_modules", join("packages", "a", "node_modules"), join("packages", "a", ".git"), join(".yarn", "cache")]) {
        await expect(lstat(join(snapshot.directory, excluded))).rejects.toMatchObject({ code: "ENOENT" });
      }
    } finally {
      await snapshot.close();
    }
    await expect(lstat(snapshot.directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves directory modes in the snapshot", async () => {
    const root = await checkoutFixture();
    await mkdir(join(root, "private", "inner"), { recursive: true });
    await writeFile(join(root, "private", "inner", "file.txt"), "kept\n");
    await chmod(join(root, "private", "inner"), 0o700);
    await chmod(join(root, "private"), 0o750);

    const snapshot = await createGitHubInstallSnapshot(root);
    try {
      expect((await lstat(join(snapshot.directory, "private"))).mode & 0o7777).toBe(0o750);
      expect((await lstat(join(snapshot.directory, "private", "inner"))).mode & 0o7777).toBe(0o700);
      expect(await readFile(join(snapshot.directory, "private", "inner", "file.txt"), "utf8")).toBe("kept\n");
    } finally {
      await snapshot.close();
    }
  });

  it.each(["symlink", "file"] as const)("rejects a non-directory .yarn %s and cleans up the partial snapshot", async kind => {
    const root = await checkoutFixture();
    await writeFile(join(root, "package.json"), "{}\n");
    if (kind === "symlink") await symlink(tmpdir(), join(root, ".yarn"));
    else await writeFile(join(root, ".yarn"), "not a directory\n");

    await expect(createGitHubInstallSnapshot(root)).rejects.toMatchObject({ code: "PRESETS_YARN_OUTPUT_INVALID" });
    expect((await readdir(join(root, ".git"))).filter(name => name.startsWith("vitehub-dependency-snapshot-"))).toEqual([]);
  });

  it("publishes root and workspace outputs in one batch and removes obsolete workspace modules", async () => {
    const root = await checkoutFixture();
    const workspaces = Array.from({ length: 12 }, (_, index) => join("packages", `pkg-${index}`));
    for (const workspace of workspaces) {
      await mkdir(join(root, workspace), { recursive: true });
      await writeFile(join(root, workspace, "package.json"), JSON.stringify({ name: workspace }));
    }
    const obsolete = join("packages", "removed");
    await mkdir(join(root, obsolete, "node_modules", "old"), { recursive: true });
    await writeFile(join(root, obsolete, "node_modules", "old", "index.js"), "stale");

    const snapshot = await createGitHubInstallSnapshot(root);
    try {
      await mkdir(join(snapshot.directory, "node_modules", "root-dep"), { recursive: true });
      await writeFile(join(snapshot.directory, "node_modules", "root-dep", "index.js"), "root");
      for (const workspace of workspaces) {
        await mkdir(join(snapshot.directory, workspace, "node_modules", "dep"), { recursive: true });
        await writeFile(join(snapshot.directory, workspace, "node_modules", "dep", "index.js"), workspace);
      }

      await publishGitHubInstallSnapshot(snapshot);
    } finally {
      await snapshot.close();
    }

    expect(await readFile(join(root, "node_modules", "root-dep", "index.js"), "utf8")).toBe("root");
    for (const workspace of workspaces) {
      expect(await readFile(join(root, workspace, "node_modules", "dep", "index.js"), "utf8")).toBe(workspace);
    }
    await expect(lstat(join(root, obsolete, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects publishing when a workspace directory is replaced or removed during installation", async () => {
    const root = await checkoutFixture();
    const outside = await mkdtemp(join(tmpdir(), "vitehub-install-outside-"));
    roots.push(outside);
    await mkdir(join(root, "packages", "a"), { recursive: true });
    await mkdir(join(root, "packages", "b"), { recursive: true });

    const snapshot = await createGitHubInstallSnapshot(root);
    try {
      await mkdir(join(snapshot.directory, "packages", "a", "node_modules"), { recursive: true });
      await writeFile(join(snapshot.directory, "packages", "a", "node_modules", "index.js"), "new");
      await rename(join(root, "packages", "a"), join(root, "packages", "a-moved"));
      await symlink(outside, join(root, "packages", "a"));

      await expect(publishGitHubInstallSnapshot(snapshot)).rejects.toMatchObject({ code: "PRESETS_INSTALL_OUTPUT_CHANGED" });
      await expect(lstat(join(outside, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await snapshot.close();
    }

    const secondRoot = await checkoutFixture();
    await mkdir(join(secondRoot, "packages", "gone"), { recursive: true });
    const secondSnapshot = await createGitHubInstallSnapshot(secondRoot);
    try {
      await mkdir(join(secondSnapshot.directory, "packages", "gone", "node_modules"), { recursive: true });
      await rm(join(secondRoot, "packages", "gone"), { recursive: true, force: true });

      await expect(publishGitHubInstallSnapshot(secondSnapshot)).rejects.toMatchObject({ code: "PRESETS_INSTALL_OUTPUT_CHANGED" });
    } finally {
      await secondSnapshot.close();
    }

    const thirdRoot = await checkoutFixture();
    await mkdir(join(thirdRoot, "packages", "file-now"), { recursive: true });
    const thirdSnapshot = await createGitHubInstallSnapshot(thirdRoot);
    try {
      await mkdir(join(thirdSnapshot.directory, "packages", "file-now", "node_modules"), { recursive: true });
      await rm(join(thirdRoot, "packages", "file-now"), { recursive: true, force: true });
      await writeFile(join(thirdRoot, "packages", "file-now"), "not a directory\n");

      await expect(publishGitHubInstallSnapshot(thirdSnapshot)).rejects.toMatchObject({ code: "PRESETS_INSTALL_OUTPUT_CHANGED" });
    } finally {
      await thirdSnapshot.close();
    }
  });

  it("rejects publishing when .yarn becomes a symlink or an untracked output directory appears", async () => {
    const root = await checkoutFixture();
    const outside = await mkdtemp(join(tmpdir(), "vitehub-yarn-outside-"));
    roots.push(outside);
    const snapshot = await createGitHubInstallSnapshot(root);
    try {
      await mkdir(join(snapshot.directory, ".yarn", "cache"), { recursive: true });
      await writeFile(join(snapshot.directory, ".yarn", "cache", "pkg.zip"), "zip");
      await symlink(outside, join(root, ".yarn"));

      await expect(publishGitHubInstallSnapshot(snapshot)).rejects.toMatchObject({ code: "PRESETS_YARN_OUTPUT_INVALID" });
      await expect(lstat(join(outside, "cache"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await snapshot.close();
    }

    const secondRoot = await checkoutFixture();
    const secondSnapshot = await createGitHubInstallSnapshot(secondRoot);
    try {
      await mkdir(join(secondSnapshot.directory, "untracked", "node_modules"), { recursive: true });
      await expect(publishGitHubInstallSnapshot(secondSnapshot)).rejects.toMatchObject({ code: "PRESETS_INSTALL_OUTPUT_CHANGED" });
    } finally {
      await secondSnapshot.close();
    }
  });

  it("stops publishing immediately when the abort signal is already aborted", async () => {
    const root = await checkoutFixture();
    const snapshot = await createGitHubInstallSnapshot(root);
    try {
      await mkdir(join(snapshot.directory, "node_modules"), { recursive: true });
      await expect(publishGitHubInstallSnapshot(snapshot, AbortSignal.abort(new DOMException("Cancelled.", "AbortError")))).rejects.toThrow("Cancelled.");
      await expect(lstat(join(root, "node_modules"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await snapshot.close();
    }
  });
});
