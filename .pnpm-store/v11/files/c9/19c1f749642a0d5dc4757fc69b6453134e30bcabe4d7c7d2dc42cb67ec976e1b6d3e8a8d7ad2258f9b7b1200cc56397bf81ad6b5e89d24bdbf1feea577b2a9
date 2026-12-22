// src/foundation/popups/popup-features.ts
import { elements } from "../kernel/elements.js";
import { whenKept } from "../kernel/keep.js";
import { isFocusFromKeyboard } from "../kernel/modality.js";
import { openAttrs } from "../kernel/attrs.js";
import { isBrowser } from "../platform/env.js";
import {
  position,
  preparePosition
} from "../platform/position.js";
import { activeElement, composedContains } from "../platform/platform.js";
import "../platform/sides.js";
import { rovingStopOf } from "../focus/roving-focus.js";
import { composedTabbables } from "../focus/tabbable.js";
import { accessibleName } from "../text/accessible-name.js";
import { createHoverIntent } from "./hover.js";
import {
  disabledTriggerAttrs,
  openerOf,
  popupTriggerAttrs,
  prepareReset,
  resetPopoverStyles
} from "./popup.js";
function initialFocusTarget(content, setting = "auto", preferred) {
  if (setting === "none") {
    return;
  }
  if (setting === "content") {
    return content;
  }
  if (setting === "auto") {
    const first = composedTabbables(content)[0];
    const stop = first && rovingStopOf(first);
    return preferred?.() ?? (stop && composedContains(content, stop) ? stop : first) ?? content;
  }
  if (typeof setting === "function") {
    return setting() ?? content;
  }
  if (typeof setting === "string") {
    return content.querySelector(setting) ?? content;
  }
  return isBrowser && setting instanceof HTMLElement ? setting : content;
}
function contentAnchor(el, setting, fallback) {
  if (typeof setting !== "string") {
    return setting ?? fallback();
  }
  const root = el.getRootNode();
  const own = root === el.ownerDocument ? null : root.querySelector(setting);
  return own ?? el.ownerDocument.querySelector(setting);
}
function placementOptions(props, defaults, arrow) {
  return {
    side: props.side ?? defaults.side ?? "bottom",
    align: props.align ?? defaults.align,
    sideOffset: props.sideOffset ?? defaults.sideOffset ?? 4,
    alignOffset: props.alignOffset ?? defaults.alignOffset ?? 0,
    collisionPadding: props.collisionPadding,
    arrow,
    arrowPadding: props.arrowPadding
  };
}
var placement = {
  position,
  prepare: () => whenKept(preparePosition),
  anchor: contentAnchor,
  options: placementOptions
};
function pressOpening(core) {
  const { store, preset } = core;
  function press(key, props, event) {
    if (props.disabled) {
      return;
    }
    const by = openerOf(event);
    if (!store.get().open) {
      return core.control.show({
        event,
        by,
        reason: "trigger-press",
        trigger: key,
        payload: props.payload
      });
    }
    const active = store.get().trigger;
    if (active !== null && active !== key) {
      return core.control.takeOver({
        trigger: key,
        payload: props.payload,
        reason: "trigger-press",
        event
      });
    }
    if (core.popup.opener() === "hover") {
      return core.control.show({ event, by });
    }
    core.control.hide({ reason: "trigger-press", event });
  }
  return {
    press,
    // A press on another trigger takes the popup over instead of closing and
    // reopening it. Focus moving there still leaves it.
    contains: (target, event) => !!event && elements(core, core.triggerSlot).some(
      ({ el, props }) => el.contains(target) && !props.disabled
    ),
    initialFocus: initialFocusTarget,
    // Named by its title, else its own `aria-label`, else its trigger. Until
    // the content binds, as on the server, the trigger names it: a title may
    // not render, and a missing one would leave it with no name at all.
    contentAttrs: (state, id, role) => ({
      "aria-labelledby": role ? state.titled ? `${id}-title` : state.named ? void 0 : `${id}-trigger` : void 0,
      "aria-describedby": state.described ? `${id}-description` : void 0,
      "aria-modal": (role === "dialog" || role === "alertdialog") && state.modal === true ? "true" : void 0,
      "data-presentation": preset.presentation && state.presentation
    }),
    // A button that says what kind of popup it opens, and whether it's open.
    // Content without a role, like a navigation menu's panel, is no popup to name.
    triggerAttrs(state, id, key, props, role) {
      const haspopup = role === "menu" || role === "listbox" ? role : role && "dialog";
      return {
        ...popupTriggerAttrs(
          state,
          id,
          haspopup ?? "",
          key,
          core.firstTrigger()
        ),
        "aria-haspopup": haspopup,
        type: "button",
        ...disabledTriggerAttrs(props)
      };
    }
  };
}
var hoverOpened = /* @__PURE__ */ new Set();
var covered = [];
var handing;
var handedOn = /* @__PURE__ */ new WeakSet();
function hideHandingOn(core, close) {
  const previous = handing;
  handing = core;
  const hidden = core.control.hide(close);
  handing = previous;
  return hidden;
}
function release(core) {
  const gone = /* @__PURE__ */ new Set([core]);
  for (let index = covered.length - 1; index >= 0; index--) {
    if (gone.has(covered[index].by)) {
      gone.add(covered[index].core);
      covered.splice(index, 1);
    }
  }
}
function takeOver(other, core, target, close) {
  const trigger = other.triggerElement();
  const { trigger: key, payload } = other.store.get();
  const opener = other.popup.opener();
  const listed = hoverOpened.has(other);
  if (!hideHandingOn(other, close)) {
    return;
  }
  if (trigger && target instanceof Node && trigger !== target && trigger.contains(target)) {
    covered.push({
      core: other,
      by: core,
      trigger,
      key,
      payload,
      opener,
      listed
    });
    return;
  }
  for (const entry of covered) {
    if (entry.by === other && entry.core !== core) {
      entry.by = core;
    }
  }
}
function holdsFocus(el) {
  if (!el) {
    return false;
  }
  const active = activeElement(el.ownerDocument);
  return !!active && composedContains(el, active);
}
function reopen(entry, event) {
  const { core, trigger, key, payload, listed } = entry;
  const focused = entry.opener === "keyboard" && holdsFocus(trigger);
  if (core.store.get().open || core.options().disabled || key !== null && core.triggerDisabled(key) || !trigger.isConnected || !(focused || trigger.matches(":hover"))) {
    return false;
  }
  if (listed) {
    hoverOpened.add(core);
  }
  core.control.show({
    by: focused ? "keyboard" : "hover",
    event,
    reason: "trigger-hover",
    trigger: key ?? void 0,
    payload
  });
  return true;
}
function uncover(core, event) {
  const skipped = /* @__PURE__ */ new Set([core]);
  for (let index = covered.length - 1; index >= 0; index--) {
    const entry = covered[index];
    if (!skipped.has(entry.by)) {
      continue;
    }
    covered.splice(index, 1);
    if (reopen(entry, event)) {
      for (const outer of covered) {
        if (skipped.has(outer.by)) {
          outer.by = entry.core;
        }
      }
      return;
    }
    skipped.add(entry.core);
  }
}
function closeOtherHovered(core, trigger, event) {
  for (const other of hoverOpened) {
    const popup = other.popup.element();
    if (!other.store.get().open || other.popup.opener() !== "hover") {
      hoverOpened.delete(other);
    } else if (other !== core && !popup?.contains(trigger ?? null) && !holdsFocus(popup)) {
      takeOver(other, core, trigger, {
        reason: "trigger-hover",
        event,
        focus: false
      });
    }
  }
}
function hoverOpening(core, group) {
  const { store, options, preset } = core;
  core.onDestroy(() => {
    hoverOpened.delete(core);
    covered = covered.filter((entry) => entry.core !== core);
    release(core);
  });
  const intent = createHoverIntent({
    trigger: core.triggerElement,
    popup: () => core.popup.element(),
    closesOnLeave: () => store.get().open && core.popup.opener() === "hover",
    closeDelay: () => options().closeDelay ?? preset.closeDelay ?? 0,
    close(event) {
      if (holdsFocus(core.popup.element())) {
        return;
      }
      if (hideHandingOn(core, { reason: "trigger-hover", event, focus: false })) {
        uncover(core, event);
      }
    }
  });
  core.onDestroy(intent.clear);
  const opens = () => (!preset.press || !!options().openOnHover) && !options().disabled;
  return {
    clear: intent.clear,
    closing() {
      if (handing === core) {
        handedOn.add(core);
      } else {
        handedOn.delete(core);
      }
    },
    // Shown, it's no longer covered. Closed by Escape, a press or focus
    // leaving, what it covered stays closed.
    change(open) {
      const handed = handedOn.delete(core);
      if (open) {
        covered = covered.filter((entry) => entry.core !== core);
      } else if (!handed) {
        release(core);
      }
    },
    // The pointer entered a trigger, with its key, or the content, without one.
    enter(event, key, payload) {
      if (!opens()) {
        return;
      }
      if (key === void 0) {
        return intent.enter(event);
      }
      const open = () => {
        if (!opens() || core.triggerDisabled(key)) {
          return;
        }
        if (!group) {
          closeOtherHovered(core, core.element(core.triggerSlot, key), event);
          hoverOpened.add(core);
        }
        core.control.show({
          by: "hover",
          event,
          reason: "trigger-hover",
          trigger: key,
          payload
        });
      };
      if (store.get().open) {
        intent.enter(event);
        if (store.get().trigger !== key) {
          open();
        }
        return;
      }
      const delay = options().delay ?? preset.delay ?? 300;
      intent.enter(event, open, group ? group.delay(delay) : delay);
    },
    // Not gated on `disabled`, so a popup disabled while open still closes.
    leave: intent.leave,
    // The pointer left the content, unless onto the trigger.
    leaveContent(event) {
      const target = event.relatedTarget;
      if (!target || !core.triggerElement()?.contains(target)) {
        intent.leave(event);
      }
    }
  };
}
function focusOpening(core) {
  const { store, options, preset } = core;
  let timer;
  const clear = () => clearTimeout(timer);
  core.onDestroy(clear);
  return {
    clear,
    enter(key, payload, event) {
      if (options().disabled || !isFocusFromKeyboard()) {
        return;
      }
      const open = () => {
        if (!options().disabled && !core.triggerDisabled(key) && holdsFocus(core.element(core.triggerSlot, key))) {
          core.control.show({
            by: "keyboard",
            event,
            reason: "trigger-focus",
            trigger: key,
            payload
          });
        }
      };
      const wait = preset.focusDelay ?? options().delay ?? preset.delay ?? 0;
      clear();
      if (store.get().open) {
        open();
        return;
      }
      if (wait > 0) {
        timer = setTimeout(open, wait);
      } else {
        open();
      }
    },
    leave(event) {
      clear();
      if (!store.get().open || core.popup.opener() === "hover") {
        return;
      }
      const next = event.relatedTarget;
      if (next && (core.popup.element()?.contains(next) || [...core.parts()].some(
        (part) => part.slot === core.triggerSlot && part.el?.contains(next) && !core.triggerDisabled(part.key)
      ))) {
        return;
      }
      core.control.hide({ reason: "focus-out", event, focus: false });
    },
    // Tab from the trigger moves into open content only when it has something
    // to focus. Says whether it leaves Tab to the browser.
    keydown(event) {
      const content = core.popup.element();
      return event.key === "Tab" && !(content && composedTabbables(content).length);
    },
    triggerAttrs(state, id, key, props, role) {
      const active = state.trigger === null || state.trigger === key;
      return {
        ...openAttrs(state.open && active),
        "aria-describedby": role === "tooltip" && active ? `${id}-content` : void 0,
        "data-disabled": props.disabled ? "" : void 0
      };
    }
  };
}
var nameOf = (el) => el && accessibleName(el) || void 0;
function triggerName(core) {
  return {
    // Only a dialog that makes the page inert is modal to assistive
    // technology. One that only traps focus leaves the page usable.
    contentAttrs: (state, id) => ({
      "aria-labelledby": state.titled !== false ? `${id}-title` : void 0,
      "aria-label": state.titled === false ? nameOf(core.triggerElement()) : void 0,
      "aria-modal": state.modal === true ? "true" : void 0
    })
  };
}
var warmFor = 400;
var warm = {
  open: void 0,
  closedAt: -Infinity
};
var isWarm = () => !!warm.open || performance.now() - warm.closedAt < warmFor;
function takeoverReason(event) {
  if (!event) {
    return "imperative";
  }
  if (event.type.startsWith("focus")) {
    return "focus-out";
  }
  if (event.type.startsWith("pointer")) {
    return "trigger-hover";
  }
  return "outside-press";
}
function warmGroup(core) {
  function closeOthers(event) {
    if (warm.open && warm.open !== core) {
      takeOver(warm.open, core, event?.target, {
        reason: takeoverReason(event),
        event
      });
    }
  }
  let instant = false;
  core.onDestroy(() => {
    if (warm.open === core) {
      warm.open = void 0;
    }
  });
  return {
    delay: (delay) => isWarm() ? 0 : delay,
    // The one taking over closes the open one, the way the pointer or focus left it.
    opening: closeOthers,
    change(open) {
      if (open) {
        instant = isWarm();
        closeOthers();
        warm.open = core;
        return;
      }
      if (warm.open !== core) {
        return;
      }
      warm.open = void 0;
      warm.closedAt = performance.now();
    },
    // Whether the last open skipped its delay, because another was warm.
    instant: () => instant,
    // One open from the start is the open one too, once its content is in the
    // page. Not in `api`, which may run for an instance a framework discards.
    join() {
      if (core.store.get().open && !warm.open) {
        warm.open = core;
      }
    }
  };
}
var resetSelectors = /* @__PURE__ */ new Map();
function selectorsFor(name, contentSlot) {
  const key = `${name}-${contentSlot}`;
  let known = resetSelectors.get(key);
  if (!known) {
    known = [`[data-slot="${key}"]`, `[data-slot="${name}-backdrop"]`];
    resetSelectors.set(key, known);
  }
  return known;
}
var styleReset = {
  // Written ahead of the first open, once the instance is kept, so never on
  // a server, from the names the parts' `data-slot` has unless the primitive
  // has a `label`. Binding writes each part's own anyway.
  prepare(name, contentSlot) {
    const known = selectorsFor(name, contentSlot);
    whenKept(() => prepareReset(known));
  },
  prepareClient(name, contentSlot) {
    prepareReset(selectorsFor(name, contentSlot));
  },
  bind(el) {
    resetPopoverStyles(el.ownerDocument, [
      `[data-slot="${el.getAttribute("data-slot")}"]`
    ]);
  }
};
export {
  contentAnchor,
  focusOpening,
  hoverOpening,
  initialFocusTarget,
  placement,
  placementOptions,
  pressOpening,
  styleReset,
  triggerName,
  warmGroup
};
