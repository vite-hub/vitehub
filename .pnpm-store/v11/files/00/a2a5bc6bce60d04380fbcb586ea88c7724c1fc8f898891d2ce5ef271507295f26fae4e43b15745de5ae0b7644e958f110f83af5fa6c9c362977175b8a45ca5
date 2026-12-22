import type { Part, SlotFactory } from "../kernel/primitive-types.js";
import type { Store } from "../kernel/store.js";
import type { PortalProps, PositionProps } from "../platform/position.js";
import { type Modal, type PopupFocusTarget } from "./popup.js";
import type { createPopup, PopupState } from "./create-popup.js";
/**
 * The props a popup's `trigger` takes.
 * @experimental
 */
type PopupTriggerProps = {
    /**
     * Stops the trigger from opening the popup. A native button can't be focused or pressed, unless `focusableWhenDisabled` is set.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Keeps a disabled trigger in the tab order with `aria-disabled` instead of the native attribute, so it can host a tooltip that says why. Presses still do nothing.
     * @defaultValue false
     */
    focusableWhenDisabled?: boolean;
    /** Data for the content to render when this trigger opens the popup, like the row it belongs to. */
    payload?: unknown;
};
/**
 * The props a popup's `content` takes.
 * @experimental
 */
type PopupContentProps = PositionProps & PortalProps & {
    /**
     * Which side of the trigger the popup opens on. A dialog isn't placed beside its trigger.
     * @defaultValue "bottom", or "top" for a tooltip
     */
    side?: PositionProps["side"];
    /**
     * How the popup lines up with the trigger along that side.
     * @defaultValue "center"
     */
    align?: PositionProps["align"];
    /**
     * Gap between the trigger and the popup, in pixels.
     * @defaultValue 4
     */
    sideOffset?: number;
    /**
     * Shift along the trigger, in pixels.
     * @defaultValue 0
     */
    alignOffset?: number;
    /**
     * Where focus goes when the popup opens. `"auto"` picks the first focusable element, or the
     * popup itself when it has none, `"content"` focuses the popup and `"none"` leaves focus where
     * it is. A CSS selector, an element or a function picks a specific element. Opening on hover
     * never moves focus, opening with touch focuses the popup itself so no on-screen keyboard
     * appears unless this isn't `"auto"`, and hover presets never take focus.
     * @defaultValue "auto"
     */
    initialFocus?: "auto" | "content" | "none" | (string & {}) | HTMLElement | (() => HTMLElement | null | undefined);
    /**
     * Where focus goes when the popup closes while focus is inside it. `"trigger"` returns it to
     * the trigger and `"none"` leaves it.
     * @defaultValue "trigger"
     */
    finalFocus?: PopupFocusTarget;
    /**
     * Whether the popup stays in the page, hidden, while closed. Its content keeps its state between opens.
     * @defaultValue false
     */
    keepMounted?: boolean;
};
/**
 * The state a popup's `trigger` hands `render` functions and state-based class names.
 * @experimental
 */
type PopupTriggerState = {
    /** Whether the popup is open from this trigger. */
    open: boolean;
    /** Set by the trigger's `disabled` prop, which stops it opening the popup. */
    disabled: boolean;
};
/**
 * The state a popup's `content` hands `render` functions and state-based class names.
 * @experimental
 */
type PopupContentState = {
    /** Whether the popup is open. False while it animates out. */
    open: boolean;
    /** The `modal` in effect: the option, else the preset's, else true while it presents as a sheet. */
    modal: Modal;
    /** How it presents this time it's open. */
    presentation: "popover" | "dialog" | "sheet";
    /** The payload of the last open, from the trigger that opened it or a controller. */
    payload: unknown;
};
/**
 * The state a popup's `arrow` and `backdrop` hand `render` functions and state-based class names.
 * @experimental
 */
type PopupPartState = {
    /** Whether the popup is open. False as soon as it starts closing, while it still animates out. */
    open: boolean;
};
type PopupInternal = ReturnType<typeof createPopup>["internal"];
type PopupApi = {
    isOpen: () => boolean;
    internal: PopupInternal;
};
declare function bindPopupContent(el: HTMLElement, internal: PopupInternal, key?: string, part?: Part): () => void;
declare function bindTrigger<State extends PopupState>(store: Store<State>, key: string, next?: (leaving: string) => string | undefined): () => void;
/**
 * A popup's `trigger`. A press opens the popup for most presets; resting the
 * pointer or keyboard focus does for `tooltipPreset` and `hoverCardPreset`,
 * whose trigger is often a link and keeps its own role. Several triggers can
 * share one popup, each handing the content its `payload`. Part of `popupSlots`.
 * @experimental
 */
declare function popupTrigger<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, NoInfer<PopupTriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<PopupTriggerState>>;
/**
 * A popup's `content`: the popup itself, with the preset's role, named by its
 * title or else its trigger, described by its description, and placed beside
 * the trigger unless the preset is a dialog. A tooltip's stays in the page,
 * hidden while closed, so its trigger is described before focus reaches it.
 * Part of `popupSlots`.
 * @experimental
 */
declare function popupContent<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, NoInfer<PopupContentProps> & import("../../index.js").BaseSlotProps, NoInfer<PopupContentState>>;
/**
 * A popup's `viewport`: the full-screen element a popup presented as a sheet
 * sits in. Renderers render it around the content only then. Part of `popupSlots`.
 * @experimental
 */
declare function popupViewport<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
/**
 * A popup's `title`, which names it while it renders. Part of `popupSlots`.
 * @experimental
 */
declare function popupTitle<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
/**
 * A popup's `description`, which describes it while it renders. Part of `popupSlots`.
 * @experimental
 */
declare function popupDescription<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
/**
 * A popup's `close` button, which closes it with reason `close-press`. Part of `popupSlots`.
 * @experimental
 */
declare function popupClose<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
/**
 * A popup's `arrow`, which points at the trigger. Part of `popupSlots`.
 * @experimental
 */
declare function popupArrow<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, NoInfer<PopupPartState>>;
/**
 * A popup's `backdrop`, beneath it in the top layer and shown and hidden with
 * it. A press on it is an outside press. Part of `popupSlots`.
 * @experimental
 */
declare function popupBackdrop<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, NoInfer<PopupPartState>>;
/**
 * Every part a popup has, to spread into a primitive's `slots` beside
 * `createPopup`: `trigger`, `content`, `title`, `description`, `close`,
 * `arrow`, `backdrop` and `viewport`. A popup that renders only some takes
 * those builders instead, like `popupTrigger(slot)`, so it doesn't bundle the
 * rest. A slot of the same name after the spread replaces one.
 *
 * @example
 * slots: (slot) => ({
 *   ...popupSlots(slot),
 *   image: slot({ attrs: (state) => ({ src: (state.payload as { image: string }).image, alt: "" }) }),
 * })
 *
 * @experimental
 */
declare function popupSlots<State extends PopupState, Api extends PopupApi>(slot: SlotFactory<State, Api>): {
    trigger: import("../../index.js").SlotDefinition<State, Api, NoInfer<PopupTriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<PopupTriggerState>>;
    content: import("../../index.js").SlotDefinition<State, Api, NoInfer<PopupContentProps> & import("../../index.js").BaseSlotProps, NoInfer<PopupContentState>>;
    viewport: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
    title: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
    description: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
    close: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, {}>;
    arrow: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, NoInfer<PopupPartState>>;
    backdrop: import("../../index.js").SlotDefinition<State, Api, import("../../index.js").BaseSlotProps, NoInfer<PopupPartState>>;
};
export { bindPopupContent, bindTrigger, popupArrow, popupBackdrop, popupClose, popupContent, type PopupContentProps, type PopupContentState, popupDescription, type PopupPartState, popupSlots, popupTitle, popupTrigger, type PopupTriggerProps, type PopupTriggerState, popupViewport, };
