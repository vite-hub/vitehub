import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { loadNuxt } from "nuxt";

import { componentParts } from "../src/component-names.ts";
import { viteHubUIIcons } from "../src/icons.ts";
import { tempDir } from "./support/dom.ts";

describe("ViteHub UI Nuxt module", () => {
  it.each([false, true])("registers icons, styles, narrowed runtime transpile, and per-component auto-imports without Nuxt UI (explicit transpile: %s)", { timeout: 30_000 }, async (explicit) => {
    const root = await tempDir("vitehub-ui-nuxt-");
    await writeFile(join(root, "nuxt.config.ts"), "export default defineNuxtConfig({})\n");
    const packageRoot = resolve(import.meta.dirname, "..");
    const viteHubUI = join(import.meta.dirname, "../dist/nuxt.js");
    const nuxt = await loadNuxt({
      cwd: root,
      overrides: {
        build: { transpile: explicit ? [packageRoot] : [] },
        dev: false,
        devtools: { enabled: false },
        telemetry: false,
        modules: [[viteHubUI, { motion: { press: "opt-in" } }]],
      },
      ready: false,
    });
    onTestFinished(() => nuxt.close());
    const inlinePatterns: RegExp[] = [];
    nuxt.hook("nitro:config", (config) => {
      if ("noExternals" in config && Array.isArray(config.noExternals)) {
        for (const entry of config.noExternals)
          if (entry instanceof RegExp) inlinePatterns.push(entry);
      }
    });
    await nuxt.ready();
    expect(inlinePatterns.some((pattern) => pattern.test(join(packageRoot, "dist/runtime/nuxt-plugin.js")))).toBe(true);
    expect(inlinePatterns.some((pattern) => pattern.test(join(packageRoot, "dist/index.js")))).toBe(explicit);

    const modules = nuxt.options._installedModules.map((module) => module.meta?.name);
    expect(modules).toContain("@vite-hub/ui");
    expect(modules).not.toContain("@nuxt/ui");
    expect(nuxt.options.css).toEqual(
      expect.arrayContaining([expect.stringMatching(/\/dist\/styles\.css$/)]),
    );
    expect(nuxt.options.runtimeConfig.public.viteHubUI).toMatchObject({
      motion: { press: "opt-in" },
    });
    expect(
      nuxt.options.plugins.some((plugin) =>
        String(typeof plugin === "string" ? plugin : plugin.src).endsWith(
          "/dist/runtime/nuxt-plugin.js",
        ),
      ),
    ).toBe(true);
    expect(nuxt.options.build.transpile).not.toContain("@vite-hub/ui");
    expect(nuxt.options.build.transpile).not.toContain(join(packageRoot, "dist"));
    expect(nuxt.options.build.transpile.filter((entry) => entry === packageRoot)).toHaveLength(explicit ? 1 : 0);
    expect(
      nuxt.options.build.transpile.some((entry) => typeof entry === "string" && entry.endsWith("/dist/runtime")),
    ).toBe(true);

    const components: Array<{ export?: string; filePath?: string; pascalName?: string }> = [];
    await nuxt.callHook("components:extend", components as never);
    const expected = Object.entries(componentParts).flatMap(([part, names]) =>
      names.map((name) => ({ name, part })),
    );
    expect(components).toEqual(
      expect.arrayContaining(
        expected.map(({ name, part }) =>
          expect.objectContaining({ export: name, filePath: expect.stringMatching(new RegExp(`/dist/parts/components/${part}\\.js$`)) }),
        ),
      ),
    );
    expect(components.some((component) => component.filePath?.endsWith("/dist/index.js"))).toBe(false);

    const byFile = new Map<string, string[]>();
    for (const { name, part } of expected) {
      const entry = components.find((component) => component.export === name && component.filePath?.endsWith(`/dist/parts/components/${part}.js`));
      expect(entry?.filePath, name).toBeDefined();
      const list = byFile.get(entry!.filePath!) ?? [];
      list.push(name);
      byFile.set(entry!.filePath!, list);
    }
    for (const [filePath, names] of byFile) {
      expect(existsSync(filePath), filePath).toBe(true);
      expect(existsSync(filePath.replace(/\.js$/, ".d.ts")), filePath).toBe(true);
      const exports = await import(pathToFileURL(filePath).href);
      for (const name of names) expect(exports, `${filePath} -> ${name}`).toHaveProperty(name);
    }

    const icons = new Set(["app:existing"]);
    const callIconHook = nuxt.callHook as (name: "icon:clientBundleIcons", icons: Set<string>) => Promise<void>;
    await callIconHook("icon:clientBundleIcons", icons);
    expect([...icons]).toEqual(expect.arrayContaining(["app:existing", ...viteHubUIIcons]));

    expect(nuxt.options.vite.build?.rolldownOptions?.experimental?.lazyBarrel).toBe(true);
    const prebundled = nuxt.options.vite.optimizeDeps?.include ?? [];
    expect(prebundled).toEqual(expect.arrayContaining(["@vite-hub/ui > @tiptap/core", "@vite-hub/ui > @tiptap/pm/state", "@vite-hub/ui > @tiptap/starter-kit"]));
    const vitePlugins = (nuxt.options.vite.plugins as unknown[] | undefined)?.flat(Infinity) ?? [];
    expect(
      vitePlugins.filter(
        (plugin) => plugin && typeof plugin === "object" && "name" in plugin && plugin.name === "vite-hub:ui:katex-woff2",
      ),
    ).toHaveLength(1);
  });

  it("respects an explicit user override disabling lazyBarrel", { timeout: 30_000 }, async () => {
    const root = await tempDir("vitehub-ui-nuxt-lazy-barrel-");
    await writeFile(join(root, "nuxt.config.ts"), "export default defineNuxtConfig({})\n");
    const viteHubUI = join(import.meta.dirname, "../dist/nuxt.js");
    const nuxt = await loadNuxt({
      cwd: root,
      overrides: {
        dev: false,
        devtools: { enabled: false },
        telemetry: false,
        modules: [viteHubUI],
        vite: { build: { rolldownOptions: { experimental: { lazyBarrel: false } } } },
      },
      ready: true,
    });
    onTestFinished(() => nuxt.close());
    expect(nuxt.options.vite.build?.rolldownOptions?.experimental?.lazyBarrel).toBe(false);
  });
});
