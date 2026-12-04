import type { DocsAppPage, DocsSection } from "@vite-hub/docs";

export interface LearnFacts {
  steps: number;
  minutes: number;
}

export interface LearnEntry {
  title: string;
  description: string;
  product: string;
  icon: string | null;
  to: string;
  page: string;
  steps: number;
  minutes: number;
}

export interface LearnQuickstartGroup {
  product: string;
  icon: string | null;
  entries: LearnEntry[];
}

export interface LearnCatalog {
  browser: LearnEntry[];
  projects: LearnEntry[];
  quickstarts: LearnQuickstartGroup[];
}

export function buildLearnCatalog(input: {
  sections: readonly DocsSection<DocsAppPage>[]
  runnable: readonly { path: string, lesson: string }[]
  facts: Readonly<Record<string, LearnFacts>>
}): LearnCatalog {
  const runnable = new Map(input.runnable.map(tutorial => [tutorial.lesson, tutorial.path]));
  const catalog: LearnCatalog = { browser: [], projects: [], quickstarts: [] };
  for (const section of input.sections) {
    const entries: LearnEntry[] = [];
    for (const page of section.pages) {
      if (page.layout !== "tutorial" || !page.navigation) continue;
      const learn = runnable.get(page.path);
      const facts = input.facts[page.path] ?? { steps: 0, minutes: 5 };
      const entry: LearnEntry = {
        title: page.sourceTitle || page.title,
        description: page.description ?? "",
        product: section.title,
        icon: page.icon ?? section.icon,
        to: learn ?? page.path,
        page: page.path,
        ...facts,
      };
      if (learn) catalog.browser.push(entry);
      else if (page.tutorial === "project") catalog.projects.push(entry);
      else entries.push(entry);
    }
    if (entries.length) catalog.quickstarts.push({ product: section.title, icon: section.icon, entries });
  }
  const order = input.runnable.map(tutorial => tutorial.lesson);
  catalog.browser.sort((a, b) => order.indexOf(a.page) - order.indexOf(b.page));
  return catalog;
}

export function filterQuickstarts(groups: readonly LearnQuickstartGroup[], query: string): LearnQuickstartGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...groups];
  return groups.flatMap((group) => {
    const entries = group.entries.filter((entry) => {
      const text = `${entry.title} ${entry.description} ${entry.product}`.toLowerCase();
      return words.every(word => text.includes(word));
    });
    return entries.length ? [{ ...group, entries }] : [];
  });
}

export function learnMeta(entry: Pick<LearnEntry, "steps" | "minutes">): string {
  const parts = entry.steps ? [`${entry.steps} ${entry.steps === 1 ? "step" : "steps"}`] : [];
  return [...parts, `About ${entry.minutes} min`].join(" · ");
}
