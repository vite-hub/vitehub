// src/foundation/text/caret.ts
import { trusted } from "../kernel/trusted.js";
import { activeElement } from "../platform/platform.js";
var mirrored = [
  "direction",
  "boxSizing",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "fontStretch",
  "fontSize",
  "fontSizeAdjust",
  "lineHeight",
  "fontFamily",
  "fontFeatureSettings",
  "textAlign",
  "textTransform",
  "textIndent",
  "letterSpacing",
  "wordSpacing",
  "tabSize",
  "wordBreak",
  "overflowWrap"
];
function measureInMirror(field, offset) {
  const doc = field.ownerDocument;
  const style = getComputedStyle(field);
  const mirror = doc.createElement("div");
  const target = mirror.style;
  for (const name of mirrored) {
    target[name] = style[name];
  }
  const multiline = field.localName === "textarea";
  target.position = "absolute";
  target.visibility = "hidden";
  target.top = "0";
  target.left = "-9999px";
  target.overflow = "hidden";
  target.boxSizing = "content-box";
  target.borderStyle = "solid";
  target.whiteSpace = multiline ? "pre-wrap" : "pre";
  target.width = `${field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`;
  const marker = doc.createElement("span");
  marker.textContent = "\u200B";
  const value = field.value;
  mirror.append(value.slice(0, offset), marker, value.slice(offset));
  doc.body.append(mirror);
  const result = {
    x: marker.offsetLeft,
    y: marker.offsetTop,
    height: marker.offsetHeight
  };
  mirror.remove();
  return result;
}
function nativeRect(field, offset) {
  if (typeof field.createValueRange !== "function") {
    return null;
  }
  try {
    const rect = field.createValueRange(offset, offset).getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0 && rect.x === 0 && rect.y === 0) {
      return null;
    }
    return { x: rect.x, y: rect.y, width: 0, height: rect.height };
  } catch {
    return null;
  }
}
function createCaretRects(field) {
  let cache = null;
  return (offset) => {
    if (!field.isConnected) {
      return null;
    }
    const native = nativeRect(field, offset);
    if (native) {
      return native;
    }
    const width = field.clientWidth;
    if (!cache || cache.value !== field.value || cache.offset !== offset || cache.width !== width) {
      cache = {
        value: field.value,
        offset,
        width,
        rect: measureInMirror(field, offset)
      };
    }
    const box = field.getBoundingClientRect();
    return {
      x: box.left + cache.rect.x - field.scrollLeft,
      y: box.top + cache.rect.y - field.scrollTop,
      width: 0,
      height: cache.rect.height
    };
  };
}
function textDiff(before, after) {
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before[start] === after[start]) {
    start++;
  }
  let end = 0;
  while (end < shortest - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end++;
  }
  return {
    range: { start, end: before.length - end },
    inserted: after.slice(start, after.length - end)
  };
}
function insertText(field, range, text) {
  if (activeElement(field.ownerDocument) !== field) {
    field.focus({ preventScroll: true });
  }
  field.setSelectionRange(range.start, range.end);
  let inserted = false;
  try {
    inserted = text === "" && range.start !== range.end ? field.ownerDocument.execCommand("delete", false) : field.ownerDocument.execCommand("insertText", false, text);
  } catch {
  }
  if (inserted) {
    return;
  }
  field.setRangeText(text, range.start, range.end, "end");
  field.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: text
    })
  );
}
function textFieldAdapter(field) {
  const listeners = /* @__PURE__ */ new Set();
  const rectAt = createCaretRects(field);
  let previous = field.value;
  let composing = false;
  let programmatic = false;
  let lastSelection = "";
  const emit = (change) => listeners.forEach((listener) => listener(change));
  const focused = () => activeElement(field.ownerDocument) === field;
  function onBeforeInput() {
    if (!composing) {
      previous = field.value;
    }
  }
  function onInput(event) {
    const user = !programmatic && trusted(event);
    const view = field.ownerDocument.defaultView;
    if (!view || !event.bubbles || !field.isConnected || !event.composed && field.getRootNode() !== field.ownerDocument) {
      return readInput(event, user);
    }
    let done = false;
    const run = (seen) => {
      if (done || seen && seen !== event) {
        return;
      }
      done = true;
      view.removeEventListener("input", run);
      readInput(event, user);
    };
    view.addEventListener("input", run);
    setTimeout(run);
  }
  function readInput(event, user) {
    if (!event.isComposing) {
      composing = false;
    }
    if (composing) {
      return;
    }
    const value = field.value;
    const { range, inserted } = textDiff(previous, value);
    previous = value;
    emit({
      type: "input",
      range,
      inserted,
      user
    });
    noteSelection();
  }
  function noteSelection() {
    const key = `${field.selectionStart}:${field.selectionEnd}`;
    if (key === lastSelection) {
      return;
    }
    lastSelection = key;
    emit({ type: "selection" });
  }
  function onCompositionStart() {
    composing = true;
    previous = field.value;
    emit({ type: "compositionstart" });
  }
  function onCompositionEnd() {
    composing = false;
    const value = field.value;
    const { range, inserted } = textDiff(previous, value);
    previous = value;
    emit({ type: "compositionend" });
    if (range.start !== range.end || inserted) {
      emit({ type: "input", range, inserted, user: true });
    }
  }
  const selectionEvents = [
    "selectionchange",
    "keyup",
    "pointerup",
    "focus"
  ];
  const onBlur = () => {
    composing = false;
    lastSelection = "";
    emit({ type: "selection" });
  };
  function attach() {
    field.addEventListener("beforeinput", onBeforeInput);
    field.addEventListener("input", onInput);
    field.addEventListener("compositionstart", onCompositionStart);
    field.addEventListener("compositionend", onCompositionEnd);
    field.addEventListener("blur", onBlur);
    for (const type of selectionEvents) {
      field.addEventListener(type, noteSelection);
    }
  }
  function detach() {
    field.removeEventListener("beforeinput", onBeforeInput);
    field.removeEventListener("input", onInput);
    field.removeEventListener("compositionstart", onCompositionStart);
    field.removeEventListener("compositionend", onCompositionEnd);
    field.removeEventListener("blur", onBlur);
    for (const type of selectionEvents) {
      field.removeEventListener(type, noteSelection);
    }
  }
  return {
    element: field,
    textBefore(length) {
      if (!focused()) {
        return null;
      }
      const caret = field.selectionEnd ?? 0;
      const offset = Math.max(0, caret - length);
      return { text: field.value.slice(offset, caret), offset };
    },
    selection: () => focused() && field.selectionStart !== null ? {
      start: field.selectionStart,
      end: field.selectionEnd ?? field.selectionStart
    } : null,
    rectAt,
    replace(range, content) {
      const text = typeof content === "string" ? content : content.label;
      programmatic = true;
      try {
        insertText(field, range, text);
      } finally {
        programmatic = false;
      }
      previous = field.value;
    },
    subscribe(listener) {
      if (!listeners.size) {
        attach();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          detach();
        }
      };
    },
    composing: () => composing,
    submit: () => field.form?.requestSubmit()
  };
}
export {
  createCaretRects,
  insertText,
  textDiff,
  textFieldAdapter
};
