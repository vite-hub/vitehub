const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export const document = {
  frontmatter: {},
  meta: {},
  nodes: [
    ["typeset-styles", {}],
    ["pre", { language: "ts", filename: "src/app.ts", lines: true, numbers: 1 }, ["code", { class: "language-ts" },
      ["span", { class: "line ck-del", "data-line": "1" }, "old\n"],
      ["span", { class: "line ck-ins", "data-line": "2" }, "new\n"],
      ["details", { class: "ck-fold" }, ["summary", {}, "2 collapsed lines"], ["span", { class: "line diff remove", "data-line": "3" }, "before\n"], ["span", { class: "line diff add", "data-line": "4" }, "after\n"]],
      ["span", { class: "line", "data-line": "5" }, "same\n"],
    ]],
    ["img", { src: pixel, alt: "Safe pixel", "data-zoom": "", tabindex: "0" }],
    ["img", { src: "javascript:alert(1)", alt: "Unsafe address" }],
  ],
} as never;

export const missing = {
  frontmatter: {},
  meta: {},
  nodes: [["img", { src: "data:image/png;base64,AAAA", alt: "Missing file" }]],
} as never;

export const text = "A caller block:\n\n```ts [src/caller.ts]\nconst answer = 42;\n```\n";
