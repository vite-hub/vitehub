import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_DEMO_MS, MAX_DEMO_TABS, demoTabs, landingDemos, lastStepAt } from "../app/utils/landing-demo";
import { queuePlan } from "../app/utils/landing-demo/queue";

const docsRoot = resolve(import.meta.dirname, "../content/docs");
const keys = Object.keys(landingDemos) as (keyof typeof landingDemos)[];
const pageOf = (key: string) => readFileSync(resolve(docsRoot, key, "index.md"), "utf8");

/** The files of every `::code-tree` on a page, by path. A path that shows in more than one framework block keeps all its lines. */
function treeFiles(page: string): Map<string, Set<string>> {
  const files = new Map<string, Set<string>>();
  for (const tree of page.matchAll(/^::code-tree\b[^\n]*\n([\s\S]*?)^::\s*$/gm)) {
    for (const block of tree[1]!.matchAll(/^\s*```\w*\s*\[([^\]]+)\][^\n]*\n([\s\S]*?)^\s*```\s*$/gm)) {
      const lines = files.get(block[1]!) ?? new Set<string>();
      for (const line of block[2]!.split("\n")) lines.add(line.trim());
      files.set(block[1]!, lines);
    }
  }
  return files;
}

describe("landing demos", () => {
  it.each(keys)("%s: is the demo of its own landing page", (key) => {
    expect(landingDemos[key].key).toBe(key);
    expect(pageOf(key)).toContain(`:landing-demo{name="${key}"}`);
  });

  it.each(keys)("%s: shows at most 3 file tabs", (key) => {
    expect(demoTabs(landingDemos[key]).tabs.length).toBeLessThanOrEqual(MAX_DEMO_TABS);
  });

  // A lit line is code that the reader can copy from the page. When the page has a tree file with the same path, the
  // line must be in it. When it has none, the line must be in the demo's own file.
  it.each(keys)("%s: lights only lines of the page's code", (key) => {
    const spec = landingDemos[key];
    const tree = treeFiles(pageOf(key));
    const { at } = demoTabs(spec);
    let index = 0;
    for (const excerpt of spec.code) {
      const own = spec.files.find((file) => file.path === excerpt.path);
      for (const line of excerpt.lines) {
        expect(at[index]?.[1], `${key}: ${excerpt.path}: ${line}`).toBeGreaterThanOrEqual(0);
        const source = tree.get(excerpt.path) ?? new Set(own?.code.split("\n").map((item) => item.trim()));
        expect(source.has(line.trim()), `${key}: ${excerpt.path} has no line ${line}`).toBe(true);
        index += 1;
      }
    }
  });

  it.each(keys)("%s: plays in 6 seconds or less and writes plain captions", (key) => {
    const spec = landingDemos[key];
    expect(spec.type === "queue" ? queuePlan(spec).end : lastStepAt(spec)).toBeLessThanOrEqual(MAX_DEMO_MS);
    expect(JSON.stringify(spec)).not.toMatch(/\u2014/);
  });
});
