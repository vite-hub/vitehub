import { readdirSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "vue/compiler-sfc";

interface TemplateNode {
  type: number;
  tag?: string;
  content?: string | TemplateNode;
  children?: TemplateNode[];
  props?: Array<{
    type: number;
    name: string;
    value?: { content: string };
    exp?: { content?: string };
  }>;
  loc: { start: { line: number } };
}

interface Ask {
  file: string;
  line: number;
  ask: string;
}

interface NotAsk {
  file: string;
  ask: string;
  reason: string;
}

const runtimeDir = new URL("../src/console/runtime/", import.meta.url);
const promptName = "ConsoleCopyPrompt";
const askTags = new Set(["CodeBlock", "pre"]);
const cliCommand = /(?:^|[\s`"'(>])((?:vitehub|npx|pnpm)(?: [a-z][\w:-]*){1,2})/;

const parts: Record<string, string> = {
  "components/console-account-snippet.vue":
    "The app config snippet. Its callers show it, and the gate checks each caller.",
};

const notAsks: NotAsk[] = [
  { file: "components/console-cache.vue", ask: "<pre>", reason: "Value viewer for a cache entry." },
  { file: "components/console-kv.vue", ask: "<pre>", reason: "Value viewer for a KV entry." },
  {
    file: "components/console-database.vue",
    ask: "<pre>",
    reason: "Value viewer for a database row field.",
  },
  { file: "components/console-logs.vue", ask: "<pre>", reason: "Value viewer for a log entry." },
  {
    file: "components/console-webhooks.vue",
    ask: "<pre>",
    reason: "Value viewer for a webhook delivery body.",
  },
  {
    file: "components/console-workflow-actions.vue",
    ask: "<pre>",
    reason: "Value viewer for a workflow run result.",
  },
  {
    file: "components/console-session-trace.vue",
    ask: "<pre>",
    reason: "Value viewer for an Agent session trace.",
  },
  {
    file: "components/console-session-code-preview.vue",
    ask: "<pre>",
    reason: "Value viewer for code in an Agent session.",
  },
  {
    file: "components/console-mcp-content.vue",
    ask: "<pre>",
    reason: "Value viewer for MCP tool results. The Console runs the call.",
  },
  {
    file: "components/console-document-editor.vue",
    ask: "<pre>",
    reason: "Shows document source and diffs inside the editor.",
  },
  {
    file: "components/console-setup.vue",
    ask: "<pre>",
    reason: "Setup Apply: install output of a change the Console makes.",
  },
  {
    file: "components/console-setup.vue",
    ask: "vitehub status",
    reason:
      "Setup Apply: the Console makes the change. The footer shows the same CLI command for reference.",
  },
  {
    file: "components/console-usage.vue",
    ask: "vitehub agent usage",
    reason: "Names the CLI that reads the same data, so the view is inspectable. No step to run.",
  },
  {
    file: "components/console-search-palette.vue",
    ask: "vitehub add",
    reason: "A search keyword of the Add a primitive command. The palette does not show it.",
  },
  {
    file: "components/console-add-primitive.vue",
    ask: "vitehub add",
    reason:
      "The CLI badge tooltip in the primitive list. The chosen primitive shows its Copy prompt.",
  },
];

function tagName(tag: string): string {
  return tag.includes("-")
    ? tag.replace(/(^|-)(\w)/g, (_, __, letter: string) => letter.toUpperCase())
    : tag;
}

function* vueFiles(dir: URL): Generator<URL> {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.isDirectory()) yield* vueFiles(new URL(`${entry.name}/`, dir));
    else if (entry.name.endsWith(".vue")) yield new URL(entry.name, dir);
  }
}

function fileLabel(url: URL): string {
  return relative(fileURLToPath(runtimeDir), fileURLToPath(url));
}

function partTags(script: string): Set<string> {
  const tags = new Set<string>();
  for (const [, name, path] of script.matchAll(
    /import\s+(\w+)\s+from\s+["']\.\.?\/(?:components\/)?([\w-]+\.vue)["']/g,
  )) {
    if (`components/${path}` in parts) tags.add(name!);
  }
  return tags;
}

function nodeTexts(node: TemplateNode): string[] {
  if (node.type === 2 && typeof node.content === "string") return [node.content];
  if (node.type === 5 && typeof node.content === "object") return [node.content.content as string];
  if (node.type !== 1) return [];
  return (node.props ?? []).flatMap((prop) =>
    prop.type === 6 ? [prop.value?.content ?? ""] : [prop.exp?.content ?? ""],
  );
}

function cli(text: string): string | undefined {
  return cliCommand.exec(text)?.[1];
}

function templateAsks(file: string, root: TemplateNode, tags: Set<string>): Ask[] {
  const asks: Ask[] = [];
  const visit = (node: TemplateNode, covered: boolean): void => {
    const tag = node.type === 1 && node.tag ? tagName(node.tag) : undefined;
    if (tag && (askTags.has(tag) || tags.has(tag))) {
      if (!covered) asks.push({ file, line: node.loc.start.line, ask: `<${tag}>` });
      return;
    }
    if (!covered) {
      const command = nodeTexts(node).map(cli).find(Boolean);
      if (command) asks.push({ file, line: node.loc.start.line, ask: command });
    }
    let prompted = covered || tag === promptName;
    for (const child of node.children ?? []) {
      if (child.type === 1 && child.tag && tagName(child.tag) === promptName) {
        visit(child, true);
        prompted = true;
        continue;
      }
      visit(child, prompted);
    }
  };
  visit(root, false);
  return asks;
}

function scriptAsks(file: string, source: string, script: string, rendersPrompt: boolean): Ask[] {
  if (rendersPrompt) return [];
  const code = script
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(
      /(^|\s)(\/\/.*)$/gm,
      (_, space: string, comment: string) => space + " ".repeat(comment.length),
    );
  return [...code.matchAll(/["'`]((?:vitehub|npx|pnpm)(?: [a-z][\w:-]*){1,2})/g)].map((match) => ({
    file,
    line: source.slice(0, source.indexOf(script) + match.index!).split("\n").length,
    ask: match[1]!,
  }));
}

function asksIn(url: URL): Ask[] {
  const file = fileLabel(url);
  if (file in parts) return [];
  const source = readFileSync(url, "utf8");
  const { descriptor } = parse(source);
  const script = [descriptor.script?.content, descriptor.scriptSetup?.content]
    .filter(Boolean)
    .join("\n");
  const template = descriptor.template?.ast as TemplateNode | undefined;
  const rendersPrompt =
    !!descriptor.template && /<ConsoleCopyPrompt[\s>]/.test(descriptor.template.content);
  return [
    ...(template ? templateAsks(file, template, partTags(script)) : []),
    ...[descriptor.script?.content, descriptor.scriptSetup?.content].flatMap((block) =>
      block ? scriptAsks(file, source, block, rendersPrompt) : [],
    ),
  ];
}

function exempt(ask: Ask): NotAsk | undefined {
  return notAsks.find((entry) => entry.file === ask.file && ask.ask.startsWith(entry.ask));
}

function instruction(ask: Ask): string {
  return `${ask.file}:${ask.line} shows ${ask.ask} without a Copy prompt. If the user must run or paste it, add a prompt to the right client/prompts/<group>.ts with a sample in promptSamples that links the exact docs heading, then wrap the ask in <ConsoleCopyPrompt :prompt="..."> or render the ConsoleCopyPrompt before it in the same container. If it is not an ask (a value viewer, or a step the Console does itself), add { file: "${ask.file}", ask: "${ask.ask}", reason } to notAsks in packages/vite-hub/test/console-asks.test.ts.`;
}

const files = [...vueFiles(runtimeDir)];
const asks = files.flatMap(asksIn);

describe("Console asks", () => {
  it("reads the Console components and account pages", () => {
    expect(files.map(fileLabel)).toEqual(
      expect.arrayContaining([
        "components/console-account-home.vue",
        "components/console-copy-prompt.vue",
        "client/app.vue",
      ]),
    );
  });

  it("leads every code or command the user must run with a Copy prompt", () => {
    expect(asks.filter((ask) => !exempt(ask)).map(instruction)).toEqual([]);
  });

  it.each(notAsks)("$file: $ask is still shown, so its exemption is needed", (entry) => {
    expect(
      asks.some((ask) => exempt(ask) === entry),
      `${entry.file} no longer shows ${entry.ask}. Remove it from notAsks.`,
    ).toBe(true);
  });

  it.each(Object.keys(parts))("%s is still a Console part", (file) => {
    expect(files.map(fileLabel)).toContain(file);
  });
});

describe("ask detection", () => {
  const check = (template: string) =>
    templateAsks(
      "x.vue",
      parse(`<template>${template}</template>`).descriptor.template!.ast as TemplateNode,
      new Set(["ConsoleAccountSnippet"]),
    ).map((ask) => ask.ask);

  it("finds code blocks, pre, parts, and CLI commands", () => {
    expect(
      check(
        `<CodeBlock /><pre>{{ value }}</pre><ConsoleAccountSnippet /><p>Run <code>vitehub link</code>.</p><UKbd title="npx vite-hub" />`,
      ),
    ).toEqual(["<CodeBlock>", "<pre>", "<ConsoleAccountSnippet>", "vitehub link", "npx vite-hub"]);
  });

  it("accepts an ask inside the Copy prompt or after it in the same container", () => {
    expect(check(`<ConsoleCopyPrompt prompt="x"><CodeBlock /></ConsoleCopyPrompt>`)).toEqual([]);
    expect(
      check(`<div><ConsoleCopyPrompt prompt="x" /><p>Run <code>pnpm dev</code>.</p></div>`),
    ).toEqual([]);
  });

  it("rejects an ask before the Copy prompt or in another container", () => {
    expect(check(`<div><pre>x</pre><ConsoleCopyPrompt prompt="x" /></div>`)).toEqual(["<pre>"]);
    expect(check(`<div><ConsoleCopyPrompt prompt="x" /></div><code>vitehub deploy</code>`)).toEqual(
      ["vitehub deploy"],
    );
  });

  it("ignores prose that names ViteHub", () => {
    expect(check(`<p>ViteHub runs vite-hub here. The vitehub CLI reads it.</p>`)).toEqual([]);
  });
});
