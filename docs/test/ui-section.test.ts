import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { docsSidebarGroups } from "@vite-hub/docs";
import { createDocsManifest } from "@vite-hub/docs/server";
import { describe, expect, it } from "vitest";

const docsRoot = resolve(import.meta.dirname, "..");
const uiRoot = resolve(docsRoot, "content/docs/ui");
const manifest = await createDocsManifest({ dir: resolve(docsRoot, "content"), base: "/docs" });
const ui = manifest.sections.find(section => section.id === "ui")!;
const read = (page: string) => readFileSync(resolve(uiRoot, `${page}.md`), "utf8");

describe("ViteHub UI section", () => {
  it("lists the start pages, then the AI components, in sidebar order", () => {
    const groups = docsSidebarGroups(ui);
    const rows = (label: string) => groups.find(group => group.label === label)?.pages.map(page => [page.title, page.path]);

    expect(groups.map(group => group.label)).toEqual(["Start", "AI components", "Blocks", "Parts", "Chat", "Collaboration", "Agent work", "Utilities"]);
    expect(rows("Start")).toEqual([
      ["Overview", "/docs/ui"],
      ["Get started", "/docs/ui/get-started"],
      ["Where does it belong?", "/docs/ui/where-does-it-belong"],
      ["From Reka UI", "/docs/ui/from-reka-ui"],
      ["From Nuxt UI", "/docs/ui/from-nuxt-ui"],
    ]);
    expect(rows("AI components")).toEqual([
      ["AI components", "/docs/ui/ai-components"],
      ["Installation", "/docs/ui/installation"],
      ["Chat tutorial", "/docs/ui/chat-tutorial"],
      ["Agent UI", "/docs/ui/agent-ui"],
      ["Web chat", "/docs/ui/web-chat"],
    ]);
  });

  it("links the pages that other sections own instead of copying them", () => {
    expect(ui.related).toEqual(expect.arrayContaining(["agents", "forms"]));
  });

  it("keeps scripts out of the page that says where a bug belongs", () => {
    const page = read("where-does-it-belong");
    expect(page).not.toMatch(/<script\b/);
  });
});
