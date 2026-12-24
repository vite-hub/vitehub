import { describe, expect, it } from "vitest";
import { createCodeHighlight, highlightCode, plainCodeLines } from "../src/highlight-core.ts";
import { createLatestFunctions, sameContent } from "../src/internal/shallow.ts";

describe("createCodeHighlight", () => {
  it("never shows an older highlight that ends after a newer one", async () => {
    const shown: unknown[] = [];
    const highlight = createCodeHighlight((lines) => shown.push(lines));

    highlight.set("const older = 1", "ts");
    highlight.set("newer", "a language Shiki does not load");
    const older = await highlightCode("const older = 1", "ts");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(older[0]!.length).toBeGreaterThan(1);
    expect(shown).toEqual([plainCodeLines("newer", "text")]);
  });

  it("shows nothing after cancel", async () => {
    const shown: unknown[] = [];
    const highlight = createCodeHighlight((lines) => shown.push(lines));

    highlight.set("const a = 1", "ts");
    highlight.cancel();
    await highlightCode("const a = 1", "ts");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(shown).toEqual([]);
  });
});

describe("options that are new objects on each render", () => {
  it("compares plain objects and arrays by content and everything else by identity", () => {
    const handler = () => {};
    expect(sameContent({ a: [1, { b: handler }] }, { a: [1, { b: handler }] })).toBe(true);
    expect(sameContent({ a: [1, { b: handler }] }, { a: [1, { b: () => {} }] })).toBe(false);
    expect(sameContent({ a: undefined }, { b: undefined })).toBe(false);
    expect(sameContent(new Map(), new Map())).toBe(false);
  });

  it("keeps one function per place that calls the newest one, at any depth", () => {
    const withLatest = createLatestFunctions();
    const optionsOf = (turn: number) => ({ menu: { items: [{ onOpen: () => `open ${turn}` }] }, onSelect: () => `select ${turn}` });
    const first = withLatest(optionsOf(1));
    const second = withLatest(optionsOf(2));

    expect(sameContent(first, second)).toBe(true);
    expect(first.onSelect()).toBe("select 2");
    expect(first.menu.items[0]!.onOpen()).toBe("open 2");
    expect(sameContent(second, withLatest({ ...optionsOf(3), onSelect: undefined }))).toBe(false);
  });
});
