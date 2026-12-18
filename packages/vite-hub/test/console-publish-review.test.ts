import { expect, it } from "vitest"

import { consoleReviewBody, consoleReviewChanges, consoleReviewText } from "../src/console/runtime/client/publish-review"
import { describeConsoleSchemaFields } from "../src/console/runtime/client/schema-form"

it("marks the words that changed and keeps the rest of the sentence", () => {
  expect(consoleReviewText("Open an area to see what it does.", "Open an area to see what it does and what you get.")).toEqual([
    { kind: "same", text: "Open an area to see what it does" },
    { kind: "added", text: " and what you get" },
    { kind: "same", text: "." },
  ])
  expect(consoleReviewText("A fast planner", "A slow planner")).toEqual([
    { kind: "same", text: "A " },
    { kind: "removed", text: "fast" },
    { kind: "added", text: "slow" },
    { kind: "same", text: " planner" },
  ])
})

it("shows both versions when a rewrite exceeds the comparison limit", () => {
  const before = "alpha ".repeat(40_000).trimEnd()
  const after = "bravo ".repeat(40_000).trimEnd()
  expect(consoleReviewText(before, after)).toEqual([
    { kind: "removed", text: before },
    { kind: "added", text: after },
  ])
})

it("shortens the unchanged text around a change", () => {
  const words = Array.from({ length: 60 }, (_, index) => `w${index}`)
  const parts = consoleReviewText(words.join(" "), words.with(30, "changed").join(" "))

  expect(parts.map(part => part.kind)).toEqual(["same", "removed", "added", "same"])
  expect(parts[0]!.text).toBe(`… ${words.slice(20, 30).join(" ")} `)
  expect(parts[3]!.text).toBe(` ${words.slice(31, 41).join(" ")} …`)
})

it("names each change by its field and shows it as the editor does", () => {
  const fields = describeConsoleSchemaFields({
    type: "object",
    properties: {
      title: { type: "string" },
      featured: { type: "boolean" },
      hero: { type: "object", properties: { title: { type: "string" }, photo: { type: "object", properties: { src: { type: "string" }, alt: { type: "string" } } } } },
      tags: { type: "array", items: { type: "string" } },
      people: { type: "array", items: { type: "object", properties: { name: { type: "string" }, role: { type: "string" } } } },
    },
  })
  const before = { title: "Nuura", featured: false, hero: { title: "Light", photo: { src: "/media/old.webp", alt: "Lamp" } }, tags: ["design", "lighting"], people: [{ name: "Ada", role: "Planner" }] }
  const after = { title: "Nuura", featured: true, hero: { title: "Light", photo: { src: "/media/new.webp", alt: "Lamp" } }, tags: ["design", "retail"], people: [{ name: "Ada", role: "Lead planner" }] }

  expect(consoleReviewChanges(fields, before, after)).toEqual([
    { kind: "value", label: "Featured", before: "Off", after: "On" },
    { kind: "media", label: "Hero › Photo", before: "/media/old.webp", after: "/media/new.webp" },
    { kind: "items", label: "Tags", removed: ["lighting"], added: ["retail"] },
    { kind: "text", label: "People › Ada › Role", parts: [{ kind: "removed", text: "Planner" }, { kind: "added", text: "Lead planner" }] },
  ])
  expect(consoleReviewChanges(fields, undefined, { title: "Nuura" })).toEqual([{ kind: "value", label: "Title", before: "", after: "Nuura" }])
})

it("shows component labels, copy and settings without source fences", async () => {
  const body = '::banner{tone="quiet"}\n# Hello\n\n:::choices\n- One\n- Two\n:::\n\n[More](/more)\n::'
  const text = await consoleReviewBody(body, [{ name: "banner", label: "Welcome" }, { name: "choices", label: "Options" }])
  expect(text).toBe("Welcome\nTone quiet\nHello\nOptions\nOne\nTwo\nMore (/more)")
})
