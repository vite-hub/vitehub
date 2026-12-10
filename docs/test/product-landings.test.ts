import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const docsRoot = resolve(import.meta.dirname, "../content/docs");

const landings = readdirSync(docsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `${entry.name}/index.md`)
  .filter((path) => existsSync(resolve(docsRoot, path)) && readFileSync(resolve(docsRoot, path), "utf8").includes("\n::product-hero"));

const v2Landings = landings.filter((path) => /^landingTemplate:\s*v2\s*$/m.test(frontmatter(readFileSync(resolve(docsRoot, path), "utf8"))));

function frontmatter(source: string): string {
  return source.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
}

function heroAttribute(source: string, name: string): string | undefined {
  const hero = source.match(/^::product-hero\{([^\n]*)\}\s*$/m)?.[1] ?? "";
  return hero.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1];
}

const wordsOf = (text: string) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));

function proseWords(source: string): number {
  const body = source
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/^::agent-only\s*\n[\s\S]*?^::\s*$/gm, "")
    .replace(/^\s*```[\s\S]*?^\s*```\s*$/gm, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith(":") && !/^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line))
    .join("\n")
    .replace(/`[^`]*`/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_|]/g, " ");
  return wordsOf(body).length;
}

function landingContract(source: string): string[] {
  const problems: string[] = [];
  const headline = heroAttribute(source, "headline");
  const tagline = heroAttribute(source, "tagline");
  if (!headline || wordsOf(headline).length > 8) problems.push("the hero headline has 1 to 8 words");
  if (!tagline || wordsOf(tagline).length > 20) problems.push("the hero tagline has 1 to 20 words");
  if (!heroAttribute(source, "install")) problems.push("the hero sets install");
  if (!/^::product-hero\{[^\n]*\}\s*\n\s+:landing-demo\{name="[\w-]+"\}\s*\n::\s*$/m.test(source)) problems.push("the hero holds a :landing-demo");
  if (/^::code-tree\b/m.test(source)) problems.push("no ::code-tree repeats the demo code");
  for (const heading of ["## Use it when", "## Limits", "## Next"]) {
    if (!new RegExp(`^${heading}\\s*$`, "m").test(source)) problems.push(`the page has ${heading}`);
  }
  for (const block of ["::support-matrix", "::agent-only"]) {
    if (!new RegExp(`^${block}\\b`, "m").test(source)) problems.push(`the page has ${block}`);
  }
  const words = proseWords(source);
  if (words < 90 || words > 180) problems.push(`the prose has 90 to 180 words, not ${words}`);
  return problems;
}

function block(source: string, name: string): string[] {
  const start = source.indexOf(`\n::${name}`);
  if (start === -1) return [];
  const lines = source.slice(start + 1).split("\n").slice(1);
  return lines.slice(0, lines.indexOf("::"));
}

function nestedFeatureItems(source: string): string[] {
  const nested: string[] = [];
  let open = false;
  for (const line of block(source, "product-features").map((value) => value.trim())) {
    if (line.startsWith(":::product-feature-item")) {
      if (open) nested.push(line.match(/title="([^"]+)"/)?.[1] ?? line);
      open = true;
    } else if (line === ":::") {
      open = false;
    }
  }
  return nested;
}

describe("product landings", () => {
  it("finds the product landings", () => {
    expect(landings.length).toBeGreaterThan(10);
  });

  it.each(landings)("%s has one hero that holds only its code", (path) => {
    const source = readFileSync(resolve(docsRoot, path), "utf8");
    expect(source.match(/^::product-hero/gm)).toHaveLength(1);
    const stray = block(source, "product-hero").filter((line) => line.trim() && !line.startsWith("  "));
    expect(stray).toEqual([]);
  });

  it.each(landings)("%s closes each feature item", (path) => {
    expect(nestedFeatureItems(readFileSync(resolve(docsRoot, path), "utf8"))).toEqual([]);
  });
});

const v2Fixture = `---
title: Example
layout: landing
landingTemplate: v2
---

::product-hero{install="vitehub add kv" headline="Save a setting and read it anywhere." tagline="Call \`kv.set()\` and \`kv.get()\` in any route."}
  :landing-demo{name="kv"}
::

## Use it when

| You need | Use |
| --- | --- |
| A small value under a key | KV |
| Rows that you query | Database |

${"Plain words for the reader. ".repeat(20)}

::support-matrix{features="kv"}
::

## Limits

A value can hold up to 25 MiB on Cloudflare.

## Next

- [Get started](/docs/kv/get-started)

::agent-only
${"Words only an agent reads. ".repeat(80)}
::
`;

describe("landing template v2", () => {
  it("accepts a page that follows the template", () => {
    expect(landingContract(v2Fixture)).toEqual([]);
  });

  it("names each part that a page leaves out", () => {
    const broken = v2Fixture
      .replace('install="vitehub add kv" ', "")
      .replace("## Limits", "## Limitations")
      .replace("::support-matrix", "::support-table")
      .replace(/::agent-only[\s\S]*?\n::\n/, "")
      .replace("::\n\n## Use it when", "::\n\n::code-tree{feature=\"kv\"}\n::\n\n## Use it when");
    expect(landingContract(broken)).toEqual([
      "the hero sets install",
      "no ::code-tree repeats the demo code",
      "the page has ## Limits",
      "the page has ::support-matrix",
      "the page has ::agent-only",
    ]);
  });

  it("counts prose without code, frontmatter, or agent-only text", () => {
    const long = v2Fixture.replace("## Limits", `${"More words here. ".repeat(40)}\n\n## Limits`);
    expect(landingContract(long)).toEqual([expect.stringMatching(/^the prose has 90 to 180 words, not \d+$/)]);
    const list = v2Fixture.replace("## Limits", `${"- A list item counts.\n".repeat(40)}\n## Limits`);
    expect(landingContract(list)).toEqual([expect.stringMatching(/^the prose has 90 to 180 words, not \d+$/)]);
    const code = v2Fixture.replace("## Limits", `\`\`\`ts\n${"const value = 1\n".repeat(80)}\`\`\`\n\n## Limits`);
    expect(landingContract(code)).toEqual([]);
  });

  it.each(v2Landings)("%s follows the landing template", (path) => {
    expect(landingContract(readFileSync(resolve(docsRoot, path), "utf8"))).toEqual([]);
  });
});
