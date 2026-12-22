// src/foundation/text/apart.ts
function apart(el, name) {
  const display = el.ownerDocument.defaultView?.getComputedStyle(el).display;
  return !!display && display !== "inline" && (!display.startsWith("inline") || !!name.trim());
}
export {
  apart
};
