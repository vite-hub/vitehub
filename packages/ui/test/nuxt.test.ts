import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadNuxt } from "nuxt";

import { componentNames } from "../src/component-names.ts";
import { viteHubUIIcons } from "../src/icons.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

describe("ViteHub UI Nuxt module", () => {
  it("registers Nuxt UI, styles, runtime defaults, and public components", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-ui-nuxt-"));
    roots.push(root);
    await writeFile(join(root, "nuxt.config.ts"), "export default defineNuxtConfig({})\n");
    const moduleUrl = pathToFileURL(join(import.meta.dirname, "../dist/nuxt.js")).href;
    const viteHubUI = (await import(moduleUrl)).default as never;
    const nuxt = await loadNuxt({
      cwd: root,
      overrides: {
        dev: false,
        modules: [[viteHubUI, { defaults: { messageScroller: { edgeThreshold: 12 } } }]],
      },
      ready: true,
    });
    try {
      // Nuxt UI needs its own module dependencies, such as @nuxt/icon. Without them, every SSR request fails with
      // `Package import specifier "#imports" is not defined in package @nuxt/icon`.
      expect(nuxt.options._installedModules.map((module) => module.meta?.name)).toEqual(
        expect.arrayContaining(["@vite-hub/ui", "@nuxt/ui", "@nuxt/icon"]),
      );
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

      // Nitro's server build cannot bundle the raw `onig.wasm` that Shiki's `unwasm` condition gives `shiki/wasm`.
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
      // @nuxt/icon, which Nuxt UI installs, types its hooks on @nuxt/schema 4.6, not on the schema of this Nuxt 5 instance.
      const callIconHook = nuxt.callHook as (name: "icon:clientBundleIcons", icons: Set<string>) => Promise<void>;
      await callIconHook("icon:clientBundleIcons", icons);
      expect([...icons]).toEqual(expect.arrayContaining(["app:existing", ...viteHubUIIcons]));
    } finally {
      await nuxt.close();
    }
  });
});
