// src/foundation/platform/announce.ts
import { visuallyHiddenStyle } from "./style.js";
var regions = /* @__PURE__ */ new WeakMap();
var announcer;
var timers = /* @__PURE__ */ new WeakMap();
function setAnnouncer(announce2) {
  announcer = announce2;
}
function regionIn(doc, priority) {
  let found = regions.get(doc);
  if (!found) {
    regions.set(doc, found = {});
  }
  const existing = found[priority];
  if (existing?.isConnected) {
    return existing;
  }
  const region = doc.createElement("div");
  region.setAttribute("role", priority === "assertive" ? "alert" : "status");
  region.setAttribute("aria-live", priority);
  region.setAttribute("aria-atomic", "true");
  region.setAttribute(
    "data-ui-sdk-announcer",
    priority === "assertive" ? "assertive" : ""
  );
  region.style.cssText = `${visuallyHiddenStyle};position:fixed`;
  doc.body.append(region);
  found[priority] = region;
  return region;
}
function prepareAnnouncements(doc) {
  if (announcer || !doc.body) {
    return;
  }
  regionIn(doc, "polite");
  regionIn(doc, "assertive");
}
function announce(text, {
  priority = "polite",
  doc = typeof document === "undefined" ? void 0 : document
} = {}) {
  if (!text) {
    return;
  }
  if (announcer) {
    return announcer(text, priority);
  }
  if (!doc?.body) {
    return;
  }
  const region = regionIn(doc, priority);
  region.textContent = "";
  const waiting = timers.get(region) ?? {};
  timers.set(region, waiting);
  clearTimeout(waiting.pending);
  clearTimeout(waiting.clearing);
  waiting.pending = setTimeout(() => {
    region.textContent = text;
    waiting.clearing = setTimeout(() => {
      region.textContent = "";
    }, 7e3);
  }, 100);
}
export {
  announce,
  prepareAnnouncements,
  setAnnouncer
};
