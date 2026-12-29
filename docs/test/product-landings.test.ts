import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseMarkdown } from "comark";
import { textContent } from "comark/utils";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import parser from "../modules/vitehub-docs/parser";

const docsRoot = resolve(import.meta.dirname, "../content/docs");

const indexPages = readdirSync(docsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `${entry.name}/index.md`)
  .filter((path) => existsSync(resolve(docsRoot, path)))
  .map((path) => ({ path, source: readFileSync(resolve(docsRoot, path), "utf8") }));

const landings = indexPages.filter(({ source }) => source.includes("\n::product-hero"));
const frontmatter = /^---\r?\n([\s\S]*?)^---[ \t]*\r?$/m;

function landingHeader(source: string) {
  const header = source.match(frontmatter);
  return header?.index === 0 ? header : undefined;
}

function usesV2Template(source: string): boolean {
  const header = landingHeader(source);
  return header !== undefined && parseDocument(header[1] ?? "").get("landingTemplate") === "v2";
}

const v2Landings = indexPages.filter(({ source }) => usesV2Template(source));

async function productHero(source: string) {
  const { nodes } = await parseMarkdown(source, { ...parser, autoClose: true });
  return nodes.find((node) => typeof node !== "string" && node[0] === "product-hero");
}

function withoutHeroProps(source: string): string {
  return source.replace(/^(::product-hero[^\n]*\n)---[ \t]*\n[\s\S]*?^---[ \t]*\n/gm, "$1");
}

const wordsOf = (text: string) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));

function proseWords(source: string): number {
  const body = withoutHeroProps(source)
    .split("\n")
    .filter((line) => !line.trim().startsWith(":") && !/^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line))
    .join("\n")
    .replace(/`[^`]*`/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_|]/g, " ");
  return wordsOf(body).length;
}

function howItWorksProblems(source: string): string[] {
  const body = source.match(/^## How it works\n+::how-it-works\n([\s\S]*?)^::$/m)?.[1];
  if (body === undefined) return ["the page has ## How it works with ::how-it-works"];
  const problems: string[] = [];
  const steps = body.split(/^### /m).slice(1);
  if (steps.length < 2 || steps.length > 3) problems.push(`::how-it-works has 2 or 3 steps, not ${steps.length}`);
  for (const step of steps) {
    const title = step.split("\n")[0]!.replace(/^\[(.*)\]\([^)]*\)$/, "$1");
    const [, sentence, meta, code, record] = step.match(/^[^\n]*\n+([^\n`|][^\n]*|`[^\n`][^\n]*)\n+```([^\n]*)\n([\s\S]*?)\n```\n([\s\S]*)$/) ?? [];
    if (wordsOf(title).length > 5) problems.push(`"${title}" has up to 5 words`);
    if (!sentence || meta === undefined || code === undefined) {
      problems.push(`"${title}" has one line of text and then a code block`);
      continue;
    }
    if (wordsOf(sentence).length > 16) problems.push(`the text of "${title}" has up to 16 words`);
    if (!/\[[^\]]+\]/.test(meta) || !/\{\d+(?:-\d+)?\}/.test(meta)) problems.push(`the code of "${title}" has a file path and its marked lines`);
    if (code.split("\n").length > 12) problems.push(`the code of "${title}" has up to 12 lines`);
    if (!record?.trim()) problems.push(`"${title}" shows what the code stores or returns`);
  }
  return problems;
}

async function landingContract(source: string): Promise<string[]> {
  const header = landingHeader(source);
  const markdown = source
    .slice(header?.[0].length ?? 0)
    .replaceAll("\r\n", "\n")
    .replace(/^ {0,3}((`|~)\2{2,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1\2*[ \t]*$|(?![\s\S]))/gm, "");
  const readerBody = markdown.replace(/^::agent-only[ \t]*\n[\s\S]*?^::[ \t]*$/gm, "");
  const problems = howItWorksProblems(source.replaceAll("\r\n", "\n"));
  if (/^## What you get$/m.test(readerBody)) problems.push("no ## What you get repeats the steps");
  const hero = await productHero(readerBody);
  if (!hero || typeof hero === "string") {
    problems.push("the page has ::product-hero");
  } else {
    const [, props, ...children] = hero;
    const { install } = props;
    const rich = children.length === 3 && children.slice(0, 2).every((child, index) =>
      Array.isArray(child) && child[0] === "template" && child[1].name === ["headline", "tagline"][index]);
    const headline = rich ? textContent(children[0]!) : props.headline;
    const tagline = rich ? textContent(children[1]!) : props.tagline;
    const demo = children.at(-1);
    if (typeof headline !== "string" || !headline || wordsOf(headline).length > 8) problems.push("the hero headline has 1 to 8 words");
    if (typeof tagline !== "string" || !tagline || wordsOf(tagline).length > 20) problems.push("the hero tagline has 1 to 20 words");
    if (typeof install !== "string" || !install.trim()) problems.push("the hero sets install");
    if ((!rich && children.length !== 1) || !demo || typeof demo === "string" || demo[0] !== "landing-demo" ||
      typeof demo[1].name !== "string" || !/^[\w-]+$/.test(demo[1].name)) problems.push("the hero holds a :landing-demo");
  }
  if (/^::code-tree\b/m.test(readerBody)) problems.push("no ::code-tree repeats the demo code");
  for (const heading of ["## Use it when", "## Limits", "## Next"]) {
    if (!new RegExp(`^${heading}\\s*$`, "m").test(readerBody)) problems.push(`the page has ${heading}`);
  }
  const hosts = readerBody.split(/^## Hosts[ \t]*$/m)[1]?.split(/^#{1,2} /m)[0] ?? "";
  const supportMatrix = /^::support-matrix(?:\{(?:rows="[^"\n]+"|feature="sync"|scope="webhooks")\})?[ \t]*$/m;
  const hostTable = /^\|[^|\n]+\|[^\n]+\|[ \t]*\n\|(?:[ \t]*:?-+:?[ \t]*\|){2,}[ \t]*\n\|[^|\n]+\|[^\n]+\|[ \t]*$/m;
  if (!supportMatrix.test(hosts) && !hostTable.test(hosts)) {
    problems.push("the page has ::support-matrix or a Hosts table");
  }
  if (!/^::agent-only\b/m.test(markdown)) problems.push("the page has ::agent-only");
  const words = proseWords(readerBody.replace(/^::how-it-works\n[\s\S]*?^::$/m, (steps) => steps.replace(/^\|.*$/gm, "")));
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

  it.each(landings)("$path uses consistent indentation in its only hero", ({ source }) => {
    expect(source.match(/^::product-hero/gm)).toHaveLength(1);
    const lines = block(withoutHeroProps(source.replaceAll("\r\n", "\n")), "product-hero").filter(line => line.trim());
    const indent = lines[0]?.startsWith("  ") ? "  " : "";
    expect(lines.filter(line => !line.startsWith(indent) || (!indent && /^\s/.test(line)))).toEqual([]);
  });

  it.each(landings)("$path closes each feature item", ({ source }) => {
    expect(nestedFeatureItems(source)).toEqual([]);
  });
});

describe("Sync landing", () => {
  const source = readFileSync(resolve(docsRoot, "sync/index.md"), "utf8");
  const tutorial = readFileSync(resolve(docsRoot, "sync/get-started.md"), "utf8");

  it("copies both install commands from the tutorial before running migrations", async () => {
    const install = tutorial.match(/```bash \[commands\/install\]\n([\s\S]*?)\n```/)?.[1];
    expect(install).toBeDefined();
    const hero = await productHero(source);
    expect(hero && typeof hero !== "string" && hero[1].install).toBe(install?.replaceAll("\n", " && "));
    const setup = block(source, "agent-only").join("\n");
    expect(setup.slice(0, setup.indexOf("vitehub database generate"))).toContain("pnpm add -D drizzle-kit@");
  });

  it("selects Sync's own host matrix", () => {
    expect(source).toContain('::support-matrix{feature="sync"}');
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

## How it works

::how-it-works
### Save the value

The key names the value.

\`\`\`ts [server/api/settings.put.ts] {1} fragment
await kv.set('settings', 'dark')
\`\`\`

| Key | Value |
| --- | --- |
| \`settings\` | \`dark\` |

### Read it back

Any route reads the same key.

\`\`\`ts [server/api/settings.get.ts] {1} fragment
await kv.get('settings')
\`\`\`

\`\`\`json
"dark"
\`\`\`
::

## Use it when

| You need | Use |
| --- | --- |
| A small value under a key | KV |
| Rows that you query | Database |

${"Plain words for the reader. ".repeat(20)}

## Hosts

::support-matrix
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
  it("selects opted-in pages even without a hero or install command", async () => {
    const noHero = v2Fixture.replace(/^::product-hero[^\n]*\n[^\n]*\n::\n/m, "");
    const noInstall = v2Fixture.replace('install="vitehub add kv" ', "");
    const legacy = v2Fixture.replace("landingTemplate: v2\n", "") + "\nlandingTemplate: v2\n";
    expect([v2Fixture, noHero, noInstall, legacy].filter(usesV2Template)).toEqual([v2Fixture, noHero, noInstall]);
    expect(await landingContract(noHero)).toEqual(["the page has ::product-hero"]);
    expect(await landingContract(noInstall)).toEqual(["the hero sets install"]);
  });

  it("requires reader-facing sections outside examples and agent-only text", async () => {
    const hidden = v2Fixture
      .replace("## Limits", "~~~md\n## Limits\n~~~")
      .replace("::support-matrix\n::\n", "")
      .replace("::agent-only\n", "::agent-only\n::support-matrix\n");
    expect(await landingContract(hidden)).toEqual(["the page has ## Limits", "the page has ::support-matrix or a Hosts table"]);
  });

  it("accepts a page that follows the template", async () => {
    expect(await landingContract(v2Fixture)).toEqual([]);
  });

  it("accepts a support matrix with selected rows", async () => {
    expect(await landingContract(v2Fixture.replace("::support-matrix", '::support-matrix{rows="kv,queue"}'))).toEqual([]);
  });

  it("accepts the queued Webhooks matrix", async () => {
    expect(await landingContract(v2Fixture.replace("::support-matrix", '::support-matrix{scope="webhooks"}'))).toEqual([]);
  });

  it("rejects unsupported support matrix options", async () => {
    const unsupported = v2Fixture.replace("::support-matrix", '::support-matrix{features="kv"}');
    expect(await landingContract(unsupported)).toEqual(["the page has ::support-matrix or a Hosts table"]);
  });

  it("rejects an unknown support matrix scope", async () => {
    const unsupported = v2Fixture.replace("::support-matrix", '::support-matrix{scope="kv"}');
    expect(await landingContract(unsupported)).toEqual(["the page has ::support-matrix or a Hosts table"]);
  });

  it.each([
    "| Host | Coverage |\n| --- | --- |\n| Node.js | Tested |",
    "| Feature | Host requirement |\n| --- | --- |\n| Local files | Runtime disk access |",
    "| Driver | Hosts |\n| --- | --- |\n| Just Bash | All |",
  ])("accepts a dedicated Hosts table in place of the shared matrix (%s)", async (table) => {
    const page = v2Fixture.replace("::support-matrix\n::", table);
    expect(await landingContract(page)).toEqual([]);
    expect(await landingContract(page.replace("## Hosts\n\n", ""))).toEqual(["the page has ::support-matrix or a Hosts table"]);
    expect(await landingContract(page.replace("## Hosts", "## Setup"))).toEqual(["the page has ::support-matrix or a Hosts table"]);
  });

  it("names each part that a page leaves out", async () => {
    const broken = v2Fixture
      .replace('install="vitehub add kv" ', "")
      .replace("## Limits", "## Limitations")
      .replace("::support-matrix", "::support-table")
      .replace(/::agent-only[\s\S]*?\n::\n/, "")
      .replace("::\n\n## Use it when", "::\n\n::code-tree{feature=\"kv\"}\n::\n\n## Use it when");
    expect(await landingContract(broken)).toEqual([
      "the hero sets install",
      "no ::code-tree repeats the demo code",
      "the page has ## Limits",
      "the page has ::support-matrix or a Hosts table",
      "the page has ::agent-only",
    ]);
  });

  it("counts prose without code, frontmatter, or agent-only text", async () => {
    const long = v2Fixture.replace("## Limits", `${"More words here. ".repeat(40)}\n\n## Limits`);
    expect(await landingContract(long)).toEqual([expect.stringMatching(/^the prose has 90 to 180 words, not \d+$/)]);
    const list = v2Fixture.replace("## Limits", `${"- A list item counts.\n".repeat(40)}\n## Limits`);
    expect(await landingContract(list)).toEqual([expect.stringMatching(/^the prose has 90 to 180 words, not \d+$/)]);
    const code = v2Fixture.replace("## Limits", `\`\`\`ts\n${"const value = 1\n".repeat(80)}\`\`\`\n\n## Limits`);
    expect(await landingContract(code)).toEqual([]);
  });

  it("groups each step into its words, its code, and its record", async () => {
    const { nodes } = await parseMarkdown(v2Fixture, parser);
    const steps = nodes.find((node) => Array.isArray(node) && node[0] === "how-it-works")!.slice(2);
    const shape = steps.map((step) => [(step as unknown[])[0], ...(step as unknown[][]).slice(2).map((part) => (part as unknown[][]).slice(2).map(([tag]) => tag))]);
    expect(shape).toEqual([["li", ["h3", "p"], ["pre"], ["table"]], ["li", ["h3", "p"], ["pre"], ["pre"]]]);
  });

  it("names each step that breaks the How it works shape", async () => {
    expect(await landingContract(v2Fixture.replace("::how-it-works", "::steps"))).toEqual(["the page has ## How it works with ::how-it-works"]);
    expect(await landingContract(v2Fixture.replace(" {1} fragment", " fragment"))).toEqual(['the code of "Save the value" has a file path and its marked lines']);
    expect(await landingContract(v2Fixture.replace("| `settings` | `dark` |\n", "").replace("| Key | Value |\n| --- | --- |\n", ""))).toEqual(['"Save the value" shows what the code stores or returns']);
    expect(await landingContract(v2Fixture.replace("### Read it back", "### Read the same value back again later"))).toEqual(['"Read the same value back again later" has up to 5 words']);
    expect(await landingContract(v2Fixture.replace("## Limits", "## What you get\n\n## Limits"))).toEqual(["no ## What you get repeats the steps"]);
  });

  it.each(v2Landings)("$path follows the landing template", async ({ path, source }) => {
    expect(await landingContract(source)).toEqual(path === "cms/index.md"
      ? ["the page has ## How it works with ::how-it-works", "no ## What you get repeats the steps"]
      : []);
  });

  it("preserves the JSON locale list in the i18n install command", async () => {
    const source = readFileSync(resolve(docsRoot, "i18n/index.md"), "utf8");
    const hero = await productHero(source);
    expect(hero?.[1]).toHaveProperty("install", `vitehub add i18n --option 'i18n.locales=["en","es"]'`);
  });
});
