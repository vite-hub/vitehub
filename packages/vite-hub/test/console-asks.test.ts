import { readdirSync, readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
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
  count?: number;
}

const runtimeDir = new URL("../src/console/runtime/", import.meta.url);
const promptName = "ConsoleCopyPrompt";
const askTags = new Set(["CodeBlock", "pre"]);
const cliCommand =
  /((?:vitehub|npx|pnpm)(?:[ \t]+(?:@[\w.-]+\/[\w.-]+|--?[\w][\w-]*|[a-z][\w:-]*)){1,2})/;
const templateCommand = new RegExp(`(?:^|[\\s\u0060"'(>])${cliCommand.source}`, "g");
const scriptCommand = new RegExp(`["'\u0060]${cliCommand.source}`, "g");
const fixValue = /[\w$]+(?:\??\.[\w$]+)*\??\.fix\b/;
const shownProps = new Set(["bind", "text", "html"]);

const parts: Record<string, string> = {
  "components/console-account-snippet.vue":
    "The app config snippet. Its callers show it, and the gate checks each caller.",
};

const notAsks: NotAsk[] = [
  {
    file: "components/console-project-gate.vue",
    ask: "gate.problem.fix",
    reason: "MCP sign-in failure. The fix is a step for the person in the MCP client, not a change to the app.",
  },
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
    count: 2,
    reason: "Value viewer for code in an Agent session.",
  },
  {
    file: "components/console-mcp-checks.vue",
    ask: "finding.fix",
    reason: "The advice is for the connected MCP server. The account can inspect any server without opening an app.",
  },
  {
    file: "components/console-mcp-content.vue",
    ask: "<pre>",
    count: 8,
    reason: "Value viewer for MCP tool results. The Console runs the call.",
  },
  {
    file: "components/console-document-editor.vue",
    ask: "<pre>",
    count: 3,
    reason: "Shows document source and diffs inside the editor.",
  },
  {
    file: "components/console-setup.vue",
    ask: "<pre>",
    count: 2,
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
    ask: "vitehub add can",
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
  return relative(fileURLToPath(runtimeDir), fileURLToPath(url)).split(sep).join("/");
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

function shownFix(node: TemplateNode): string | undefined {
  const shown =
    node.type === 5 && typeof node.content === "object"
      ? [node.content.content as string]
      : (node.props ?? []).flatMap((prop) =>
          prop.type === 7 && shownProps.has(prop.name) ? [prop.exp?.content ?? ""] : [],
        );
  return shown.map((text) => fixValue.exec(text)?.[0]).find(Boolean);
}

function directive(node: TemplateNode, name: string, arg?: string): string | undefined {
  return (node.props ?? [])
    .find((prop) => prop.type === 7 && prop.name === name && prop.arg?.content === arg)
    ?.exp?.content?.trim();
}

function isPrompt(node: TemplateNode | undefined): boolean {
  return node?.type === 1 && !!node.tag && tagName(node.tag) === promptName;
}

function excludesPrompt(expression: ts.Expression, prompts: string[]): boolean {
  if (ts.isParenthesizedExpression(expression)) return excludesPrompt(expression.expression, prompts);
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return excludesPrompt(expression.left, prompts) || excludesPrompt(expression.right, prompts);
  }
  return ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.ExclamationToken &&
    prompts.includes(expression.operand.getText());
}

function withoutPrompt(node: TemplateNode, prompts: string[], previous: TemplateNode | undefined): boolean {
  const condition = directive(node, "if") ?? directive(node, "else-if");
  if (condition) {
    const [statement] = ts.createSourceFile("condition.ts", `(${condition})`, ts.ScriptTarget.Latest, true).statements;
    if (statement && ts.isExpressionStatement(statement) && excludesPrompt(statement.expression, prompts)) return true;
  }
  if (!(node.props ?? []).some((prop) => prop.type === 7 && prop.name === "else")) return false;
  if (!previous || !isPrompt(previous)) return false;
  const shown = directive(previous, "bind", "prompt");
  return !!shown && directive(previous, "if") === shown;
}

function templateAsks(file: string, root: TemplateNode, tags: Set<string>): Ask[] {
  const asks: Ask[] = [];
  const prompts: string[] = [];
  const collect = (node: TemplateNode): void => {
    const prompt = isPrompt(node) ? directive(node, "bind", "prompt") : undefined;
    if (prompt) prompts.push(prompt);
    for (const child of node.children ?? []) collect(child);
  };
  collect(root);
  const visit = (node: TemplateNode, covered: boolean, fixCovered: boolean, previous?: TemplateNode): void => {
    const tag = node.type === 1 && node.tag ? tagName(node.tag) : undefined;
    fixCovered ||= covered || withoutPrompt(node, prompts, previous);
    if (tag && (askTags.has(tag) || tags.has(tag))) {
      if (!covered) asks.push({ file, line: node.loc.start.line, ask: `<${tag}>` });
      return;
    }
    if (!covered) {
      for (const text of nodeTexts(node)) {
        for (const match of text.matchAll(templateCommand)) {
          asks.push({ file, line: node.loc.start.line, ask: match[1]! });
        }
      }
    }
    if (!fixCovered) {
      const fix = shownFix(node);
      if (fix) asks.push({ file, line: node.loc.start.line, ask: fix });
    }
    const inside = covered || tag === promptName;
    let sibling: TemplateNode | undefined;
    for (const child of node.children ?? []) {
      visit(child, inside, fixCovered || inside, sibling);
      if (child.type !== 3 && (child.type !== 2 || typeof child.content !== "string" || child.content.trim())) {
        sibling = child;
      }
    }
  };
  visit(root, false, false);
  return asks;
}

function scriptAsks(file: string, script: string, firstLine: number): Ask[] {
  const code = script
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(
      /(^|\s)(\/\/.*)$/gm,
      (_, space: string, comment: string) => space + " ".repeat(comment.length),
    );
  return [...code.matchAll(scriptCommand)].map((match) => ({
    file,
    line: firstLine + code.slice(0, match.index).split("\n").length - 1,
    ask: match[1]!,
  }));
}

function asksIn(file: string, source: string, tags = new Set<string>()): Ask[] {
  if (file in parts) return [];
  const { descriptor, errors } = parse(source, { filename: file });
  if (errors.length) throw new Error(`Cannot parse ${file}: ${errors.join("; ")}`);
  const script = [descriptor.script?.content, descriptor.scriptSetup?.content]
    .filter(Boolean)
    .join("\n");
  const template = descriptor.template?.ast as TemplateNode | undefined;
  return [
    ...(template ? templateAsks(file, template, new Set([...tags, ...partTags(script)])) : []),
    ...[descriptor.script, descriptor.scriptSetup].flatMap((block) =>
      block ? scriptAsks(file, block.content, block.loc.start.line) : [],
    ),
  ];
}

function exempt(ask: Ask): NotAsk | undefined {
  return notAsks.find((entry) => entry.file === ask.file && entry.ask === ask.ask);
}

function unexempted(asks: Ask[]): Ask[] {
  const used = new Map<NotAsk, number>();
  return asks.filter((ask) => {
    const exemption = exempt(ask);
    if (!exemption) return true;
    const count = (used.get(exemption) ?? 0) + 1;
    used.set(exemption, count);
    return count > (exemption.count ?? 1);
  });
}

function instruction(ask: Ask): string {
  if (fixValue.test(ask.ask)) {
    return `${ask.file}:${ask.line} shows the fix ${ask.ask} without a Copy prompt. Build the prompt with consoleFixPrompt() from client/prompts/problem.ts and show the fix inside <ConsoleCopyPrompt :prompt="...">. Show it alone only where no prompt exists: under v-if="!<prompt>", or in the v-else of <ConsoleCopyPrompt v-if="<prompt>" :prompt="<prompt>">. If the fix is not a step for the app, record it with a reason in notAsks in packages/vite-hub/test/console-asks.test.ts.`;
  }
  return `${ask.file}:${ask.line} shows ${ask.ask} without a Copy prompt. If the user must run or paste it, add a prompt to the right client/prompts/<group>.ts with a sample in promptSamples that links the exact docs heading. Put the ask (including script command literals) in the template inside <ConsoleCopyPrompt :prompt="...">. If it is not an ask (a value viewer, or a step the Console does itself), record it with a reason in notAsks in packages/vite-hub/test/console-asks.test.ts.`;
}

const files = [...vueFiles(runtimeDir)];
const asks = files.flatMap((url) => asksIn(fileLabel(url), readFileSync(url, "utf8")));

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
    expect(unexempted(asks).map(instruction)).toEqual([]);
  });

  it.each(notAsks)("$file: $ask still needs exactly its exemption count", (entry) => {
    expect(
      asks.filter((ask) => exempt(ask) === entry).length,
      `${entry.file}: Review the exemption count for ${entry.ask} in notAsks.`,
    ).toBe(entry.count ?? 1);
  });

  it.each(Object.keys(parts))("%s is still a Console part", (file) => {
    expect(files.map(fileLabel)).toContain(file);
  });
});

describe("ask detection", () => {
  const check = (template: string) =>
    asksIn("x.vue", `<template>${template}</template>`, new Set(["ConsoleAccountSnippet"])).map(
      (ask) => ask.ask,
    );

  it("finds code blocks, pre, parts, and CLI commands", () => {
    expect(
      check(
        `<CodeBlock /><pre>{{ value }}</pre><ConsoleAccountSnippet /><p>Run <code>vitehub link</code>.</p><UKbd title="npx vite-hub" />`,
      ),
    ).toEqual(["<CodeBlock>", "<pre>", "<ConsoleAccountSnippet>", "vitehub link", "npx vite-hub"]);
  });

  it("accepts asks inside a Copy prompt", () => {
    expect(check(`<ConsoleCopyPrompt prompt="x"><CodeBlock /></ConsoleCopyPrompt>`)).toEqual([]);
    expect(
      check(
        `<div><ConsoleCopyPrompt v-if="ready" prompt="x"><p>Run <code>pnpm dev</code>.</p></ConsoleCopyPrompt></div>`,
      ),
    ).toEqual([]);
  });

  it("rejects an ask in a different branch from its sibling prompt", () => {
    expect(
      check(`<ConsoleCopyPrompt v-if="ready" prompt="x" /><code v-else>vitehub update</code>`),
    ).toEqual(["vitehub update"]);
  });

  it("rejects displayed script commands even with an unrelated prompt", () => {
    expect(
      asksIn(
        "x.vue",
        `<script setup>const command = "vitehub update";</script>
      <template><ConsoleCopyPrompt prompt="Other task" /><code>{{ command }}</code></template>`,
      ),
    ).toEqual([{ file: "x.vue", line: 1, ask: "vitehub update" }]);
  });

  it("finds scoped packages and leading flags in the template and script", () => {
    expect(
      check(`<code>npx @vite-hub/codemods --dry-run</code><code>pnpm --silent test</code>`),
    ).toEqual(["npx @vite-hub/codemods --dry-run", "pnpm --silent test"]);
    expect(
      asksIn("x.vue", `<script setup>const command = 'npx --yes @vite-hub/codemods';</script>`),
    ).toEqual([{ file: "x.vue", line: 1, ask: "npx --yes @vite-hub/codemods" }]);
  });

  it("does not share a value viewer exemption with another pre block", () => {
    const file = "components/console-cache.vue";
    expect(
      unexempted(
        asksIn(file, `<template><pre>{{ value }}</pre>\n<pre>vitehub deploy</pre></template>`),
      ),
    ).toEqual([{ file, line: 2, ask: "<pre>" }]);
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

  it("accepts a fix inside the Copy prompt, or where no prompt exists", () => {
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
    expect(
      check(`<ConsoleCopyPrompt v-if="ready" :prompt="fixPrompt" /><p v-else>{{ problem.fix }}</p>`),
    ).toEqual(["problem.fix"]);
  });

  it.each(["", 'v-if="!fixPrompt || forceShow"', 'v-if="!fixPromptExtra"'])(
    "rejects a fix after the prompt without a fallback guard: %s",
    (guard) => {
      expect(check(`<ConsoleCopyPrompt v-if="fixPrompt" :prompt="fixPrompt" /><p ${guard}>{{ problem.fix }}</p>`))
        .toEqual(["problem.fix"]);
    },
  );

  it("ignores prose that names ViteHub", () => {
    expect(check(`<p>ViteHub runs vite-hub here. The vitehub CLI reads it.</p>`)).toEqual([]);
  });
});
