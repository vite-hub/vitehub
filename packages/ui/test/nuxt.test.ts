import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { loadNuxt } from "nuxt";

import { componentNames } from "../src/component-names.ts";
import { viteHubUIIcons } from "../src/icons.ts";

describe("ViteHub UI Nuxt module", () => {
  it("registers icons, styles, runtime defaults, and public components without Nuxt UI", { timeout: 30_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-ui-nuxt-"));
    let nuxt: Awaited<ReturnType<typeof loadNuxt>> | undefined;
    try {
      await writeFile(join(root, "nuxt.config.ts"), "export default defineNuxtConfig({})\n");
      const moduleUrl = pathToFileURL(join(import.meta.dirname, "../dist/nuxt.js")).href;
      const viteHubUI = (await import(moduleUrl)).default as never;
      nuxt = await loadNuxt({
        cwd: root,
        overrides: {
          dev: false,
          devtools: { enabled: false },
          telemetry: false,
          modules: [[viteHubUI, { defaults: { messageScroller: { edgeThreshold: 12 } } }]],
        },
        ready: false,
      });
      await nuxt.ready();

      const modules = nuxt.options._installedModules.map((module) => module.meta?.name);
      expect(modules).toContain("@vite-hub/ui");
      expect(modules).not.toContain("@nuxt/ui");
      expect(nuxt.options.css).toEqual(
        expect.arrayContaining([expect.stringMatching(/\/dist\/styles\.css$/)]),
      );
      expect(nuxt.options.runtimeConfig.public.viteHubUI).toMatchObject({
        defaults: { messageScroller: { edgeThreshold: 12 } },
      });
      expect(
        nuxt.options.plugins.some((plugin) =>
          String(typeof plugin === "string" ? plugin : plugin.src).endsWith(
            "/dist/runtime/nuxt-plugin.js",
          ),
        ),
      ).toBe(true);
      expect(nuxt.options.build.transpile).toContain("@vite-hub/ui");

      expect(nuxt.options.vite.resolve?.alias).toEqual(
        expect.arrayContaining([
          { find: "shiki/wasm", replacement: expect.stringMatching(/\/@shikijs\/engine-oniguruma\/dist\/wasm-inlined\.mjs$/) },
        ]),
      );

      const components: Array<{ export?: string; filePath?: string; pascalName?: string }> = [];
      await nuxt.callHook("components:extend", components as never);
      expect(components).toEqual(
        expect.arrayContaining(
          componentNames.map((name) =>
            expect.objectContaining({ export: name, filePath: expect.stringMatching(/\/dist\/index\.js$/) }),
          ),
        ),
      );

      const icons = new Set(["app:existing"]);
      const callIconHook = nuxt.callHook as (name: "icon:clientBundleIcons", icons: Set<string>) => Promise<void>;
      await callIconHook("icon:clientBundleIcons", icons);
      expect([...icons]).toEqual(expect.arrayContaining(["app:existing", ...viteHubUIIcons]));
    } finally {
      try {
        await nuxt?.close();
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    }
  });
});
