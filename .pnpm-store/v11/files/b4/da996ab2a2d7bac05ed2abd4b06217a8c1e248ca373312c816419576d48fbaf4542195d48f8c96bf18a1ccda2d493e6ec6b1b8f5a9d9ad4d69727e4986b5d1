// src/foundation/platform/field.ts
var keyboardless = /* @__PURE__ */ new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit"
]);
function isField(target) {
  let el = target;
  while (el?.shadowRoot?.activeElement) {
    el = el.shadowRoot.activeElement;
  }
  if (!el?.tagName) {
    return false;
  }
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "IFRAME") {
    return true;
  }
  return el.tagName === "INPUT" && !keyboardless.has(el.type);
}
export {
  isField
};
