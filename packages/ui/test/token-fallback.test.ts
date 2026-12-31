import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const css = await readFile(new URL("../styles/tokens.css", import.meta.url), "utf8");
const declarations = new Map(
  [...css.matchAll(/^\s{2}(--vh-[\w-]+): (.+);$/gm)].map(([, name, value]) => [name!, value!]),
);

function splitArguments(text: string) {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "(") depth++;
    else if (text[index] === ")") depth--;
    else if (text[index] === "," && depth === 0 && parts.length === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

function resolve(value: string, scope: Record<string, string>): string | undefined {
  const call = /^var\((.*)\)$/.exec(value);
  if (!call) return value;
  const [name, fallback] = splitArguments(call[1]!);
  const own =
    scope[name!] ??
    (name!.startsWith("--vh-") && !name!.startsWith("--vh-ui-")
      ? declarations.get(name!)
      : undefined);
  if (own !== undefined) return resolve(own, scope);
  return fallback === undefined ? undefined : resolve(fallback, scope);
}

const kit = {
  "--background": "paper",
  "--foreground": "ink",
  "--muted": "wash",
  "--muted-foreground": "grey",
  "--border": "line",
  "--primary": "accent",
};
const read = (name: string, scope: Record<string, string>) => resolve(`var(${name})`, scope);

it("themes the parts from the kit tokens when Nuxt UI sets none", () => {
  expect(read("--vh-bg", kit)).toBe("paper");
  expect(read("--vh-text", kit)).toBe("ink");
  expect(read("--vh-highlighted", kit)).toBe("ink");
  expect(read("--vh-muted", kit)).toBe("grey");
  expect(read("--vh-border", kit)).toBe("line");
  expect(read("--vh-bg-elevated", kit)).toBe("wash");
  expect(read("--vh-inverted", kit)).toBe("paper");
  expect(read("--vh-primary", kit)).toBe("accent");
});

it("keeps the Nuxt UI tokens first and the system fallback last", () => {
  const nuxt = {
    ...kit,
    "--ui-bg": "nuxt-bg",
    "--ui-text": "nuxt-text",
    "--ui-text-muted": "nuxt-muted",
    "--ui-border": "nuxt-border",
  };
  expect(read("--vh-bg", nuxt)).toBe("nuxt-bg");
  expect(read("--vh-text", nuxt)).toBe("nuxt-text");
  expect(read("--vh-muted", nuxt)).toBe("nuxt-muted");
  expect(read("--vh-border", nuxt)).toBe("nuxt-border");
  expect(read("--vh-bg", { ...nuxt, "--vh-ui-bg": "own" })).toBe("own");
  expect(read("--vh-bg", {})).toBe("Canvas");
  expect(read("--vh-text", {})).toBe("currentColor");
});

it("doubles the kit or Nuxt UI base step and preserves explicit overrides", () => {
  expect(read("--vh-radius-step", { "--vh-ui-radius-step": "5px", "--radius": "4px" })).toBe("5px");
  expect(read("--vh-radius-step", { "--radius": "4px", "--ui-radius": "6px" })).toBe("4px");
  expect(read("--vh-radius-step", { "--ui-radius": "4px" })).toBe("4px");
  expect(read("--vh-radius", {})).toBe("calc(var(--vh-radius-step) * 2)");
  expect(read("--vh-radius", { "--vh-ui-radius": "10px" })).toBe("10px");
});

it("keeps a hairline and shadow on floating dialogs without a theme", () => {
  expect(read("--vh-shadow-dialog", {})).toContain("0 0 0 1px var(--vh-border), 0 16px");
  expect(read("--vh-shadow-dialog", { "--shadow-dialog": "kit" })).toBe("kit");
  expect(read("--vh-shadow-dialog", { "--shadow-dialog": "kit", "--vh-ui-shadow-dialog": "own" })).toBe("own");
});

it("uses the same radius step override in copied components", async () => {
  const registry = await readFile(new URL("../registry/core/vitehub.css", import.meta.url), "utf8");
  expect(registry).toContain("--vh-radius-step: var(--vh-ui-radius-step, var(--radius));");
  expect(registry).toContain(`--vh-radius: ${declarations.get("--vh-radius")};`);
});

it("sets the same default Lucide stroke in packaged and copied components", async () => {
  const registry = await readFile(new URL("../registry/core/vitehub.css", import.meta.url), "utf8");
  for (const sheet of [css, registry]) {
    expect(sheet).toMatch(/:where\(\[stroke="currentColor"\]\[stroke-linecap="round"\]\[stroke-linejoin="round"\]\[stroke-width="2"\]\)\s*\{\s*stroke-width: 1\.5;/);
  }
});
