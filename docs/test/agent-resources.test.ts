import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const docsRoot = resolve(import.meta.dirname, "..");
const contentRoot = resolve(docsRoot, "content/docs");
const aiResourcePages = [
  resolve(contentRoot, "getting-started", "coding-agents.md"),
  resolve(contentRoot, "getting-started", "markdown-pages.md"),
];
const skillsCapabilityPage = resolve(contentRoot, "agents", "capabilities", "skills.md");

function readFiles(paths: string[]) {
  return paths.map(path => ({
    path,
    source: readFileSync(path, "utf8"),
  }));
}

describe("AI resource pages", () => {
  it("keeps published agent resources free of private filesystem paths", () => {
    const files = readFiles(aiResourcePages);

    for (const file of files) {
      expect(file.source, relative(docsRoot, file.path)).not.toMatch(/(?:\/Users\/|\/home\/[^/]+\/|file:\/\/|[A-Za-z]:\\Users\\)/);
    }
  });

  it("keeps raw docs links aligned with current content routes", () => {
    const files = readFiles(aiResourcePages);
    const urls = files.flatMap(({ source }) => [...source.matchAll(/https:\/\/vitehub\.dev\/raw\/docs(?:\/([^\s`)]+))?/g)]
      .map(match => match[1])
      .filter((path): path is string => Boolean(path?.endsWith(".md"))));

    expect(urls.length).toBeGreaterThan(0);
    for (const rawPath of urls) {
      expect(rawPath).not.toMatch(/(?:^|\/)index\.md$/);
      const directPath = resolve(contentRoot, rawPath);
      const sectionIndexPath = resolve(contentRoot, rawPath.replace(/\.md$/, "/index.md"));
      expect(existsSync(directPath) || existsSync(sectionIndexPath), rawPath).toBe(true);
    }
  });
});

describe("skills() documentation", () => {
  it("documents an inspectable path and missing-file smoke test", () => {
    const page = readFileSync(skillsCapabilityPage, "utf8");

    expect(page).toContain("pnpm vitehub agent get support --json");
    expect(page).toContain("select(.id == \"skills\") | .metadata");
    expect(page).toContain("'::skill{path=\"skills/review\"}'");
    expect(page).toContain("'::'");
    expect(page).toContain('"skillPath": "skills/review/SKILL.md"');
    expect(page).toContain("skills() requires workspace path skills/review/SKILL.md");
  });
});
