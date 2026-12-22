// src/foundation/kernel/render-attrs.ts
import { keepFound, writeAttrs } from "./live.js";
var stateSets = [
  ["data-open", "data-closed"],
  ["data-checked", "data-unchecked", "data-indeterminate"]
];
function dropOtherHalf(el, attrs, channel, channels) {
  let others;
  for (const names of stateSets) {
    const named = names.filter((name) => name in attrs);
    if (named.length < 2 || named.every((name) => attrs[name] === void 0)) {
      continue;
    }
    for (const name of named) {
      if (attrs[name] !== void 0 || !el.hasAttribute(name)) {
        continue;
      }
      others ??= Object.values(channels ?? {});
      if (!others.some((written) => written.has(name))) {
        keepFound(el, channel, name, el.getAttribute(name));
        el.removeAttribute(name);
      }
    }
  }
}
function applyRenderAttrs(el, attrs, channel = "render") {
  writeAttrs(el, attrs, channel, false, dropOtherHalf);
}
export {
  applyRenderAttrs
};
