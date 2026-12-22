// src/components/navigation-menu/navigation-menu-focus.ts
import { documentOrder, isAfter } from "../../foundation/kernel/order.js";
import { isRTL } from "../../foundation/platform/env.js";
import { nextTabbable, tabbables } from "../../foundation/focus/tabbable.js";
import { ownsEvent } from "../../foundation/popups/popup-elements.js";
import {
  isModified,
  listKey,
  panelKey,
  stepIndex
} from "./navigation-menu-keyboard.js";
var fields = 'input:not([type="checkbox"], [type="button"], [type="submit"], [type="reset"], [type="image"]), textarea, select';
function createFocus(config) {
  let pending = null;
  function enterPanel(key) {
    const content = config.content(key);
    if (content && config.value() === key && !content.hidden) {
      pending = null;
      tabbables(content)[0]?.focus();
    } else {
      pending = key;
    }
  }
  function contentBound(key, el) {
    if (pending !== key || config.value() !== key) {
      return;
    }
    pending = null;
    const trigger = config.trigger(key);
    if (trigger?.contains(trigger.ownerDocument.activeElement)) {
      queueMicrotask(() => tabbables(el)[0]?.focus());
    }
  }
  function topLevel() {
    const list = config.list();
    if (!list) {
      return [];
    }
    return [...config.triggers().map((entry) => entry.el), ...config.links()].filter((el) => {
      const panel = el.closest('[data-slot="navigation-menu-content"]');
      return list.contains(el) && !(panel && list.contains(panel)) && !el.matches(":disabled");
    }).sort(documentOrder);
  }
  return {
    topLevel,
    listKeydown(event, list) {
      const target = event.target;
      if (isModified(event) || !ownsEvent(list, event)) {
        return;
      }
      const items = topLevel().filter(
        (item) => !item.closest("[inert]") && (item.checkVisibility?.({ visibilityProperty: true }) ?? !item.closest("[hidden]"))
      );
      const index = items.findIndex(
        (item) => item === target || item.contains(target)
      );
      if (index === -1) {
        return;
      }
      const step = listKey(event.key, config.orientation(), isRTL(list));
      if (step === void 0) {
        return;
      }
      if (step !== "enter") {
        event.preventDefault();
        items[stepIndex(index, step, items.length)]?.focus();
        return;
      }
      const trigger = config.triggers().find((entry) => entry.el === items[index]);
      if (!trigger || trigger.props?.disabled) {
        return;
      }
      event.preventDefault();
      config.open(trigger.key, event);
      enterPanel(trigger.key);
    },
    panelKeydown(event, panel) {
      const target = event.target;
      const origin = target.shadowRoot ? event.composedPath()[0] : target;
      const field = origin instanceof HTMLElement ? origin : target;
      const inField = field.isContentEditable || field.matches(fields);
      if (isModified(event) || !ownsEvent(panel, event) || inField) {
        return;
      }
      const step = panelKey(event.key, isRTL(panel));
      if (step === void 0) {
        return;
      }
      const links = tabbables(panel);
      const index = links.findIndex(
        (link) => link === target || link.contains(target)
      );
      if (index === -1) {
        return;
      }
      event.preventDefault();
      links[stepIndex(index, step, links.length)]?.focus();
    },
    // Shift+Tab from the item after an open panel goes back into the panel,
    // as it would if the panel sat right after its trigger in the page. Tab
    // past the last item skips the panel it already went through.
    rootKeydown(event) {
      const value = config.value();
      if (event.key !== "Tab" || value === null) {
        return;
      }
      const panel = config.panel();
      const trigger = config.trigger(value);
      const target = event.target;
      if (!panel || !trigger || panel.contains(target)) {
        return;
      }
      if (!event.shiftKey) {
        const next = nextTabbable(target);
        if (!next || !panel.contains(next) || !isAfter(trigger, target)) {
          return;
        }
        const after = nextTabbable(panel, panel);
        if (after) {
          event.preventDefault();
          after.focus();
          return;
        }
        config.close(event);
        return;
      }
      if (isAfter(trigger, panel) && isAfter(panel, target)) {
        return;
      }
      if (nextTabbable(trigger, panel) !== target) {
        return;
      }
      const last = tabbables(panel).at(-1);
      if (!last) {
        return;
      }
      event.preventDefault();
      last.focus();
    },
    contentBound,
    // With `value` controlled, the content can bind before the menu has the value.
    valueChanged() {
      const content = pending === null ? void 0 : config.content(pending);
      if (content) {
        contentBound(pending, content);
      }
    }
  };
}
export {
  createFocus
};
