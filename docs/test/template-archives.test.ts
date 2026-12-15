import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { expect, it } from "vitest";
import { readFromProject, writeFromProject } from "../../packages/cli/src/setup/init-from.ts";
import { templateVersion } from "../../packages/cli/src/setup/init-template.ts";
import { cmsCli } from "../app/components/landing/cms-availability";
import { templateArchive } from "../modules/vitehub-docs/templates.ts";

it("opens the CMS archive with init --from and keeps the seed and covers byte for byte", async () => {
  const docsRoot = resolve(import.meta.dirname, "..");
  const source = resolve(docsRoot, "../templates/nuxt/cms");
  const rootDir = await mkdtemp(resolve(tmpdir(), "vitehub-cms-archive-"));
  try {
    await writeFile(resolve(rootDir, "cms.zip"), await templateArchive(docsRoot, "cms"));
    const project = await readFromProject("cms.zip", { rootDir });
    expect(project.installSkippedReason).toContain("Local zip archives");
    const app = resolve(rootDir, "journal");
    await writeFromProject(project, app, "journal");
    for (const path of ["server/seed.json", "public/images/cms/sail.webp", "public/images/cms/terns.webp", "public/images/cms/coast.webp"]) {
      expect(await readFile(resolve(app, path))).toEqual(await readFile(resolve(source, path)));
    }
    const manifest = JSON.parse(await readFile(resolve(app, "package.json"), "utf8"));
    expect(cmsCli).toBe(`npx create-vitehub@${templateVersion()} journal`);
    expect(manifest).toMatchObject({ name: "journal", dependencies: { "vite-hub": templateVersion(), "@vite-hub/cms": templateVersion() } });
    expect(await readFile(resolve(app, "pnpm-workspace.yaml"), "utf8")).toContain("esbuild: false");
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
