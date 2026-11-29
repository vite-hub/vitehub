import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createDocsParser, toRawMarkdown } from "@vite-hub/docs/server";
import { agentPromptProblems } from "@vite-hub/ui";
import { describe, expect, it } from "vitest";

type Node = Awaited<ReturnType<ReturnType<typeof createDocsParser>>>["nodes"][number];

const docsRoot = resolve(import.meta.dirname, "../content/docs");
const redirects = readFileSync(resolve(import.meta.dirname, "../modules/vitehub-docs/redirects.ts"), "utf8");
const parse = createDocsParser();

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
  for (const node of nodes) {
    if (typeof node === "string") continue;
    const [tag, props, ...children] = node;
    const id = typeof props?.id === "string" ? props.id : undefined;
    if (/^h[2-6]$/.test(tag) && id) {
      ids.add(id);
      under = id;
    }
    if (tag === "copy-prompt") prompts.push({ prompt: children.map(text).join("").replace(/\s+/g, " ").trim(), under });
  }
  return { ids, prompts };
}

const files = globSync("**/*.md", { cwd: docsRoot, exclude: ["**/diagnostics/**"] })
  .filter(file => /^::copy-prompt\s*$/m.test(readFileSync(resolve(docsRoot, file), "utf8")))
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
    ]));
    expect(blocks.length).toBeGreaterThanOrEqual(5);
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
