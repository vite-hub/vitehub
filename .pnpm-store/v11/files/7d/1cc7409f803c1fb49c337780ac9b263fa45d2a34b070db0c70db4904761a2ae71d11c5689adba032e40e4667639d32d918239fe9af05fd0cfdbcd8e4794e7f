// src/foundation/text/typeahead.ts
import { foldText } from "./match.js";
function normalize(text) {
  const folded = foldText(text);
  const length = folded.length;
  if (!length) {
    return folded;
  }
  const first = folded.charCodeAt(0);
  const last = folded.charCodeAt(length - 1);
  if (first > 32 && first < 127 && last > 32 && last < 127) {
    return folded;
  }
  return folded.trim();
}
function isTypeaheadKey(event) {
  return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
}
function collectText(node) {
  let text = "";
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) {
      text += child.nodeValue;
    } else if (child.nodeType === 1) {
      const element = child;
      if (element.hasAttribute("hidden") || element.hasAttribute("aria-hidden") && element.getAttribute("aria-hidden") === "true") {
        continue;
      }
      text += element.firstElementChild ? collectText(element) : element.textContent ?? "";
    }
  }
  return text;
}
function textOf(el) {
  if (el.hasAttribute("aria-hidden") && el.getAttribute("aria-hidden") === "true") {
    return "";
  }
  if (!el.firstElementChild) {
    return el.textContent ?? "";
  }
  return collectText(el);
}
function labelOf(el) {
  const text = textOf(el).replace(/\s+/g, " ").trim();
  return text || (el.getAttribute("aria-label") ?? "");
}
function searchStart(current, query) {
  return query.length === 1 ? current + 1 : Math.max(current, 0);
}
function createTypeahead(timeout = 500) {
  let query = "";
  let lastKey = "";
  let stepping = false;
  let timer;
  function reset() {
    query = "";
    lastKey = "";
    stepping = false;
    clearTimeout(timer);
  }
  function scan(labels, prefix, start) {
    const count = labels.length;
    for (let step = 0; step < count; step++) {
      const index = ((start + step) % count + count) % count;
      if (normalize(labels[index]).startsWith(prefix)) {
        return index;
      }
    }
    return -1;
  }
  function search(key, labels, current) {
    if (key.length !== 1 || key === " " && !query) {
      return -1;
    }
    clearTimeout(timer);
    timer = setTimeout(reset, timeout);
    const char = normalize(key) || key;
    stepping = char === lastKey && (stepping || query.length === 1);
    lastKey = char;
    query += char;
    if (stepping) {
      const whole = scan(labels, query, Math.max(current, 0));
      return whole !== -1 ? whole : scan(labels, char, searchStart(current, char));
    }
    return scan(labels, query, searchStart(current, query));
  }
  return Object.assign(search, { reset, active: () => query.length > 0 });
}
export {
  createTypeahead,
  isTypeaheadKey,
  labelOf,
  normalize,
  textOf
};
