import { describe, expect, it } from "vitest";
import { h } from "vue";
import { renderToString } from "vue/server-renderer";
import { PrimitiveRail, PrimitiveRailItem, PrimitiveRailLayout, type PrimitiveRailSlotProps } from "../src/primitive-rail.ts";

it("keeps a closed drawer out of the server-rendered page", async () => {
  const html = await renderToString(h(PrimitiveRail, { drawer: true, label: "Sections", open: false }, () =>
    h(PrimitiveRailItem, { label: "Files" })));
  expect(html).not.toContain("<nav");
  expect(html).not.toContain("Files");
});

it("starts the drawer expanded unless the controlled value closes it", async () => {
  const render = (open?: boolean) => renderToString(h(PrimitiveRail, {
    defaultOpen: true, drawer: true, label: "Sections", open,
  }, { header: ({ expanded }: PrimitiveRailSlotProps) => expanded ? "Expanded" : "Collapsed" }));
  expect(await render()).toContain("Expanded");
  expect(await render(false)).not.toContain("<nav");
});

describe("PrimitiveRailLayout", () => {
  it("places the current app target before the section list and page", async () => {
    const html = await renderToString(h(PrimitiveRailLayout, null, {
      rail: () => h(PrimitiveRail, { label: "Sections" }, () => h(PrimitiveRailItem, { current: true, label: "Files" })),
      sidebar: () => h("nav", "File list"),
      default: () => h("main", "File content"),
    }));
    expect(html).toContain('aria-current="page"');
    expect(html).toMatch(/aria-label="Files".*vh-rail-layout__sidebar.*File list.*vh-rail-layout__content.*File content/);
  });

  it("leaves no sidebar column when the slot is absent", async () => {
    const html = await renderToString(h(PrimitiveRailLayout, null, () => h("main", "Page")));
    expect(html).not.toContain("vh-rail-layout__sidebar");
    expect(html).toContain("<main>Page</main>");
  });
});

it("keeps a pinned rail expanded for its slots and its root", async () => {
  const html = await renderToString(h(PrimitiveRail, { label: "Sections", pinned: true }, {
    header: ({ expanded }: PrimitiveRailSlotProps) => expanded ? "Expanded" : "Collapsed",
  }));
  expect(html).toContain("Expanded");
  expect(html).toMatch(/<nav[^>]*data-expanded[^>]*data-pinned/);
});
