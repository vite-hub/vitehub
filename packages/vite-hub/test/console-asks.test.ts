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
    arg?: { content?: string };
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
const fixValue = /[\w$]+(?:\??\.[\w$]+)*\??\.fix\b/;
const shownProps = new Set(["bind", "text", "html"]);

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

function shownFix(node: TemplateNode): string | undefined {
  const shown =
    node.type === 5 && typeof node.content === "object"
      ? [node.content.content as string]
      : (node.props ?? []).flatMap((prop) =>
          prop.type === 7 && shownProps.has(prop.name) ? [prop.exp?.content ?? ""] : [],
        );
  return shown.map((text) => fixValue.exec(text)?.[0]).find(Boolean);
}

function walk(node: TemplateNode, visit: (node: TemplateNode) => void): void {
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

function promptValues(root: TemplateNode): string[] {
  const values: string[] = [];
  walk(root, (node) => {
    if (node.type !== 1 || !node.tag || tagName(node.tag) !== promptName) return;
    for (const prop of node.props ?? []) {
      if (prop.type === 7 && prop.name === "bind" && prop.arg?.content === "prompt" && prop.exp?.content) {
        values.push(prop.exp.content.trim());
      }
    }
  });
  return values;
}

function withoutPrompt(node: TemplateNode, prompts: string[]): boolean {
  return (node.props ?? []).some(
    (prop) =>
      prop.type === 7 &&
      (prop.name === "if" || prop.name === "else-if") &&
      prompts.some((prompt) => prop.exp?.content?.includes(`!${prompt}`)),
  );
}

function templateAsks(file: string, root: TemplateNode, tags: Set<string>): Ask[] {
  const asks: Ask[] = [];
  const prompts = promptValues(root);
  const visit = (node: TemplateNode, covered: boolean): void => {
    const tag = node.type === 1 && node.tag ? tagName(node.tag) : undefined;
    if (!covered && withoutPrompt(node, prompts)) covered = true;
    if (tag && (askTags.has(tag) || tags.has(tag))) {
      if (!covered) asks.push({ file, line: node.loc.start.line, ask: `<${tag}>` });
      return;
    }
    if (!covered) {
      const command = nodeTexts(node).map(cli).find(Boolean) ?? shownFix(node);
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
  if (fixValue.test(ask.ask)) {
    return `${ask.file}:${ask.line} shows the fix ${ask.ask} without a Copy prompt. Build the prompt with consoleFixPrompt() from client/prompts/problem.ts, show the fix inside <ConsoleCopyPrompt :prompt="...">, and show it alone only when there is no prompt: in the v-else of the Copy prompt, or under v-if="!<prompt>". If the fix is not a step for the app, add { file: "${ask.file}", ask: "${ask.ask}", reason } to notAsks in packages/vite-hub/test/console-asks.test.ts.`;
  }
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

  it("leads every code, command, or fix the user must apply with a Copy prompt", () => {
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

  it("finds a fix that a template shows, but not a fix in a condition", () => {
    expect(
      check(
        `<p>{{ head.diagnostic.fix }}</p><UAlert :description="[error.why, error?.fix].join(' ')" /><ConsoleCodeText v-if="problem.fix" :text="why" />`,
      ),
    ).toEqual(["head.diagnostic.fix", "error?.fix"]);
  });

  it("accepts a fix inside the Copy prompt, or in a branch without it", () => {
    expect(
      check(
        `<div><p v-if="problem.fix && !fixPrompt">{{ problem.fix }}</p></div><ConsoleCopyPrompt v-if="fixPrompt" :prompt="fixPrompt"><p>{{ problem.fix }}</p></ConsoleCopyPrompt><p v-else>{{ problem.fix }}</p>`,
      ),
    ).toEqual([]);
  });

  it("rejects a fix beside a Copy prompt that does not hide it", () => {
    expect(
      check(
        `<div><p v-if="problem.fix">{{ problem.fix }}</p></div><ConsoleCopyPrompt :prompt="fixPrompt" />`,
      ),
    ).toEqual(["problem.fix"]);
  });

  it("ignores prose that names ViteHub", () => {
    expect(check(`<p>ViteHub runs vite-hub here. The vitehub CLI reads it.</p>`)).toEqual([]);
  });
});
