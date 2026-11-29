import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createDocsParser, toRawMarkdown } from "@vite-hub/docs/server";
import { agentPromptProblems } from "@vite-hub/ui";
import { describe, expect, it } from "vitest";

type Node = Awaited<ReturnType<ReturnType<typeof createDocsParser>>>["nodes"][number];

interface PromptModule {
  promptSamples: Record<string, readonly (readonly unknown[])[]>;
  [name: string]: unknown;
}

const docsRoot = resolve(import.meta.dirname, "../content/docs");
const consoleRuntime = resolve(import.meta.dirname, "../../packages/vite-hub/src/console/runtime");
const redirects = readFileSync(resolve(import.meta.dirname, "../modules/vitehub-docs/redirects.ts"), "utf8").split("export const docsLegacyFragmentRedirects")[0]!;
const parse = createDocsParser();
const noSetupStep = new Set(["/docs/console/limits-and-errors", "/docs/console/mcp-client"]);

function pagePath(file: string): string {
  return `/docs/${file.replace(/\.md$/, "").replace(/(?:^|\/)index$/, "")}`.replace(/\/$/, "");
}

function docsFile(pathname: string): string | undefined {
  const page = pathname.replace(/^\/docs\/?/, "").replace(/\/$/, "");
  return [`${page}.md`, `${page ? `${page}/` : ""}index.md`].find(file => existsSync(resolve(docsRoot, file)));
}

function text(node: Node): string {
  if (typeof node === "string") return node;
  const [tag, , ...children] = node;
  const inner = children.map(text).join("");
  return tag === "code" ? `\`${inner}\`` : inner;
}

async function headings(file: string): Promise<{ ids: Set<string>, prompts: { prompt: string, under?: string }[] }> {
  const { nodes } = await parse(readFileSync(resolve(docsRoot, file), "utf8"));
  const ids = new Set<string>();
  const prompts: { prompt: string, under?: string }[] = [];
  let under: string | undefined;
  const walk = (node: Node): void => {
    if (typeof node === "string") return;
    const [tag, props, ...children] = node;
    const id = typeof props?.id === "string" ? props.id : undefined;
    if (/^h[2-6]$/.test(tag) && id) {
      ids.add(id);
      under = id;
    }
    if (tag === "copy-prompt") prompts.push({ prompt: children.map(text).join("").replace(/\s+/g, " ").trim(), under });
    else children.forEach(walk);
  };
  nodes.forEach(walk);
  return { ids, prompts };
}

async function consoleSetupPages(): Promise<string[]> {
  const modules = globSync("client/prompts/*.ts", { cwd: consoleRuntime });
  const prompts = await Promise.all(modules.map(async (file) => {
    const module = await import(new URL(`../../packages/vite-hub/src/console/runtime/${file}`, import.meta.url).href) as PromptModule;
    return Object.entries(module.promptSamples).flatMap(([name, samples]) => {
      const build = module[name];
      if (typeof build !== "function") throw new TypeError(`${file} has samples for ${name}, which it does not export as a function.`);
      return samples.map(input => new URL(String(build(...input)).split(" ").at(-1)!).pathname);
    });
  }));
  const webhooks = readFileSync(resolve(consoleRuntime, "components/console-webhooks.vue"), "utf8");
  const webhooksSetup = webhooks.match(/:docs="`\$\{consoleDocsBase\}(\/[\w/-]+)/)?.[1];
  expect(webhooksSetup, "Webhooks empty-state setup link").toBeDefined();
  return [...new Set([...prompts.flat(), `/docs${webhooksSetup}`].map(page => page.replace(/\/$/, "")))].sort();
}

const files = globSync("**/*.md", { cwd: docsRoot, exclude: ["**/diagnostics/**"] })
  .filter(file => /^:{2,}copy-prompt\s*$/m.test(readFileSync(resolve(docsRoot, file), "utf8")))
  .sort();
const blocks = (await Promise.all(files.map(async (file) => {
  const { prompts } = await headings(file);
  return prompts.map((block, index) => ({ label: `${file} #${index + 1}`, file, ...block }));
}))).flat();

describe("docs Copy prompt blocks", () => {
  it("has a block on each setup page that the Console links", () => {
    expect(files).toEqual(expect.arrayContaining([
      "auth/console.md",
      "cli/project.md",
      "comments/configure.md",
      "console/get-started.md",
      "queue/get-started.md",
    ]));
    expect(blocks.length).toBeGreaterThanOrEqual(5);
  });

  it("has a block on each setup page that a Console section or Console prompt links", async () => {
    const pages = await consoleSetupPages();
    expect(pages.length).toBeGreaterThanOrEqual(20);
    const withPrompt = new Set(blocks.map(({ file }) => pagePath(file)));
    const missing = pages.filter(page => !noSetupStep.has(page) && !withPrompt.has(page));
    expect(missing).toEqual([]);
    for (const page of pages) expect(docsFile(page), `${page} is not a file in docs/content/docs`).toBeDefined();
  });

  it.each(blocks)("$label follows the prompt rule", ({ prompt }) => {
    expect(agentPromptProblems(prompt), prompt).toEqual([]);
  });

  it.each(blocks)("$label links its own page and the heading it sits under", async ({ file, prompt, under }) => {
    const url = new URL(prompt.split(" ").at(-1)!);
    expect(redirects, `${url.pathname} redirects`).not.toContain(`"${url.pathname.replace(/\/$/, "")}":`);
    const target = docsFile(url.pathname);
    expect(target, `${url.pathname} is not a file in docs/content/docs`).toBeDefined();
    expect(pagePath(target!)).toBe(pagePath(file));
    expect((await headings(target!)).ids, prompt).toContain(url.hash.slice(1));
    expect(url.hash.slice(1)).toBe(under);
  });

  it.each(blocks)("$label stays a plain paragraph in raw Markdown", ({ file, prompt }) => {
    const raw = toRawMarkdown(readFileSync(resolve(docsRoot, file), "utf8"), { siteUrl: "https://vitehub.dev" });
    expect(raw).not.toContain("copy-prompt");
    expect(raw.split("\n")).toContain(prompt);
  });
});
