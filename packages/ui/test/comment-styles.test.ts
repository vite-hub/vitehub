import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const sourceRoot = await readFile(new URL("../styles.css", import.meta.url), "utf8");
const expandedRoot = await Promise.all(
  sourceRoot.split("\n").map(async (line) => {
    const match = /^@import "\.\/(styles\/[\w-]+\.css)";$/.exec(line);
    return match ? await readFile(new URL(`../${match[1]}`, import.meta.url), "utf8") : line;
  }),
).then((lines) => lines.join("\n"));
const stylesheet = [
  expandedRoot,
  await readFile(new URL("../registry/comments/comments.css", import.meta.url), "utf8"),
].join("\n");
const focusRing = await readFile(new URL("../theme-focus-ring.css", import.meta.url), "utf8");
const removeBadge = ':is([data-part="comment-image-stack-remove"], [data-slot="comment-image-stack-remove"])';

it("gives the thread header and message buttons 44px targets on a touch screen only", () => {
  const coarse = /@media \(pointer: coarse\) \{\s*:is\(\[data-slot="comment-thread-header"\], \[data-slot="comment-reply-actions"\]\) > :is\(button, a\) \{([^}]*)\}/.exec(stylesheet);
  expect(coarse?.[1]).toContain("min-height: 2.75rem;");
  expect(coarse?.[1]).toContain("min-width: 2.75rem;");
  const fine = /@media \(pointer: fine\) \{\s*& \[data-slot="comment-thread-header"\][^{]*\{([^}]*)\}/.exec(stylesheet);
  expect(fine?.[1]).toContain("min-height: 1.75rem;");
  expect(fine?.[1]).toContain("min-width: 1.75rem;");
  expect(stylesheet.replace(coarse![0], "").replace(fine![0], "")).not.toMatch(/comment-thread-header"\][^{]*>[^{]*button[^{]*\{[^}]*min-height/);
});

it("keeps a long thread in the margin inside the screen, its messages scrolling above the reply box", () => {
  const card = [...stylesheet.matchAll(/\[data-slot="comment-layer-popover"\]\[data-margin="true"\]\[data-margin-key\] \{([^}]*)\}/g)].map(([, body]) => body).join("");
  expect(card).toContain("max-height: calc(100dvh - 2rem);");
  expect(card).toContain("flex-direction: column;");
  const messages = /\[data-slot="comment-layer-popover"\]\[data-margin="true"\] \[data-slot="comment-thread-messages"\] \{([^}]*)\}/.exec(stylesheet);
  expect(messages?.[1]).toContain("min-height: 0;");
  expect(messages?.[1]).toContain("max-height: none;");
});

it("stacks the pictures of a comment box, and fans them out as 3.5rem cards with a round Remove badge", () => {
  const card = /\n  \[data-slot="comment-image-stack-card"\] \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(card).toContain("width: 1.75rem;");
  expect(card?.split(`${removeBadge} {`)[1]?.split("}")[0]).toContain("visibility: hidden;");
  const fanned = /\[data-slot="comment-image-stack"\]\[data-fanned="true"\] \[data-slot="comment-image-stack-card"\] \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(fanned).toContain("width: 3.5rem;");
  expect(fanned).toContain("flex: none;");
  expect(stylesheet).toMatch(/\[data-fanned="true"\] \[data-slot="comment-image-stack-cards"\] \{[^}]*&\[data-scrollable="true"\] \{\s*overflow-x: auto;/);
  expect(fanned?.split(`${removeBadge} {`)[1]?.split("}")[0]).toContain("visibility: visible;");
  const badge = stylesheet.split(`\n${removeBadge} {`)[1]?.split("}")[0];
  expect(badge).toContain("background: var(--vh-highlighted);");
  expect(badge).toContain("color: var(--vh-inverted);");
  expect(badge).toContain("border-radius: 9999px;");
  expect(badge).toContain("width: 1.25rem;");
  expect(stylesheet.indexOf(`\n${removeBadge} {`)).toBeLessThan(stylesheet.indexOf("@layer components {"));
});

it("draws the sm reply box as a soft field with no divider, and its accented edge only while it has the focus", () => {
  const field = /\[data-slot="comment-thread"\]\[data-size="sm"\] > \[data-slot="comment-composer"\] \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(field).toContain("border-block-start: 0;");
  expect(field).toMatch(/\[data-slot="prompt-input-group"\] \{[^}]*background: var\(--vh-bg-elevated\);[^}]*border-color: transparent;/);
  const focus = '\n[data-slot="comment-thread"][data-size="sm"] > [data-slot="comment-composer"][data-layout="row"]:not([data-dragging="true"]) [data-slot="prompt-input-group"]:has([data-slot="prompt-input-textarea"]:focus-visible) {';
  const at = focusRing.indexOf(focus);
  expect(at).toBeGreaterThan(focusRing.indexOf('[data-slot="comment-composer"][data-layout="row"] {'));
  expect(focusRing.slice(at, focusRing.indexOf("}", at))).toContain("border-color: var(--vh-border-accented);");
  expect(stylesheet).toContain("--vh-border-accented: var(--vh-ui-border-accented, var(--ui-border-accented, ");
});

it("hides a thread's reply box while one of its messages is edited, so the thread shows one field", () => {
  const hidden = /\[data-slot="comment-thread"\]:has\(\[data-slot="comment-reply"\]\[data-editing="true"\]\) > \[data-slot="comment-composer"\] \{([^}]*)\}/.exec(stylesheet);
  expect(hidden?.[1]).toContain("display: none;");
});

it("keeps the shape of a comment's only image, up to 10rem tall, and crops the tiles of more", () => {
  const only = /\[data-count="1"\] > \[data-slot="comment-reply-image"\] \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(only).toMatch(/& img \{[^}]*height: auto;[^}]*max-height: 10rem;[^}]*width: auto;/);
  const tile = /\n  \[data-slot="comment-reply-image"\] \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(tile).toMatch(/& img \{[^}]*object-fit: cover;/);
  const mosaic = /\n  \[data-slot="comment-reply-images"\] \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(mosaic).toMatch(/&\[data-count="2"\] \{[^}]*grid-template-columns: 1fr 1fr;/);
  expect(mosaic).toMatch(/&\[data-count="4"\] \{[^}]*grid-template-columns: 1fr 1fr;/);
});

it("opens an sm thread beside its pin in Drop's 340px card, pointing at the pin, with its messages filling the card", () => {
  const card = /\[data-slot="comment-layer-popover"\]:not\(\[data-margin\], \[data-preview\]\):has\(> \[data-slot="comment-thread"\]\[data-size="sm"\]\) \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(card).toContain("--vh-comment-card-width: 21.25rem;");
  expect(card).toMatch(/\[data-slot="comment-thread-messages"\] \{[^}]*max-height: none;[^}]*min-height: 0;/);
  const corners = [...stylesheet.matchAll(/\[data-slot="comment-layer-item"\]([^ ]*) > \[data-slot="comment-layer-popover"\]:not\(\[data-margin\], \[data-floating\], \[data-preview\]\):has\(> \[data-slot="comment-thread"\]\[data-size="sm"\]\) \{\s*border-radius: ([^;]+);/g)]
    .map(([, flip, radius]) => [flip, radius]);
  expect(corners).toEqual([
    ["", "0.375rem var(--vh-comment-card-radius) var(--vh-comment-card-radius)"],
    ['[data-flip-x="true"]', "var(--vh-comment-card-radius) 0.375rem var(--vh-comment-card-radius) var(--vh-comment-card-radius)"],
    ['[data-flip-y="true"]', "var(--vh-comment-card-radius) var(--vh-comment-card-radius) var(--vh-comment-card-radius) 0.375rem"],
    ['[data-flip-x="true"][data-flip-y="true"]', "var(--vh-comment-card-radius) var(--vh-comment-card-radius) 0.375rem"],
  ]);
  expect(stylesheet).toContain("min(var(--vh-comment-card-width), 100vw - 1rem)");
});

it("centers one line of a small row box on its 28px buttons, and gives a wrapped box the full width", () => {
  const small = /\[data-slot="comment-composer"\]\[data-size="sm"\]\[data-layout="row"\] \{[\s\S]*?& \[data-slot="prompt-input-textarea"\] \{([^}]*)\}/.exec(stylesheet)?.[1];
  expect(small).toContain("line-height: 1.3125rem;");
  expect(small).toContain("min-height: 1.75rem;");
  expect(small).toContain("padding: 0.21875rem 0.25rem;");
  const wrapped = /\[data-slot="comment-composer"\]\[data-layout="row"\]\[data-multiline="true"\] \{([\s\S]*?)\n  \}\n/.exec(stylesheet)?.[1];
  expect(wrapped).toMatch(/& \[data-slot="prompt-input-textarea"\] \{[^}]*flex-basis: 100%;[^}]*order: 0;[^}]*padding-block-end: 0;/);
  expect(wrapped).toMatch(/& \[data-slot="prompt-input-group"\] \{[^}]*row-gap: 0;/);
  expect(wrapped).toMatch(/@media \(pointer: coarse\) \{\s*& \[data-slot="prompt-input-toolbar"\] > button::before \{\s*inset-block-start: 0;/);
  expect(wrapped).toMatch(/& \[data-slot="prompt-input-spacer"\] \{[^}]*display: block;/);
});

it("draws one frame around the box of a new comment: the bubble's, with a firmer hairline on focus", () => {
  const none = /\[data-slot="comment-composer"\]\[data-frame="none"\]:not\(\[data-dragging="true"\]\) \[data-slot="prompt-input-group"\]:has\(\[data-slot="prompt-input-textarea"\]:focus-visible\) \{([^}]*)\}/.exec(focusRing);
  expect(none?.[1]).toContain("border-color: transparent;");
  expect(none?.[1]).toContain("box-shadow: none;");
  expect(focusRing.indexOf(none![0])).toBeGreaterThan(focusRing.indexOf('[data-slot="comment-composer"][data-layout="row"] {'));
  expect(focusRing).not.toContain('[data-draft="true"]');
  const focused = /\[data-slot="comment-layer-popover"\]:has\(\[data-slot="comment-composer"\]\[data-frame="none"\] \[data-slot="prompt-input-textarea"\]:focus-visible\) \{([^}]*)\}/.exec(stylesheet);
  expect(focused?.[1]).toContain("--vh-bubble-edge: color-mix(in oklab, var(--vh-highlighted) 22%, transparent);");
  expect(stylesheet).toContain("0 0 0 1px var(--vh-bubble-edge),");
  const bubble = /\[data-slot="comment-layer-item"\]\[data-draft="true"\] > \[data-slot="comment-layer-popover"\] \{([^}]*)\}/.exec(stylesheet)?.[1];
  expect(bubble).toContain("--vh-bubble-edge: var(--vh-border);");
  expect(bubble).toMatch(/box-shadow:[^;]*var\(--vh-comment-shadow\)[^;]*var\(--vh-comment-shadow\)/);
  const small = /> \[data-slot="comment-layer-popover"\]:has\(> \[data-slot="comment-composer"\]\[data-size="sm"\]\) \{([^}]*)\}/.exec(stylesheet);
  expect(small?.[1]).toContain("--vh-bubble-radius: 1.125rem;");
});
