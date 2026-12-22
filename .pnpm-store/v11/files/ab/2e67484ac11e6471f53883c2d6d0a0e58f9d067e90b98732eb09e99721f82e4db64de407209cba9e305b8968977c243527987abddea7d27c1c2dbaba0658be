// src/page/observe/marks.ts
import { checkMarks as warnMarks } from "#dev";
import {
  composedClosest,
  composedContains
} from "../../foundation/platform/platform.js";
import {
  accessibleName,
  namedByContent,
  roleOf
} from "../../foundation/text/accessible-name.js";
import { apart } from "../../foundation/text/apart.js";
import { labelElements } from "../../foundation/text/labels.js";
var marks = ["data-agent-confirm", "data-agent-hidden", "data-agent-secret"];
function confirmOf(elements) {
  const texts = /* @__PURE__ */ new Set();
  for (const el of elements) {
    const text = composedClosest(el, "[data-agent-confirm]")?.getAttribute(
      "data-agent-confirm"
    );
    if (text != null) {
      texts.add(text.trim().slice(0, 200) || "This needs a person.");
    }
  }
  return texts.size ? [...texts].join("; ") : void 0;
}
var isOffLimits = (elements) => elements.some((el) => composedClosest(el, "[data-agent-hidden]"));
var isSecret = (elements) => elements.some((el) => composedClosest(el, "[data-agent-secret]"));
var unread = "input, select, textarea, [hidden]";
function textOf(el, skip = []) {
  let text = "";
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += child.textContent;
      } else if (child instanceof Element && !skip.includes(child) && !child.matches(unread) && !child.hasAttribute("data-agent-hidden") && child.getAttribute("aria-hidden") !== "true") {
        const before = text;
        text = "";
        walk(child);
        const own = text.trim() && apart(child, text) ? ` ${text} ` : text;
        text = before + own;
      }
    }
  };
  walk(el);
  return text.replace(/\s+/g, " ").trim();
}
var namersOf = (el) => {
  const root = el.getRootNode();
  return (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).flatMap((id) => id && root.getElementById?.(id) || []);
};
function nameOf(el) {
  const by = namersOf(el);
  const labels = labelElements(el);
  const legend = el.localName === "fieldset" ? [...el.children].filter((child) => child.localName === "legend").slice(0, 1) : [];
  const content = namedByContent.has(roleOf(el)) ? [el] : [];
  const sources = [...by, ...labels, ...legend, ...content];
  const within = sources.flatMap(
    (source) => [...source.querySelectorAll("[aria-labelledby]")].flatMap(namersOf)
  );
  const read = [...sources, ...within];
  const marked = (source) => {
    const region = composedClosest(source, "[data-agent-secret]");
    return source !== el && !!region && (region === source || !composedContains(region, el));
  };
  if (!isOffLimits(read) && !isSecret(legend) && !read.some(
    (source) => marked(source) || source.querySelector("[data-agent-hidden], [data-agent-secret]")
  )) {
    return accessibleName(el);
  }
  const shown = (elements) => elements.filter((each) => !isOffLimits([each]) && !marked(each)).map(
    (each) => textOf(each, [...each.querySelectorAll("[data-agent-secret]")])
  ).join(" ").trim();
  return shown(by) || el.getAttribute("aria-label")?.trim() || shown(labels) || (isSecret(legend) ? "" : shown(legend)) || shown(content);
}
var checkMarks = (elements) => warnMarks(elements, marks);
export {
  checkMarks,
  confirmOf,
  isOffLimits,
  isSecret,
  nameOf,
  textOf,
  unread
};
