import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const stylesDir = new URL("../styles/", import.meta.url);
const styleFiles = (await readdir(stylesDir)).filter((name) => name.endsWith(".css")).sort();
const stylesheet = [
  await readFile(new URL("../styles.css", import.meta.url), "utf8"),
  ...(await Promise.all(styleFiles.map((name) => readFile(new URL(name, stylesDir), "utf8")))),
].join("\n");
const standalone = await readFile(new URL("../src/standalone/styles.css", import.meta.url), "utf8");
const overlay = await readFile(new URL("../../comments/src/overlay/styles.ts", import.meta.url), "utf8");
const block = /:where\(([^)]*)\) \{\n((?:\s+(?:\/\*.*\*\/|--vh-[\w-]+: .*;)\n)+)\}/.exec(stylesheet);

describe("the theme tokens", () => {
  it("resolves the tokens on the elements of the parts", () => {
    expect(block?.[1]).toBe(':root, [data-slot], [class^="vh-"], [class*=" vh-"]');
  });

  it("resolves each token from its override and then from Nuxt UI", () => {
    const declared = new Map([...block![2]!.matchAll(/(--vh-[\w-]+): (.*);/g)].map(([, name, value]) => [name!, value!]));
    expect(declared.size).toBeGreaterThan(10);
    for (const [name, value] of declared) expect(value, name).toMatch(new RegExp(`^var\\(${name.replace("--vh-", "--vh-ui-")}, `));
    const outside = stylesheet.replace(block![0]!, "");
    expect([...outside.matchAll(/var\((--vh-ui-[\w-]+)/g)].map(([, name]) => name)).toEqual([]);
  });

  it("leaves the --vh-ui-* overrides to the app", () => {
    expect([...stylesheet.matchAll(/^\s*(--vh-ui-[\w-]+):/gm)].map(([, name]) => name)).toEqual([]);
  });

  it.each([["standalone", standalone], ["overlay", overlay]])("uses resolved tokens in the %s rules", (_name, rules) => {
    expect([...rules.matchAll(/var\((--vh-ui-[\w-]+)/g)].map(([, name]) => name)).toEqual([]);
  });
});
