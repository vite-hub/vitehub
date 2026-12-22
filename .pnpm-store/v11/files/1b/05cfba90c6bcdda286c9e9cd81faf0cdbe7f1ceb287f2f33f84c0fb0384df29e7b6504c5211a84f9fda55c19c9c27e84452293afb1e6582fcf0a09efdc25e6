// src/foundation/lists/composition.ts
import { log } from "../kernel/change.js";
import { createDetails } from "../kernel/details.js";
import { isComposing } from "../kernel/events.js";
import { isAndroid } from "../platform/env.js";
import { changeSource } from "../kernel/input-source.js";
import { callbackName } from "../kernel/option-names.js";
import { watchers } from "../kernel/watchers.js";
var hangul = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
function composingInput(store, event, filterText) {
  const composing = !!event && isComposing(event) && !isAndroid() && !hangul.test(event.data ?? "");
  const held = store.get().composingFrom !== null;
  if (composing && !held) {
    store.set({ composingFrom: filterText() });
  } else if (!composing && held) {
    store.set({ composingFrom: null });
  }
  return composing;
}
function endComposition(context, store, key, value, event) {
  if (store.get().composingFrom === null) {
    return;
  }
  store.set({ composingFrom: null });
  const details = createDetails(
    { reason: "input-change", event, composing: false },
    changeSource("input-change", event)
  );
  log(context, key, value, details);
  const callback = context.options()[callbackName(key, "Change")];
  if (typeof callback === "function") {
    callback(value, details);
  }
  watchers.change?.(context.id, key, value, details, value);
}
export {
  composingInput,
  endComposition
};
