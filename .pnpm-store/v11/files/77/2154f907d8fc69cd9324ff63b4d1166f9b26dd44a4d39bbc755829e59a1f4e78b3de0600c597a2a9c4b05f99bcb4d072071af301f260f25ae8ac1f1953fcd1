// src/foundation/kernel/button-keys.ts
import { withSource } from "./details.js";
import { trusted } from "./trusted.js";
var isField = (el) => ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.isContentEditable;
var pressesItself = (el, key) => el.tagName === "BUTTON" || isField(el) || el.matches("a[href]") && (key === "Enter" || el.getAttribute("role") !== "button");
function keyClick(event, el) {
  const click = () => typeof el.click === "function" ? el.click() : el.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true })
  );
  if (trusted(event)) {
    withSource("keyboard", click);
  } else {
    click();
  }
}
function buttonKeydown(event, el) {
  if (event.target !== el || pressesItself(el, event.key)) {
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    if (!event.repeat) {
      keyClick(event, el);
    }
  } else if (event.key === " ") {
    event.preventDefault();
  }
}
function buttonKeyup(event, el) {
  if (event.target === el && event.key === " " && !pressesItself(el, " ")) {
    keyClick(event, el);
  }
}
export {
  buttonKeydown,
  buttonKeyup,
  isField
};
