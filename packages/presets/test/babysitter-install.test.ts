import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { createBabysitterInstaller, pnpmInstallKey } from "../src/babysitter/install.ts";
import { sweepBabysitterWorkspaces } from "../src/babysitter/host.ts";
import { tempDir } from "./support/git.ts";

const directory = (name: string) => tempDir(`vitehub-babysitter-${name}-`);

async function fakePnpm() {
  const bin = await directory("bin");
  await writeFile(join(bin, "pnpm"), `#!/bin/sh
echo "$PWD $*" >> "${join(bin, "calls")}"
case "$*" in *--offline*) [ -f "${join(bin, "fail-offline")}" ] && exit 1; exit 0;; esac
sleep "$(cat "${join(bin, "delay")}" 2>/dev/null || echo 0)"
mkdir -p node_modules/pkg packages/a/node_modules/dep
echo installed > node_modules/pkg/index.js
echo dep > packages/a/node_modules/dep/index.js
`, { mode: 0o755 });
  const calls = async () => (await readFile(join(bin, "calls"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  return { bin, env: { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, GH_TOKEN: "host-secret" }, calls };
}

async function workspace(lockfile = "lockfileVersion: '9.0'\n") {
  const cwd = await directory("workspace");
  await writeFile(join(cwd, "pnpm-lock.yaml"), lockfile);
  await writeFile(join(cwd, "package.json"), "{}\n");
  return cwd;
}

const signal = () => new AbortController().signal;

it("does not execute repository lifecycle scripts during a detected npm install", async () => {
  const cwd = await directory("npm-scripts");
  await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "script-test", version: "1.0.0", scripts: { preinstall: "node -e \"require('fs').writeFileSync('executed', 'yes')\"" } }));
  await writeFile(join(cwd, "package-lock.json"), JSON.stringify({ name: "script-test", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "script-test", version: "1.0.0", hasInstallScript: true } } }));
  const install = createBabysitterInstaller({ cache: false });
  expect(await install(cwd, signal())).toMatchObject({ ok: true });
  expect(await readdir(cwd)).not.toContain("executed");
});

describe.runIf(process.platform === "linux")("Babysitter dependency install cache", () => {
  it("installs on a miss, restores isolated trees on a hit and reinstalls when verification fails", async () => {
    const pnpm = await fakePnpm();
    const cache = await directory("cache");
    const install = createBabysitterInstaller({ cache: { directory: cache } }, pnpm.env, "test/repo");

    const first = await workspace();
    expect(await install(first, signal())).toMatchObject({ ok: true, cache: "miss", command: "pnpm install --frozen-lockfile --prefer-offline --ignore-scripts --ignore-pnpmfile --package-import-method=clone-or-copy" });
    const key = await pnpmInstallKey(first, "test/repo");
    expect(JSON.parse(await readFile(join(cache, key, "trees.json"), "utf8"))).toEqual(expect.arrayContaining(["node_modules", join("packages", "a", "node_modules")]));

    await writeFile(join(first, "node_modules/pkg/index.js"), "poisoned");
    const second = await workspace();
    const hit = await install(second, signal());
    expect(hit).toMatchObject({ ok: true, cache: "hit", command: "pnpm install --frozen-lockfile --offline --ignore-scripts --ignore-pnpmfile --package-import-method=clone-or-copy" });
    expect(await readFile(join(second, "node_modules/pkg/index.js"), "utf8")).toBe("installed\n");
    await writeFile(join(second, "node_modules/pkg/index.js"), "also poisoned");
    expect(await readFile(join(cache, key, "files/node_modules/pkg/index.js"), "utf8")).toBe("installed\n");
    expect(hit?.restoreMs).toBeGreaterThanOrEqual(0);
    expect(hit?.saveMs).toBeUndefined();
    const restored = await stat(join(second, "packages", "a", "node_modules", "dep", "index.js"));
    expect(restored.ino).not.toBe((await stat(join(first, "packages", "a", "node_modules", "dep", "index.js"))).ino);

    await writeFile(join(pnpm.bin, "fail-offline"), "");
    const third = await workspace();
    expect(await install(third, signal())).toMatchObject({ ok: true, cache: "verify-failed", command: "pnpm install --frozen-lockfile --prefer-offline --ignore-scripts --ignore-pnpmfile --package-import-method=clone-or-copy" });
    expect(await readFile(join(third, "node_modules", "pkg", "index.js"), "utf8")).toBe("installed\n");
    expect((await pnpm.calls()).filter(call => call.startsWith(third))).toHaveLength(2);
  });

  it("caches validated Corepack commands without importing ambient host credentials", async () => {
    const pnpm = await fakePnpm();
    await writeFile(join(pnpm.bin, "corepack"), `#!/bin/sh\n[ -z "$GH_TOKEN" ] || exit 9\nshift\nexec "${join(pnpm.bin, "pnpm")}" "$@"\n`, { mode: 0o755 });
    const install = createBabysitterInstaller({ cache: { directory: await directory("prepared-cache") } }, pnpm.env);
    const prepared = {
      command: ["corepack", "pnpm@10.34.6", "install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"],
      env: { PATH: pnpm.env.PATH, HOME: await directory("install-home") },
      fingerprint: "validated-inputs",
    };
    const first = await workspace();
    expect(await install(first, signal(), undefined, "test/repo", prepared)).toMatchObject({ ok: true, cache: "miss" });
    await writeFile(join(first, "node_modules/pkg/index.js"), "modified after install");
    const second = await workspace();
    expect(await install(second, signal(), undefined, "test/repo", prepared)).toMatchObject({ ok: true, cache: "hit" });
    expect(await readFile(join(second, "node_modules/pkg/index.js"), "utf8")).toBe("installed\n");
    expect((await pnpm.calls()).at(-1)).toContain("--offline");
    expect(await install(await workspace(), signal(), undefined, "test/repo", { ...prepared, fingerprint: "changed-local-source" })).toMatchObject({ ok: true, cache: "miss" });
  });

  it("separates repositories and workspace manifests", async () => {
    const cwd = await workspace();
    const before = await pnpmInstallKey(cwd, "one/repo");
    expect(await pnpmInstallKey(cwd, "two/repo")).not.toBe(before);
    await mkdir(join(cwd, "packages/a"), { recursive: true });
    await writeFile(join(cwd, "packages/a/package.json"), '{"name":"a"}');
    expect(await pnpmInstallKey(cwd, "one/repo")).not.toBe(before);
  });

  it("keys the cache by the install inputs and keeps the most recently used entries", async () => {
    const pnpm = await fakePnpm();
    const cache = await directory("cache");
    const install = createBabysitterInstaller({ cache: { directory: cache, entries: 1 } }, pnpm.env, "test/repo");
    const first = await workspace();
    await install(first, signal());
    const changed = await workspace("lockfileVersion: '9.0'\nimporters: {}\n");
    await mkdir(join(changed, "patches"));
    expect(await pnpmInstallKey(changed, "test/repo")).not.toBe(await pnpmInstallKey(first, "test/repo"));
    expect(await install(changed, signal())).toMatchObject({ cache: "miss" });
    expect((await readdir(cache)).filter(name => /^[a-f0-9]{32}$/.test(name))).toEqual([await pnpmInstallKey(changed, "test/repo")]);
  });

  it("runs one install per key at a time; later passes wait and restore its trees", async () => {
    const pnpm = await fakePnpm();
    await writeFile(join(pnpm.bin, "delay"), "0.3");
    const install = createBabysitterInstaller({ cache: { directory: await directory("cache") } }, pnpm.env, "test/repo");
    const [left, right] = [await workspace(), await workspace()];
    const results = await Promise.all([install(left, signal()), install(right, signal())]);
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    expect(results.map(result => result?.cache).sort()).toEqual(["hit", "miss"]);
    expect(results.find(result => result?.cache === "hit")?.waitMs).toBeGreaterThan(100);
    expect((await pnpm.calls()).filter(call => !call.includes("--offline"))).toHaveLength(1);
  });

  it("releases waiting passes when the first install is aborted", async () => {
    const pnpm = await fakePnpm();
    await writeFile(join(pnpm.bin, "delay"), "5");
    const install = createBabysitterInstaller({ cache: { directory: await directory("cache") } }, pnpm.env, "test/repo");
    const controller = new AbortController();
    const first = install(await workspace(), controller.signal);
    await new Promise(resolve => setTimeout(resolve, 100));
    const waiting = install(await workspace(), signal());
    await new Promise(resolve => setTimeout(resolve, 100));
    await writeFile(join(pnpm.bin, "delay"), "0");
    controller.abort();
    await expect(first).rejects.toThrow();
    expect(await waiting).toMatchObject({ ok: true, cache: "miss" });
  });

  it("passes only a scrubbed environment and skips the cache for a custom command or cache: false", async () => {
    const pnpm = await fakePnpm();
    const cache = await directory("cache");
    const report = join(pnpm.bin, "env.json");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(report)}, JSON.stringify(process.env))`;
    const custom = createBabysitterInstaller({ command: process.execPath, args: ["-e", script], cache: { directory: cache } }, pnpm.env, "test/repo");
    expect(await custom(await workspace(), signal(), "--max-old-space-size=1024")).toMatchObject({ ok: true });
    const env = JSON.parse(await readFile(report, "utf8"));
    expect(env).toMatchObject({ CI: "1", NODE_OPTIONS: "--max-old-space-size=1024" });
    expect(env).not.toHaveProperty("GH_TOKEN");
    const disabled = createBabysitterInstaller({ cache: false }, pnpm.env, "test/repo");
    const record = await disabled(await workspace(), signal());
    expect(record).toMatchObject({ ok: true });
    expect(record?.cache).toBeUndefined();
    expect(await readdir(cache)).toEqual([]);
  });

  it("uses an environment-selected cache directory on any filesystem", async () => {
    const pnpm = await fakePnpm();
    const cache = await directory("default-cache");
    const install = createBabysitterInstaller(true, { ...pnpm.env, BABYSITTER_INSTALL_CACHE: cache }, "test/repo");
    expect((await install(await workspace(), signal()))?.cache).toBe("miss");
    expect(await readdir(cache)).toHaveLength(1);
  });

  it("produces a bit-for-bit identical pnpmInstallKey digest to sequential DFS localeCompare order", async () => {
    const cwd = await workspace("lockfileVersion: '9.0'\n");
    await writeFile(join(cwd, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
    await writeFile(join(cwd, ".npmrc"), "hoist=true\n");
    for (const rel of [
      "a/package.json",
      "a/.npmrc",
      "a/nested/package.json",
      "é/package.json",
      "e\u0301/package.json",
      "e\u0301/z/package.json",
      "é/a/package.json",
      "packages/b/package.json",
      "packages/a-1/package.json",
      "z/package.json",
      "patches/foo@1.0.0.patch",
      "patches/nested/bar@2.0.0.patch",
      ".git/package.json",
      "node_modules/ignored/package.json",
    ]) {
      const full = join(cwd, rel);
      await mkdir(join(full, ".."), { recursive: true });
      await writeFile(full, `content:${rel}\n`);
    }

    const referenceKey = async (dir: string, repo: string) => {
      const hash = createHash("sha256").update("isolated-v2\0").update(repo).update("\0").update(process.version);
      for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", ".npmrc"]) {
        hash.update(`\0${file}\0`).update(await readFile(join(dir, file)).catch(() => ""));
      }
      const walk = async (current: string): Promise<void> => {
        for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
          if ([".git", "node_modules"].includes(entry.name)) continue;
          const full = join(current, entry.name);
          if (entry.isDirectory()) await walk(full);
          else if (entry.name === "package.json" || entry.name === ".npmrc") {
            hash.update(`\0${relative(dir, full)}\0`).update(await readFile(full));
          }
        }
      };
      await walk(dir);
      const patches = await readdir(join(dir, "patches"), { recursive: true, withFileTypes: true }).catch(() => []);
      for (const file of patches.filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort()) {
        hash.update(`\0${relative(dir, file)}\0`).update(await readFile(file));
      }
      return hash.digest("hex").slice(0, 32);
    };

    expect(await pnpmInstallKey(cwd, "vite-hub/vitehub")).toBe(await referenceKey(cwd, "vite-hub/vitehub"));
  });

  it("saves and restores many workspace node_modules trees concurrently with independent inodes", async () => {
    const bin = await directory("multi-tree-bin");
    await writeFile(join(bin, "pnpm"), `#!/bin/sh
case "$*" in *--offline*) exit 0;; esac
mkdir -p node_modules/root
echo root > node_modules/root/index.js
for i in 1 2 3 4 5 6 7 8 9 10; do
  mkdir -p "packages/p$i/node_modules/dep"
  echo "pkg-$i" > "packages/p$i/node_modules/dep/index.js"
done
`, { mode: 0o755 });
    const cache = await directory("multi-tree-cache");
    const install = createBabysitterInstaller({ cache: { directory: cache } }, { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME }, "test/multi");
    const first = await workspace();
    const second = await workspace();
    expect(await install(first, signal())).toMatchObject({ ok: true, cache: "miss" });
    expect(await install(second, signal())).toMatchObject({ ok: true, cache: "hit" });
    for (let i = 1; i <= 10; i++) {
      const target = join(second, `packages/p${i}/node_modules/dep/index.js`);
      expect(await readFile(target, "utf8")).toBe(`pkg-${i}\n`);
      expect((await stat(target)).ino).not.toBe((await stat(join(first, `packages/p${i}/node_modules/dep/index.js`))).ino);
    }
  });
});

describe("Babysitter workspace sweep", () => {
  it("removes stale pass workspaces only from a temporary directory inside the service directory", async () => {
    const service = await directory("service");
    const root = join(service, "tmp");
    await mkdir(root);
    const stale = ["vitehub-provider-Ab12Cd", "vitehub-provider-launch-Ab12Cd", "vitehub-provider-tmp-Ab12Cd", "vitehub-provider-inspection-Ab12Cd", "vitehub-baseline-Xy34Zw", "vitehub-acme-app-pr-12-Qw56Er", "vitehub-acme-app-pr-12-Lw8tRS.cleanup-3579482-1791255698992", "t3-provider-runtime-Rt78Yu"];
    const kept = ["vitehub-provider-output-Ab12Cd", "vitehub-browser-Ab12Cd", "notes"];
    for (const name of [...stale, ...kept]) await mkdir(join(root, name));
    await writeFile(join(root, "vitehub-acme-app-pr-12-Qw56Er.meta.json"), "{}");
    const old = new Date(Date.now() - 60_000);
    for (const name of await readdir(root)) await utimes(join(root, name), old, old);
    await mkdir(join(root, "vitehub-provider-New123"));
    await mkdir(join(root, "vitehub-provider-tmp-New123"));
    const startedAt = Date.now() - 1000;

    expect(await sweepBabysitterWorkspaces(root, startedAt, await directory("elsewhere"))).toBe(0);
    expect(await sweepBabysitterWorkspaces(root, startedAt, service)).toBe(stale.length + 1);
    expect((await readdir(root)).sort()).toEqual([...kept, "vitehub-provider-New123", "vitehub-provider-tmp-New123"].sort());
  });
});
