import { expect, it, vi } from "vitest";
import { createUploads, markdownMenuItems, markdownToolbarItems, suggestionGroups } from "../src/editor-core.ts";

const file = new File(["x"], "pixel.png", { type: "image/png" });

it("offers no upload options and no Image item until an upload is set", () => {
  let source: Parameters<typeof createUploads>[0] extends () => infer R ? R : never = {};
  const uploads = createUploads(() => source);
  expect(uploads.enabled()).toBe(false);
  expect(uploads.options()).toBeUndefined();
  expect(markdownMenuItems(false).some(item => item.kind === "image")).toBe(false);
  source = { upload: async () => "https://example.test/a.png" };
  expect(uploads.enabled()).toBe(true);
  expect(uploads.options()).toBeDefined();
  expect(markdownMenuItems(true).some(item => item.kind === "image")).toBe(true);
});

it("keeps one options object and sends through the upload that is current, and reports to the current onError", async () => {
  const first = vi.fn(async () => "first");
  const second = vi.fn(async () => "second");
  const errors: unknown[] = [];
  let source: Parameters<typeof createUploads>[0] extends () => infer R ? R : never = { upload: first };
  const uploads = createUploads(() => source);
  const options = uploads.options()!;
  expect(await options.upload!(file, () => {})).toBe("first");
  source = { upload: second, onError: event => errors.push(event.error) };
  expect(uploads.options()).toBe(options);
  expect(await options.upload!(file, () => {})).toBe("second");
  options.onError?.(new Error("refused"), file);
  expect(errors).toHaveLength(1);
  expect(first).toHaveBeenCalledTimes(1);
});

it("accepts media files by default and the app's accept when it has one", () => {
  const uploads = createUploads(() => ({ upload: async () => "url" }));
  expect(uploads.options()!.accept(file)).toBe(true);
  expect(uploads.options()!.accept(new File(["x"], "a.txt", { type: "text/plain" }))).toBe(false);
  const picky = createUploads(() => ({ upload: async () => "url", accept: () => false }));
  expect(picky.options()!.accept(file)).toBe(false);
});

it("filters the menu by label and keeps each item's position in the full list", () => {
  const items = markdownMenuItems(false);
  const all = suggestionGroups({ items, query: "", filterFields: ["label"], limit: 42 });
  const headings = suggestionGroups({ items, query: "head", filterFields: ["label"], limit: 42 });
  expect(all.flat.length).toBe(items.length);
  const labels = headings.groups.flat().filter(item => item.kind).map(item => item.label);
  expect(labels).toEqual(["Heading 1", "Heading 2", "Heading 3"]);
  for (const item of headings.groups.flat()) expect(all.flat[headings.indexOf.get(item)!]).toBe(item);
});

it("groups the bubble toolbar into marks, headings and blocks", () => {
  expect(markdownToolbarItems.map(group => group.length)).toEqual([4, 3, 3]);
});

it("ranks accented European, CJK, Cyrillic, and emoji suggestion items accurately and refreshes when mutated", () => {
  const collator = new Intl.Collator(undefined, { sensitivity: "base", usage: "search" });
  const mutable = { kind: "paragraph", label: "Café note", keywords: ["espresso"] };
  const items = [
    mutable,
    { kind: "paragraph", label: "Résumé" },
    { kind: "paragraph", label: "Überblick" },
    { kind: "paragraph", label: "Øresund bridge" },
    { kind: "paragraph", label: "Łódź guide" },
    { kind: "paragraph", label: "Piñata party" },
    { kind: "paragraph", label: "Straße map" },
    { kind: "paragraph", label: "見出しブロック" },
    { kind: "paragraph", label: "あいうえお" },
    { kind: "paragraph", label: "Заголовок" },
    { kind: "paragraph", label: "🚀 Launch checklist" },
  ];
  const labelsOf = (query: string) => suggestionGroups({ items, query, filterFields: ["label", "keywords"], limit: 42 }).groups.flat().map(item => item.label);

  expect(labelsOf("cafe")).toEqual(collator.compare("Café", "cafe") === 0 ? ["Café note"] : []);
  expect(labelsOf("resume")).toEqual(collator.compare("Résumé", "resume") === 0 ? ["Résumé"] : []);
  expect(labelsOf("uber")).toEqual(collator.compare("Über", "uber") === 0 ? ["Überblick"] : []);
  expect(labelsOf("oresund")).toEqual(collator.compare("Øresund", "oresund") === 0 ? ["Øresund bridge"] : []);
  expect(labelsOf("lodz")).toEqual(collator.compare("Łódź", "lodz") === 0 ? ["Łódź guide"] : []);
  expect(labelsOf("pinata")).toEqual(collator.compare("ñ", "n") === 0 ? ["Piñata party"] : []);
  expect(labelsOf("piñata")).toEqual(["Piñata party"]);
  expect(labelsOf("見出")).toEqual(["見出しブロック"]);
  expect(labelsOf("アイウ")).toEqual(["あいうえお"]);
  expect(labelsOf("загол")).toEqual(["Заголовок"]);
  expect(labelsOf("🚀")).toEqual(["🚀 Launch checklist"]);
  expect(labelsOf("launchchecklist")).toEqual(["🚀 Launch checklist"]);

  expect(labelsOf("espresso")).toEqual(["Café note"]);
  mutable.keywords[0] = "matcha";
  expect(labelsOf("espresso")).toEqual([]);
  expect(labelsOf("matcha")).toEqual(["Café note"]);
  mutable.label = "Matcha latte";
  expect(labelsOf("matcha")).toEqual(["Matcha latte"]);
  expect(labelsOf("cafe")).toEqual([]);
});

it.each([
  ["ⓐ", "a"],
  ["Ǿresund", "oresund"],
  ["ſection", "section"],
  ["𐐀", "𐐨"],
])("uses the search collator for %s and %s", (label, query) => {
  const collator = new Intl.Collator(undefined, { sensitivity: "base", usage: "search" });
  const items = [{ kind: "paragraph", label }];
  expect(suggestionGroups({ items, query, filterFields: ["label"], limit: 1 }).groups.flat()).toHaveLength(collator.compare(label, query) === 0 ? 1 : 0);
});
