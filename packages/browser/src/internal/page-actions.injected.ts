/**
 * Source text of the page actions that run in the remote page through CDP `Runtime.evaluate`. They read the page as
 * Browser Run does, so a local or remote Chromium returns the same data.
 */
export const linksExpression = `[...document.querySelectorAll("a[href]")].map(link => link.href).filter(href => /^https?:/.test(href))`

export function scrapeExpression(selectors: readonly string[]): string {
  return `${JSON.stringify(selectors)}.map(selector => ({
    selector,
    results: [...document.querySelectorAll(selector)].map(element => {
      const rect = element.getBoundingClientRect();
      return {
        attributes: [...element.attributes].map(({ name, value }) => ({ name, value })),
        height: rect.height,
        html: element.innerHTML,
        left: rect.left + scrollX,
        text: element.textContent.trim(),
        top: rect.top + scrollY,
        width: rect.width,
      };
    }),
  }))`
}

export const markdownExpression = `(() => {
  const skipped = new Set(["HEAD", "IFRAME", "NOSCRIPT", "SCRIPT", "STYLE", "SVG", "TEMPLATE"]);
  const blockTags = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "DD", "DETAILS", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "UL"]);
  const isSkipped = node => node.nodeType === Node.ELEMENT_NODE && skipped.has(node.tagName.toUpperCase());
  const inline = node => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/\\s+/g, " ");
    if (node.nodeType !== Node.ELEMENT_NODE || isSkipped(node)) return "";
    const text = () => [...node.childNodes].map(inline).join("").replace(/\\s+/g, " ").trim();
    switch (node.tagName) {
      case "B": case "STRONG": { const t = text(); return t ? "**" + t + "**" : ""; }
      case "EM": case "I": { const t = text(); return t ? "_" + t + "_" : ""; }
      case "CODE": return "\`" + node.textContent + "\`";
      case "BR": return "\\n";
      case "IMG": return "![" + (node.alt || "") + "](" + node.src + ")";
      case "A": { const t = text(); return node.href ? "[" + t + "](" + node.href + ")" : t; }
      default: return [...node.childNodes].map(inline).join("");
    }
  };
  const line = node => [...node.childNodes].map(inline).join("").replace(/[ \\t]+/g, " ").trim();
  const list = (element, depth) => [...element.children].filter(item => item.tagName === "LI").map((item, index) => {
    const nested = [...item.children].filter(child => child.tagName === "UL" || child.tagName === "OL");
    const own = [...item.childNodes].filter(child => !nested.includes(child)).map(inline).join("").replace(/\\s+/g, " ").trim();
    const marker = element.tagName === "OL" ? (index + 1) + "." : "-";
    return ["  ".repeat(depth) + marker + " " + own, ...nested.map(child => list(child, depth + 1))].join("\\n");
  }).join("\\n");
  const table = element => {
    const rows = [...element.querySelectorAll("tr")].map(row => "| " + [...row.children].map(line).join(" | ") + " |");
    if (rows.length === 0) return [];
    const width = element.querySelector("tr").children.length;
    return [[rows[0], "|" + " --- |".repeat(width), ...rows.slice(1)].join("\\n")];
  };
  const blocks = element => {
    const out = [];
    let run = "";
    const flush = () => {
      const text = run.replace(/[ \\t]+/g, " ").trim();
      if (text) out.push(text);
      run = "";
    };
    for (const child of element.childNodes) {
      if (isSkipped(child)) continue;
      if (child.nodeType === Node.ELEMENT_NODE && blockTags.has(child.tagName)) {
        flush();
        out.push(...block(child));
      }
      else run += inline(child);
    }
    flush();
    return out;
  };
  const block = element => {
    const tag = element.tagName;
    if (/^H[1-6]$/.test(tag)) return [ "#".repeat(Number(tag[1])) + " " + line(element) ];
    if (tag === "HR") return ["---"];
    if (tag === "PRE") return ["\`\`\`\\n" + element.textContent.replace(/\\n$/, "") + "\\n\`\`\`"];
    if (tag === "UL" || tag === "OL") return [list(element, 0)];
    if (tag === "TABLE") return table(element);
    if (tag === "BLOCKQUOTE") return [blocks(element).join("\\n\\n").split("\\n").map(text => "> " + text).join("\\n")];
    return blocks(element);
  };
  return blocks(document.body ?? document.documentElement).filter(Boolean).join("\\n\\n") + "\\n";
})()`
