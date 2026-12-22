import { type PortalProps, type PositionProps } from "../../foundation/platform/position.js";
import { type PopupState } from "../../foundation/popups/create-popup.js";
import { tooltipPreset } from "../../foundation/popups/popup-hover-presets.js";
import type { ChangeDetails } from "../../foundation/kernel/details.js";
import type { PrimitiveContext, PrimitiveOptions, WithFeatures } from "../../foundation/kernel/primitive-types.js";
import type { tooltipArrow, tooltipShortcut } from "./tooltip-parts.js";
/**
 * Why a tooltip opened or closed.
 * @stable
 */
type TooltipOpenChangeReason = "trigger-hover" | "trigger-focus" | "trigger-press" | "focus-out" | "escape-key" | "close-press" | "outside-press" | "window-blur" | "back" | "anchor-hidden" | "imperative";
/**
 * Why the tooltip's payload changed: a trigger opened it, another trigger took it over while open, or a controller opened it or gave the open one another payload.
 * @stable
 */
type TooltipPayloadChangeReason = "trigger-hover" | "trigger-focus" | "trigger-press" | "imperative";
/**
 * Opens, closes and inspects a tooltip from outside it, and connects triggers
 * outside it, like one tooltip for every row of a table. Pass it as the
 * `controller` option. `Payload` is the type of the data triggers and `open()`
 * pass to the content.
 * @stable
 */
declare function createTooltipController<Payload = unknown>(): import("../../index.js").PopupController<Payload, TooltipOpenChangeReason, {}, string, TooltipPayloadChangeReason>;
/**
 * A controller from `createTooltipController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type TooltipController<Payload = unknown> = ReturnType<typeof createTooltipController<Payload>>;
/**
 * The options `tooltip` takes. A component takes them as props on its root.
 * @stable
 */
type TooltipOptions = PortalProps & {
    /** Whether the tooltip is open. Pass it to control the tooltip. */
    open?: boolean;
    /**
     * Whether the tooltip starts open, when uncontrolled.
     * @defaultValue false
     */
    defaultOpen?: boolean;
    /** Runs when the tooltip wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onOpenChange?: (open: boolean, details: ChangeDetails<TooltipOpenChangeReason>) => void;
    /** Runs once the tooltip has finished opening or closing, after any animation. */
    onOpenChangeComplete?: (open: boolean) => void;
    /**
     * Runs when the payload the content shows changes: a trigger with another payload opens the
     * tooltip, or takes the open tooltip over, which fires no `onOpenChange`, and so does a
     * controller's `open({ payload })` on the open tooltip. `details.cancel()` keeps the previous payload.
     */
    onPayloadChange?: (payload: unknown, details: ChangeDetails<TooltipPayloadChangeReason>) => void;
    /**
     * Milliseconds the pointer rests on the trigger before the tooltip opens. While another tooltip
     * is open, or was a moment ago, the next one opens at once, without a provider.
     * @defaultValue 600
     */
    delay?: number;
    /**
     * Milliseconds before the tooltip closes once the pointer leaves the trigger and the tooltip.
     * @defaultValue 0
     */
    closeDelay?: number;
    /**
     * Stops the tooltip from opening. The trigger keeps working.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Whether pressing the trigger opens and closes the tooltip, so touch screens can show it too.
     * For info buttons whose only job is the tip. The text is announced when a press opens it.
     * @defaultValue false
     */
    toggleable?: boolean;
    /**
     * Whether pressing the trigger closes the tooltip. Set it to `false` to keep it open, like for a
     * copy button whose tooltip turns into "Copied".
     * @defaultValue true
     */
    closeOnPress?: boolean;
    /**
     * Whether the tooltip names its trigger (`"label"`) or adds a description to it
     * (`"description"`). By default it names a trigger that has no name of its own, like an icon
     * button, and describes any other.
     */
    type?: "label" | "description";
    /**
     * The keyboard shortcut of what the trigger does, like `"mod+s"`, as a hint. A `TooltipShortcut`
     * shows it, and the trigger gets `aria-keyshortcuts`. It doesn't bind the keys: the trigger's own
     * `shortcut`, or `registerShortcut`, does.
     */
    shortcut?: string;
    /** Opens, closes and inspects the tooltip from anywhere, and connects triggers outside it. Create one with `createTooltipController()`. */
    controller?: TooltipController<any>;
} & PrimitiveOptions;
type TriggerProps = {
    /** Data for the content to render when this trigger opens the tooltip, like the row it belongs to. */
    payload?: unknown;
};
type ContentProps = PositionProps & PortalProps & {
    /**
     * Which side of the trigger the tooltip opens on.
     * @defaultValue "top"
     */
    side?: PositionProps["side"];
    /**
     * How the tooltip lines up with the trigger along that side.
     * @defaultValue "center"
     */
    align?: PositionProps["align"];
    /**
     * Gap between the trigger and the tooltip, in pixels.
     * @defaultValue 4
     */
    sideOffset?: number;
    /**
     * Shift along the trigger, in pixels.
     * @defaultValue 0
     */
    alignOffset?: number;
};
type ShortcutProps = {
    /** The keys to show. By default, the tooltip's `shortcut`. */
    shortcut?: string;
};
/**
 * The props the `trigger` slot of `tooltip` takes.
 * @stable
 */
type TooltipTriggerProps = TriggerProps & {
    /** Connects a trigger outside the tooltip, like one per table row, to the tooltip with this controller. */
    controller?: TooltipController<any>;
};
/**
 * The props the `content` slot of `tooltip` takes.
 * @stable
 */
type TooltipContentProps = ContentProps;
/**
 * The props the `shortcut` slot of `tooltip` takes.
 * @stable
 */
type TooltipShortcutProps = ShortcutProps;
/**
 * The state the `trigger` slot of `tooltip` hands `render` functions and
 * state-based class names.
 * @stable
 */
type TooltipTriggerState = {
    /** Whether the tooltip is open from this trigger. */
    open: boolean;
};
/**
 * The state the `content` slot of `tooltip` hands `render` functions and
 * state-based class names.
 * @stable
 */
type TooltipContentState<Payload = unknown> = {
    /** Whether the tooltip is open. False while it animates out. */
    open: boolean;
    /** Whether it opened at once, because another tooltip was open a moment ago. Animations can skip. */
    instant: boolean;
    /**
     * The payload of the last open, from the trigger that opened it or a
     * controller, typed as the controller's `Payload`.
     */
    payload: Payload | undefined;
};
/**
 * The state the `arrow` slot of `tooltip` hands `render` functions and
 * state-based class names.
 * @stable
 */
type TooltipArrowState = {
    /** Whether the tooltip is open. False as soon as it starts closing, while it still animates out. */
    open: boolean;
};
/**
 * The state the `shortcut` slot of `tooltip` hands `render` functions and
 * state-based class names.
 * @stable
 */
type TooltipShortcutState = {
    /** The shortcut formatted for this platform: `⌘S` on Apple platforms and `Ctrl+S` elsewhere. Empty without one. */
    text: string;
};
type TooltipState = PopupState & {
    instant: boolean;
    unnamed: boolean;
    type: "label" | "description" | undefined;
    shortcut: string | undefined;
    apple: boolean;
};
/**
 * `tooltip`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface TooltipApi extends ReturnType<typeof tooltipApiBody> {
}
declare function tooltipApiBody(context: PrimitiveContext<TooltipOptions, TooltipState, string>): {
    internal: import("../../foundation/popups/create-popup.js").PopupCore & {
        dismissal: {
            allows(reason: string, event?: Event): boolean;
            sheet: {
                dismissible: () => boolean;
                onDismissAttempt: (event?: Event) => void | undefined;
            };
        } | undefined;
        presentation: {
            open: () => void;
            resolve: () => string;
            bind(el: HTMLElement, config: import("../../foundation/popups/index.js").SheetConfig): () => void;
        } | undefined;
        press: {
            press: (key: string, props: import("../../index.js").PopupTriggerProps, event?: Event) => void | Promise<import("../../index.js").PopupResult<string, string>>;
            contains: (target: Node, event?: Event) => boolean;
            initialFocus: typeof import("../../foundation/popups/index.js").initialFocusTarget;
            contentAttrs: (state: PopupState, id: string, role: string | undefined) => {
                "aria-labelledby": string | undefined;
                "aria-describedby": string | undefined;
                "aria-modal": string | undefined;
                "data-presentation": "dialog" | "popover" | "sheet" | undefined;
            };
            triggerAttrs(state: PopupState, id: string, key: string, props: import("../../index.js").PopupTriggerProps, role?: string): {
                disabled: string | undefined;
                "aria-disabled": string | undefined;
                "data-disabled": string | undefined;
                "aria-haspopup": string | undefined;
                type: string;
                "data-open": string | undefined;
                "data-closed": string | undefined;
                id: string | undefined;
                "aria-expanded": string;
                "aria-controls": string | undefined;
            };
        } | undefined;
        group: {
            delay: (delay: number) => number;
            opening: (event?: Event) => void;
            change(open: boolean): void;
            instant: () => boolean;
            join(): void;
        };
        hover: {
            clear: () => void;
            closing(): void;
            change(open: boolean): void;
            enter(event: PointerEvent, key?: string, payload?: unknown): void;
            leave: (event: PointerEvent) => void;
            leaveContent(event: PointerEvent): void;
        };
        focus: {
            clear: () => void;
            enter(key: string, payload: unknown, event: FocusEvent): void;
            leave(event: FocusEvent): void;
            keydown(event: KeyboardEvent): boolean;
            triggerAttrs(state: PopupState, id: string, key: string, props: import("../../index.js").PopupTriggerProps, role?: string): {
                "aria-describedby": string | undefined;
                "data-disabled": string | undefined;
                "data-open": string | undefined;
                "data-closed": string | undefined;
            };
        };
        triggerName: {
            contentAttrs: (state: PopupState, id: string) => {
                "aria-labelledby": string | undefined;
                "aria-label": string | undefined;
                "aria-modal": string | undefined;
            };
        } | undefined;
        rules: import("../../foundation/popups/create-popup.js").PopupRules | undefined;
    } & {
        tooltipPress: (key: string, payload: unknown, event?: Event, el?: HTMLElement) => boolean | undefined;
        enter(event: PointerEvent, key: string, payload: unknown): void;
        leave(event: PointerEvent): void;
    };
    focus: () => void;
    close: (options?: (import("../../index.js").PopupChangeOptions<TooltipOpenChangeReason> & {
        returnValue?: string | undefined;
    }) | undefined) => boolean;
    open: (options?: (import("../../index.js").PopupChangeOptions<TooltipPayloadChangeReason> & {
        payload?: any;
        anchor?: import("../../index.js").Anchor;
        signal?: AbortSignal;
    }) | undefined) => Promise<import("../../index.js").PopupResult<TooltipOpenChangeReason, string>>;
    toggle: (options?: import("../../index.js").PopupChangeOptions<TooltipOpenChangeReason> | undefined) => boolean;
    isOpen: () => boolean;
    setOpen: (open: boolean, options?: import("../../index.js").PopupChangeOptions<TooltipOpenChangeReason> | undefined) => boolean;
    getPayload: () => any;
};
declare const tooltipPrimitive: ((initialOptions: PortalProps & {
    /** Whether the tooltip is open. Pass it to control the tooltip. */
    open?: boolean;
    /**
     * Whether the tooltip starts open, when uncontrolled.
     * @defaultValue false
     */
    defaultOpen?: boolean;
    /** Runs when the tooltip wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onOpenChange?: (open: boolean, details: ChangeDetails<TooltipOpenChangeReason>) => void;
    /** Runs once the tooltip has finished opening or closing, after any animation. */
    onOpenChangeComplete?: (open: boolean) => void;
    /**
     * Runs when the payload the content shows changes: a trigger with another payload opens the
     * tooltip, or takes the open tooltip over, which fires no `onOpenChange`, and so does a
     * controller's `open({ payload })` on the open tooltip. `details.cancel()` keeps the previous payload.
     */
    onPayloadChange?: (payload: unknown, details: ChangeDetails<TooltipPayloadChangeReason>) => void;
    /**
     * Milliseconds the pointer rests on the trigger before the tooltip opens. While another tooltip
     * is open, or was a moment ago, the next one opens at once, without a provider.
     * @defaultValue 600
     */
    delay?: number;
    /**
     * Milliseconds before the tooltip closes once the pointer leaves the trigger and the tooltip.
     * @defaultValue 0
     */
    closeDelay?: number;
    /**
     * Stops the tooltip from opening. The trigger keeps working.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Whether pressing the trigger opens and closes the tooltip, so touch screens can show it too.
     * For info buttons whose only job is the tip. The text is announced when a press opens it.
     * @defaultValue false
     */
    toggleable?: boolean;
    /**
     * Whether pressing the trigger closes the tooltip. Set it to `false` to keep it open, like for a
     * copy button whose tooltip turns into "Copied".
     * @defaultValue true
     */
    closeOnPress?: boolean;
    /**
     * Whether the tooltip names its trigger (`"label"`) or adds a description to it
     * (`"description"`). By default it names a trigger that has no name of its own, like an icon
     * button, and describes any other.
     */
    type?: "label" | "description";
    /**
     * The keyboard shortcut of what the trigger does, like `"mod+s"`, as a hint. A `TooltipShortcut`
     * shows it, and the trigger gets `aria-keyshortcuts`. It doesn't bind the keys: the trigger's own
     * `shortcut`, or `registerShortcut`, does.
     */
    shortcut?: string;
    /** Opens, closes and inspects the tooltip from anywhere, and connects triggers outside it. Create one with `createTooltipController()`. */
    controller?: TooltipController<any>;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: TooltipOptions;
        state: TooltipState;
        api: TooltipApi;
        slots: {
            trigger: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipTriggerState>>;
            content: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipContentState<unknown>>>;
        };
    };
    name: string;
    id: string;
    get: () => TooltipState;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: TooltipApi;
    part: <S extends "content" | "trigger">(slot: S, props?: import("../../index.js").SlotProps<{
        trigger: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipTriggerState>>;
        content: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipContentState<unknown>>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<TooltipState, TooltipApi, import("../../index.js").SlotProps<{
        trigger: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipTriggerState>>;
        content: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipContentState<unknown>>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<TooltipApi>) => void;
    preview(next: PortalProps & {
        /** Whether the tooltip is open. Pass it to control the tooltip. */
        open?: boolean;
        /**
         * Whether the tooltip starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the tooltip wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<TooltipOpenChangeReason>) => void;
        /** Runs once the tooltip has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * tooltip, or takes the open tooltip over, which fires no `onOpenChange`, and so does a
         * controller's `open({ payload })` on the open tooltip. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<TooltipPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger before the tooltip opens. While another tooltip
         * is open, or was a moment ago, the next one opens at once, without a provider.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the tooltip closes once the pointer leaves the trigger and the tooltip.
         * @defaultValue 0
         */
        closeDelay?: number;
        /**
         * Stops the tooltip from opening. The trigger keeps working.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether pressing the trigger opens and closes the tooltip, so touch screens can show it too.
         * For info buttons whose only job is the tip. The text is announced when a press opens it.
         * @defaultValue false
         */
        toggleable?: boolean;
        /**
         * Whether pressing the trigger closes the tooltip. Set it to `false` to keep it open, like for a
         * copy button whose tooltip turns into "Copied".
         * @defaultValue true
         */
        closeOnPress?: boolean;
        /**
         * Whether the tooltip names its trigger (`"label"`) or adds a description to it
         * (`"description"`). By default it names a trigger that has no name of its own, like an icon
         * button, and describes any other.
         */
        type?: "label" | "description";
        /**
         * The keyboard shortcut of what the trigger does, like `"mod+s"`, as a hint. A `TooltipShortcut`
         * shows it, and the trigger gets `aria-keyshortcuts`. It doesn't bind the keys: the trigger's own
         * `shortcut`, or `registerShortcut`, does.
         */
        shortcut?: string;
        /** Opens, closes and inspects the tooltip from anywhere, and connects triggers outside it. Create one with `createTooltipController()`. */
        controller?: TooltipController<any>;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): TooltipState | undefined;
    readonly derives: boolean;
    view<T>(state: TooltipState, read: () => T, around?: Record<string, object>): T;
    setOptions(next: PortalProps & {
        /** Whether the tooltip is open. Pass it to control the tooltip. */
        open?: boolean;
        /**
         * Whether the tooltip starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the tooltip wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<TooltipOpenChangeReason>) => void;
        /** Runs once the tooltip has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * tooltip, or takes the open tooltip over, which fires no `onOpenChange`, and so does a
         * controller's `open({ payload })` on the open tooltip. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<TooltipPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger before the tooltip opens. While another tooltip
         * is open, or was a moment ago, the next one opens at once, without a provider.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the tooltip closes once the pointer leaves the trigger and the tooltip.
         * @defaultValue 0
         */
        closeDelay?: number;
        /**
         * Stops the tooltip from opening. The trigger keeps working.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether pressing the trigger opens and closes the tooltip, so touch screens can show it too.
         * For info buttons whose only job is the tip. The text is announced when a press opens it.
         * @defaultValue false
         */
        toggleable?: boolean;
        /**
         * Whether pressing the trigger closes the tooltip. Set it to `false` to keep it open, like for a
         * copy button whose tooltip turns into "Copied".
         * @defaultValue true
         */
        closeOnPress?: boolean;
        /**
         * Whether the tooltip names its trigger (`"label"`) or adds a description to it
         * (`"description"`). By default it names a trigger that has no name of its own, like an icon
         * button, and describes any other.
         */
        type?: "label" | "description";
        /**
         * The keyboard shortcut of what the trigger does, like `"mod+s"`, as a hint. A `TooltipShortcut`
         * shows it, and the trigger gets `aria-keyshortcuts`. It doesn't bind the keys: the trigger's own
         * `shortcut`, or `registerShortcut`, does.
         */
        shortcut?: string;
        /** Opens, closes and inspects the tooltip from anywhere, and connects triggers outside it. Create one with `createTooltipController()`. */
        controller?: TooltipController<any>;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: PortalProps & {
        /** Whether the tooltip is open. Pass it to control the tooltip. */
        open?: boolean;
        /**
         * Whether the tooltip starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the tooltip wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<TooltipOpenChangeReason>) => void;
        /** Runs once the tooltip has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * tooltip, or takes the open tooltip over, which fires no `onOpenChange`, and so does a
         * controller's `open({ payload })` on the open tooltip. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<TooltipPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger before the tooltip opens. While another tooltip
         * is open, or was a moment ago, the next one opens at once, without a provider.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the tooltip closes once the pointer leaves the trigger and the tooltip.
         * @defaultValue 0
         */
        closeDelay?: number;
        /**
         * Stops the tooltip from opening. The trigger keeps working.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether pressing the trigger opens and closes the tooltip, so touch screens can show it too.
         * For info buttons whose only job is the tip. The text is announced when a press opens it.
         * @defaultValue false
         */
        toggleable?: boolean;
        /**
         * Whether pressing the trigger closes the tooltip. Set it to `false` to keep it open, like for a
         * copy button whose tooltip turns into "Copied".
         * @defaultValue true
         */
        closeOnPress?: boolean;
        /**
         * Whether the tooltip names its trigger (`"label"`) or adds a description to it
         * (`"description"`). By default it names a trigger that has no name of its own, like an icon
         * button, and describes any other.
         */
        type?: "label" | "description";
        /**
         * The keyboard shortcut of what the trigger does, like `"mod+s"`, as a hint. A `TooltipShortcut`
         * shows it, and the trigger gets `aria-keyshortcuts`. It doesn't bind the keys: the trigger's own
         * `shortcut`, or `registerShortcut`, does.
         */
        shortcut?: string;
        /** Opens, closes and inspects the tooltip from anywhere, and connects triggers outside it. Create one with `createTooltipController()`. */
        controller?: TooltipController<any>;
    } & PrimitiveOptions & {
        id: string;
    }) => TooltipState;
    follow(current: () => PortalProps & {
        /** Whether the tooltip is open. Pass it to control the tooltip. */
        open?: boolean;
        /**
         * Whether the tooltip starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the tooltip wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<TooltipOpenChangeReason>) => void;
        /** Runs once the tooltip has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * tooltip, or takes the open tooltip over, which fires no `onOpenChange`, and so does a
         * controller's `open({ payload })` on the open tooltip. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<TooltipPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger before the tooltip opens. While another tooltip
         * is open, or was a moment ago, the next one opens at once, without a provider.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the tooltip closes once the pointer leaves the trigger and the tooltip.
         * @defaultValue 0
         */
        closeDelay?: number;
        /**
         * Stops the tooltip from opening. The trigger keeps working.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether pressing the trigger opens and closes the tooltip, so touch screens can show it too.
         * For info buttons whose only job is the tip. The text is announced when a press opens it.
         * @defaultValue false
         */
        toggleable?: boolean;
        /**
         * Whether pressing the trigger closes the tooltip. Set it to `false` to keep it open, like for a
         * copy button whose tooltip turns into "Copied".
         * @defaultValue true
         */
        closeOnPress?: boolean;
        /**
         * Whether the tooltip names its trigger (`"label"`) or adds a description to it
         * (`"description"`). By default it names a trigger that has no name of its own, like an icon
         * button, and describes any other.
         */
        type?: "label" | "description";
        /**
         * The keyboard shortcut of what the trigger does, like `"mod+s"`, as a hint. A `TooltipShortcut`
         * shows it, and the trigger gets `aria-keyshortcuts`. It doesn't bind the keys: the trigger's own
         * `shortcut`, or `registerShortcut`, does.
         */
        shortcut?: string;
        /** Opens, closes and inspects the tooltip from anywhere, and connects triggers outside it. Create one with `createTooltipController()`. */
        controller?: TooltipController<any>;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: TooltipState, before?: TooltipOptions | undefined) => Partial<TooltipState> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        trigger: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipTriggerState>>;
        content: import("../../index.js").SlotDefinition<TooltipState, TooltipApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<TooltipContentState<unknown>>>;
    };
};
/**
 * The type of `tooltip`.
 * @stable
 */
interface TooltipPrimitive extends WithFeatures<typeof tooltipPrimitive, typeof tooltipArrow | typeof tooltipShortcut> {
}
/**
 * The tooltip primitive, with the slots `trigger`, `content`, `arrow`,
 * `shortcut`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const tooltip: TooltipPrimitive;
export { createTooltipController, tooltip, tooltipPreset, type TooltipApi, type TooltipArrowState, type TooltipContentProps, type TooltipContentState, type TooltipController, type TooltipOpenChangeReason, type TooltipOptions, type TooltipPayloadChangeReason, type TooltipPrimitive, type TooltipShortcutProps, type TooltipShortcutState, type TooltipTriggerProps, type TooltipTriggerState, };
