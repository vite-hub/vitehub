// src/foundation/text/accessible-name.ts
import { apart } from "./apart.js";
import { labelElements } from "./labels.js";
var implicitRoles = [
  ["button", "button"],
  ["a[href]", "link"],
  ["input[type=checkbox][switch]", "switch"],
  ["input[type=checkbox]", "checkbox"],
  ["input[type=radio]", "radio"],
  ["input[type=range]", "slider"],
  ["dialog", "dialog"],
  ["h1, h2, h3, h4, h5, h6", "heading"]
];
var namedByContent = /* @__PURE__ */ new Set([
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "gridcell",
  "heading",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "row",
  "rowheader",
  "switch",
  "tab",
  "treeitem"
]);
function roleOf(el) {
  const explicit = el.getAttribute("role")?.trim().split(/\s+/)[0];
  if (explicit) {
    return explicit;
  }
  return implicitRoles.find(([selector]) => el.matches(selector))?.[1] ?? "";
}
function isHidden(el) {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") {
    return true;
  }
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  return style?.display === "none" || style?.visibility === "hidden";
}
function byId(el, id) {
  const root = el.getRootNode();
  return root.getElementById?.(id) ?? null;
}
function labelledByOf(el) {
  return (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => id && byId(el, id)).filter((label) => !!label).map((label) => label.getAttribute("aria-label") ?? contentOf(label, true)).join(" ");
}
function embeddedName(el) {
  if (el.localName === "img") {
    return el.getAttribute("alt") ?? "";
  }
  if (el.localName === "fieldset") {
    const legend = [...el.children].find(
      (child) => child.localName === "legend"
    );
    return legend ? contentOf(legend) : "";
  }
  if (el.localName !== "svg") {
    return "";
  }
  return [...el.children].find((child) => child.localName === "title")?.textContent ?? "";
}
function nameWithin(el, labelling, hidden) {
  if (el.matches("input, select, textarea")) {
    return "";
  }
  const own = !labelling && labelledByOf(el) || el.getAttribute("aria-label")?.trim() || embeddedName(el);
  if (own) {
    return ` ${own} `;
  }
  if (el.localName === "svg") {
    return "";
  }
  const content = contentOf(el, labelling, hidden);
  const title = el.getAttribute("title");
  return content || (title ? ` ${title} ` : "");
}
function contentOf(el, labelling = false, hidden) {
  let text = "";
  for (const node of el.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.nodeValue;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      hidden ??= isHidden(el);
      if (!hidden && isHidden(node)) {
        continue;
      }
      const name = nameWithin(node, labelling, hidden);
      text += apart(node, name) ? ` ${name} ` : name;
    }
  }
  return text;
}
var collapse = (text) => text.replace(/\s+/g, " ").trim();
var labelsOf = (el) => labelElements(el).map((label) => contentOf(label)).join(" ");
var ariaLabelOf = (el) => el.getAttribute("aria-label") ?? "";
var contentNameOf = (el) => namedByContent.has(roleOf(el)) ? contentOf(el) : "";
var titleOf = (el) => el.getAttribute("title") ?? "";
var nameSources = [
  labelledByOf,
  ariaLabelOf,
  labelsOf,
  embeddedName,
  contentNameOf,
  titleOf
];
var labelsLast = [
  labelledByOf,
  ariaLabelOf,
  embeddedName,
  contentNameOf,
  titleOf,
  labelsOf
];
function firstName(el, sources) {
  for (const source of sources) {
    const name = collapse(source(el));
    if (name) {
      return name;
    }
  }
  return "";
}
function accessibleName(el) {
  return firstName(el, nameSources);
}
function hasAccessibleName(el) {
  return firstName(el, labelsLast) !== "";
}
export {
  accessibleName,
  hasAccessibleName,
  namedByContent,
  roleOf
};
