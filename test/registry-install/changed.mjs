import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildRegistry } from "../../packages/ui/registry/registry.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const base = mkdtempSync(join(tmpdir(), "vitehub-registry-base-"));
const archive = execFileSync("git", ["-C", root, "archive", process.argv[2], "packages/ui", "packages/kit/src", "packages/internal/src/payload-text.ts"], { maxBuffer: 256 * 1024 * 1024 });
execFileSync("tar", ["-x", "-C", base], { input: archive });

const build = (checkout) => {
  const ui = join(checkout, "packages/ui");
  return buildRegistry({
    list: (directory) => existsSync(join(ui, directory)) ? readdirSync(join(ui, directory), { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name) : [],
    read: (path) => readFileSync(join(path.startsWith("node_modules/") ? join(root, "packages/ui") : ui, path), "utf8"),
  });
};

const changed = JSON.stringify(build(base)) !== JSON.stringify(build(root));
rmSync(base, { force: true, recursive: true });
console.log(`run=${changed}`);
