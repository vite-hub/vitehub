import { h, type VNode } from "vue";

const colors = {
  astro: ["#7c3aed", "#a78bfa"],
  css: ["#663399", "#8653b9"],
  html: ["#e34f26", "#f16529"],
  js: ["#a16207", "#eab308"],
  json: ["#a16207", "#eab308"],
  md: ["#0284c7", "#38bdf8"],
  svelte: ["#ea580c", "#fb923c"],
  ts: ["#3178c6", "#60a5fa"],
  tsx: ["#0891b2", "#22d3ee"],
  vue: ["#41b883", "#41b883"],
  "vue-dark": ["#35495e", "#a3b8cc"],
} satisfies Record<string, readonly [light: string, dark: string]>;

function color(type: keyof typeof colors): string {
  const [light, dark] = colors[type];
  return `var(--vh-ws-file-${type}, light-dark(${light}, ${dark}))`;
}

const glyphs: Record<string, readonly [glyph: string, color: keyof typeof colors]> = {
  astro: ["A", "astro"],
  cjs: ["JS", "js"],
  js: ["JS", "js"],
  json: ["{}", "json"],
  jsonc: ["{}", "json"],
  jsonl: ["{}", "json"],
  jsx: ["JS", "js"],
  md: ["M", "md"],
  mdx: ["M", "md"],
  mjs: ["JS", "js"],
  mts: ["TS", "ts"],
  svelte: ["S", "svelte"],
  ts: ["TS", "ts"],
  tsx: ["TS", "tsx"],
};

const logos: Record<string, string> = {
  css: logo(12, `<path d="M0 0v20.16A3.84 3.84 0 0 0 3.84 24h16.32A3.84 3.84 0 0 0 24 20.16V3.84A3.84 3.84 0 0 0 20.16 0Z" style="fill: ${color("css")}"/><path fill="#fff" d="M14.256 13.08c1.56 0 2.28 1.08 2.304 2.64h-1.608c.024-.288-.048-.6-.144-.84c-.096-.192-.288-.264-.552-.264c-.456 0-.696.264-.696.84c-.024.576.288.888.768 1.08c.72.288 1.608.744 1.92 1.296q.432.648.432 1.656c0 1.608-.912 2.592-2.496 2.592c-1.656 0-2.4-1.032-2.424-2.688h1.68c0 .792.264 1.176.792 1.176c.264 0 .456-.072.552-.24c.192-.312.24-1.176-.048-1.512c-.312-.408-.912-.6-1.32-.816q-.828-.396-1.224-.936c-.24-.36-.36-.888-.36-1.536c0-1.44.936-2.472 2.424-2.448m5.4 0c1.584 0 2.304 1.08 2.328 2.64h-1.608c0-.288-.048-.6-.168-.84c-.096-.192-.264-.264-.528-.264c-.48 0-.72.264-.72.84s.288.888.792 1.08c.696.288 1.608.744 1.92 1.296c.264.432.408.984.408 1.656c.024 1.608-.888 2.592-2.472 2.592c-1.68 0-2.424-1.056-2.448-2.688h1.68c0 .744.264 1.176.792 1.176c.264 0 .456-.072.552-.24c.216-.312.264-1.176-.048-1.512c-.288-.408-.888-.6-1.32-.816c-.552-.264-.96-.576-1.2-.936s-.36-.888-.36-1.536c-.024-1.44.912-2.472 2.4-2.448m-11.031.018c.711-.006 1.419.198 1.839.63c.432.432.672 1.128.648 1.992H9.336c.024-.456-.096-.792-.432-.96c-.312-.144-.768-.048-.888.24c-.12.264-.192.576-.168.864v3.504c0 .744.264 1.128.768 1.128a.65.65 0 0 0 .552-.264c.168-.24.192-.552.168-.84h1.776c.096 1.632-.984 2.712-2.568 2.688c-1.536 0-2.496-.864-2.472-2.472v-4.032c0-.816.24-1.44.696-1.848c.432-.408 1.146-.624 1.857-.63"/>`),
  html: logo(12, `<path d="M1.5 0h21l-1.91 21.563L11.977 24l-8.564-2.438z" style="fill: ${color("html")}"/><path fill="#fff" d="M8.531 9.75l-.232-2.718l10.059.003l.23-2.622L5.412 4.41l.698 8.01h9.126l-.326 3.426l-2.91.804l-2.955-.81l-.188-2.11H6.248l.33 4.171L12 19.351l5.379-1.443l.744-8.157z"/>`),
  vue: logo(14, `<path d="M2 4h4.2L12 14l5.8-10H22L12 21z" style="fill: ${color("vue")}"/><path d="M6.2 4h3.4L12 8.2 14.4 4h3.4L12 14z" style="fill: ${color("vue-dark")}"/>`),
};

function logo(size: number, paths: string): string {
  const offset = (16 - size) / 2;
  return `<svg x="${offset}" y="${offset}" width="${size}" height="${size}" viewBox="0 0 24 24">${paths}</svg>`;
}

function glyph(text: string, color: string): string {
  return `<text x="8" y="8.5" dominant-baseline="central" text-anchor="middle" style="fill: ${color}; font: 600 9px/1 var(--vh-ws-font-mono); letter-spacing: -0.03em">${text}</text>`;
}

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function iconBody(type: string): string {
  if (Object.hasOwn(logos, type)) return logos[type];
  const entry = Object.hasOwn(glyphs, type) ? glyphs[type] : undefined;
  return entry ? glyph(entry[0], color(entry[1])) : glyph("·", "var(--vh-muted)");
}

const byFileExtension = Object.fromEntries([...Object.keys(glyphs), ...Object.keys(logos)].map(type => [type, `vh-ws-file-${type}`]));
const other = "vh-ws-file-other";

const spriteSheet = `<svg xmlns="http://www.w3.org/2000/svg" style="display: none">${
  Object.entries({ ...byFileExtension, other }).map(([type, id]) => `<symbol id="${id}" viewBox="0 0 16 16">${iconBody(type)}</symbol>`).join("")
}</svg>`;

/** The `icons` option of a Pierre tree that draws these icons. A file of another type gets a muted dot. */
export const fileTreeIcons = {
  byFileExtension,
  remap: { "file-tree-icon-file": other },
  set: "minimal",
  spriteSheet,
} as const;

/** The icon of `path` as an inline SVG, the same one that `WorkspaceFileTree` draws. */
export function fileIcon(path: string, className = "vh-ws-file-icon"): VNode {
  const type = extension(path);
  return h("svg", { "aria-hidden": "true", class: className, "data-file-type": type || undefined, innerHTML: iconBody(type), viewBox: "0 0 16 16", xmlns: "http://www.w3.org/2000/svg" });
}
