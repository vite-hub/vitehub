import { execFileSync } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { zipFiles } from "@vite-hub/ui/playground";
import { stringify } from "yaml";
import { initTemplateInfo, templateDeclinedBuilds, templateManifest, templateVersion, type BundledTemplate } from "../../../packages/cli/src/setup/init-template.ts";

export async function templateArchive(docsRoot: string, name: BundledTemplate) {
  const cwd = resolve(docsRoot, "../templates", initTemplateInfo[name].framework, name);
  const paths = execFileSync("git", ["ls-files", "-z", "--cached", "--", "."], { cwd, encoding: "utf8" }).split("\0").filter(Boolean);
  const files: Record<string, string | Uint8Array> = {};
  for (const path of paths) {
    const file = resolve(cwd, path);
    if (!(await lstat(file)).isFile()) continue;
    files[path] = path === "package.json"
      ? templateManifest(await readFile(file, "utf8"), name, templateVersion())
      : await readFile(file);
  }
  files["pnpm-workspace.yaml"] ??= stringify({ allowBuilds: Object.fromEntries(templateDeclinedBuilds[name].map((id) => [id, false])) });
  return zipFiles(files, name);
}
