import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin } from "vite";
import { describe, expect, it } from "vitest";
import viteHubUI from "../src/vite.ts";

function flattenPlugins(value: unknown): Plugin[] {
  if (Array.isArray(value)) return value.flatMap(flattenPlugins);
  if (value && typeof value === "object" && "name" in value) return [value as Plugin];
  return [];
}

function pluginNames(value: unknown): string[] {
  return flattenPlugins(value).map((plugin) => plugin.name);
}

describe("ViteHub UI Vite integration", () => {
  it("composes the Comark plugin without Nuxt UI", () => {
    const names = pluginNames(viteHubUI());
    expect(names.some((name) => name.includes("nuxt:ui"))).toBe(false);
    expect(names.some((name) => name.includes("comark"))).toBe(true);
    expect(names).toContain("vite-hub:ui:lazy-barrel");
    expect(names).toContain("vite-hub:ui:katex-woff2");
  });

  it("allows Comark transforms to be disabled", () => {
    expect(pluginNames(viteHubUI({ comark: false })).some((name) => name.includes("comark"))).toBe(
      false,
    );
  });

  it("strips legacy .woff and .ttf font fallbacks from katex.min.css while keeping all 20 .woff2 fonts", () => {
    const plugin = flattenPlugins(viteHubUI({ comark: false })).find(
      (entry) => entry.name === "vite-hub:ui:katex-woff2",
    );
    expect(plugin).toBeDefined();
    const transform = plugin?.transform;
    const handler = typeof transform === "function" ? transform : transform?.handler;
    expect(handler).toBeTypeOf("function");

    const katexCssPath = createRequire(import.meta.url).resolve("katex/dist/katex.min.css");
    const source = readFileSync(katexCssPath, "utf8");
    const runTransform = (code: string, id: string) =>
      Reflect.apply(handler!, {}, [code, id]);
    const stripped = runTransform(source, katexCssPath);
    expect(typeof stripped).toBe("string");
    expect(String(stripped).match(/\.woff2\)/g)).toHaveLength(20);
    expect(String(stripped).match(/\.woff\)/g)).toBeNull();
    expect(String(stripped).match(/\.ttf\)/g)).toBeNull();

    expect(runTransform(source, `${katexCssPath}?raw`)).toBeUndefined();
    expect(runTransform(source, `${katexCssPath}?url`)).toBeUndefined();
    expect(runTransform(source, "/app/styles.css")).toBeUndefined();
  });
});
