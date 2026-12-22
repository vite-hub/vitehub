import { type PortalProps, type PositionProps } from "../../foundation/platform/position.js";
import { type PopupState } from "../../foundation/popups/create-popup.js";
import { hoverCardPreset } from "../../foundation/popups/popup-hover-presets.js";
import type { ChangeDetails } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Why a hover card opened or closed.
 * @stable
 */
type HoverCardOpenChangeReason = "trigger-hover" | "trigger-focus" | "trigger-press" | "focus-out" | "escape-key" | "close-press" | "outside-press" | "window-blur" | "back" | "anchor-hidden" | "imperative";
/**
 * Why the card's payload changed: a trigger opened it, another trigger took it over while open, or a controller opened it or gave the open one another payload.
 * @stable
 */
type HoverCardPayloadChangeReason = "trigger-hover" | "trigger-focus" | "trigger-press" | "imperative";
/**
 * Opens, closes and inspects a hover card from outside it, and connects
 * triggers outside it, like one card for every author link in a feed. Pass it
 * as the `controller` option. `Payload` is the type of the data triggers and
 * `open()` pass to the content.
 * @stable
 */
declare function createHoverCardController<Payload = unknown>(): import("../../index.js").PopupController<Payload, HoverCardOpenChangeReason, {}, string, HoverCardPayloadChangeReason>;
/**
 * A controller from `createHoverCardController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type HoverCardController<Payload = unknown> = ReturnType<typeof createHoverCardController<Payload>>;
/**
 * The options `hoverCard` takes. A component takes them as props on its root.
 * @stable
 */
type HoverCardOptions = PortalProps & {
    /** Whether the card is open. Pass it to control the card. */
    open?: boolean;
    /**
     * Whether the card starts open, when uncontrolled.
     * @defaultValue false
     */
    defaultOpen?: boolean;
    /** Runs when the card wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onOpenChange?: (open: boolean, details: ChangeDetails<HoverCardOpenChangeReason>) => void;
    /** Runs once the card has finished opening or closing, after any animation. */
    onOpenChangeComplete?: (open: boolean) => void;
    /**
     * Runs when the payload the content shows changes: a trigger with another payload opens the
     * card, or takes the open card over, which fires no `onOpenChange`, and so does a controller's
     * `open({ payload })` on the open card. `details.cancel()` keeps the previous payload.
     */
    onPayloadChange?: (payload: unknown, details: ChangeDetails<HoverCardPayloadChangeReason>) => void;
    /**
     * Milliseconds the pointer rests on the trigger, or keyboard focus stays on it, before the card opens.
     * @defaultValue 600
     */
    delay?: number;
    /**
     * Milliseconds before the card closes once the pointer leaves the trigger and the card.
     * @defaultValue 300
     */
    closeDelay?: number;
    /**
     * Stops the card from opening. The trigger keeps working as a link.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Opens, closes and inspects the card from anywhere, and connects triggers outside it. Create one with `createHoverCardController()`. */
    controller?: HoverCardController<any>;
} & PrimitiveOptions;
type TriggerProps = {
    /** Data for the content to render when this trigger opens the card, like the profile it links to. */
    payload?: unknown;
};
type ContentProps = PositionProps & PortalProps & {
    /**
     * Which side of the trigger the card opens on.
     * @defaultValue "bottom"
     */
    side?: PositionProps["side"];
    /**
     * How the card lines up with the trigger along that side.
     * @defaultValue "center"
     */
    align?: PositionProps["align"];
    /**
     * Gap between the trigger and the card, in pixels.
     * @defaultValue 4
     */
    sideOffset?: number;
    /**
     * Shift along the trigger, in pixels.
     * @defaultValue 0
     */
    alignOffset?: number;
    /**
     * Whether the card stays in the page, hidden, while closed. Its content keeps its state between opens.
     * @defaultValue false
     */
    keepMounted?: boolean;
};
/**
 * The props the `trigger` slot of `hoverCard` takes.
 * @stable
 */
type HoverCardTriggerProps = TriggerProps & {
    /** Connects a trigger outside the card, like every author link in a feed, to the card with this controller. */
    controller?: HoverCardController<any>;
};
/**
 * The props the `content` slot of `hoverCard` takes.
 * @stable
 */
type HoverCardContentProps = ContentProps;
/**
 * The state the `trigger` slot of `hoverCard` hands `render` functions and
 * state-based class names.
 * @stable
 */
type HoverCardTriggerState = {
    /** Whether the card is open from this trigger. */
    open: boolean;
};
/**
 * The state the `content` slot of `hoverCard` hands `render` functions and
 * state-based class names.
 * @stable
 */
type HoverCardContentState<Payload = unknown> = {
    /** Whether the card is open. False while it animates out. */
    open: boolean;
    /**
     * The payload of the last open, from the trigger that opened it or a
     * controller, typed as the controller's `Payload`.
     */
    payload: Payload | undefined;
};
/**
 * The state the `arrow` slot of `hoverCard` hands `render` functions and
 * state-based class names.
 * @stable
 */
type HoverCardArrowState = {
    /** Whether the card is open. False as soon as it starts closing, while it still animates out. */
    open: boolean;
};
/**
 * `hoverCard`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface HoverCardApi extends ReturnType<typeof hoverCardApiBody> {
}
declare function hoverCardApiBody(context: PrimitiveContext<HoverCardOptions, PopupState, string>): Pick<import("../../index.js").PopupController<any, HoverCardOpenChangeReason, {}, string, HoverCardPayloadChangeReason>, keyof import("../../index.js").PopupController<any, HoverCardOpenChangeReason, {}, string, HoverCardPayloadChangeReason>> & {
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
        } | undefined;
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
    };
};
declare const hoverCardPrimitive: ((initialOptions: PortalProps & {
    /** Whether the card is open. Pass it to control the card. */
    open?: boolean;
    /**
     * Whether the card starts open, when uncontrolled.
     * @defaultValue false
     */
    defaultOpen?: boolean;
    /** Runs when the card wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onOpenChange?: (open: boolean, details: ChangeDetails<HoverCardOpenChangeReason>) => void;
    /** Runs once the card has finished opening or closing, after any animation. */
    onOpenChangeComplete?: (open: boolean) => void;
    /**
     * Runs when the payload the content shows changes: a trigger with another payload opens the
     * card, or takes the open card over, which fires no `onOpenChange`, and so does a controller's
     * `open({ payload })` on the open card. `details.cancel()` keeps the previous payload.
     */
    onPayloadChange?: (payload: unknown, details: ChangeDetails<HoverCardPayloadChangeReason>) => void;
    /**
     * Milliseconds the pointer rests on the trigger, or keyboard focus stays on it, before the card opens.
     * @defaultValue 600
     */
    delay?: number;
    /**
     * Milliseconds before the card closes once the pointer leaves the trigger and the card.
     * @defaultValue 300
     */
    closeDelay?: number;
    /**
     * Stops the card from opening. The trigger keeps working as a link.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Opens, closes and inspects the card from anywhere, and connects triggers outside it. Create one with `createHoverCardController()`. */
    controller?: HoverCardController<any>;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: HoverCardOptions;
        state: PopupState;
        api: HoverCardApi;
        slots: {
            trigger: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardTriggerState>>;
            content: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardContentState<unknown>>>;
            arrow: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, import("../../index.js").BaseSlotProps, NoInfer<import("../../index.js").PopupPartState>>;
        };
    };
    name: string;
    id: string;
    get: () => PopupState;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: HoverCardApi;
    part: <S extends "content" | "arrow" | "trigger">(slot: S, props?: import("../../index.js").SlotProps<{
        trigger: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardTriggerState>>;
        content: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardContentState<unknown>>>;
        arrow: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, import("../../index.js").BaseSlotProps, NoInfer<import("../../index.js").PopupPartState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<PopupState, HoverCardApi, import("../../index.js").SlotProps<{
        trigger: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardTriggerState>>;
        content: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardContentState<unknown>>>;
        arrow: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, import("../../index.js").BaseSlotProps, NoInfer<import("../../index.js").PopupPartState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<HoverCardApi>) => void;
    preview(next: PortalProps & {
        /** Whether the card is open. Pass it to control the card. */
        open?: boolean;
        /**
         * Whether the card starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the card wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<HoverCardOpenChangeReason>) => void;
        /** Runs once the card has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * card, or takes the open card over, which fires no `onOpenChange`, and so does a controller's
         * `open({ payload })` on the open card. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<HoverCardPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger, or keyboard focus stays on it, before the card opens.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the card closes once the pointer leaves the trigger and the card.
         * @defaultValue 300
         */
        closeDelay?: number;
        /**
         * Stops the card from opening. The trigger keeps working as a link.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens, closes and inspects the card from anywhere, and connects triggers outside it. Create one with `createHoverCardController()`. */
        controller?: HoverCardController<any>;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): PopupState | undefined;
    readonly derives: boolean;
    view<T>(state: PopupState, read: () => T, around?: Record<string, object>): T;
    setOptions(next: PortalProps & {
        /** Whether the card is open. Pass it to control the card. */
        open?: boolean;
        /**
         * Whether the card starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the card wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<HoverCardOpenChangeReason>) => void;
        /** Runs once the card has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * card, or takes the open card over, which fires no `onOpenChange`, and so does a controller's
         * `open({ payload })` on the open card. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<HoverCardPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger, or keyboard focus stays on it, before the card opens.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the card closes once the pointer leaves the trigger and the card.
         * @defaultValue 300
         */
        closeDelay?: number;
        /**
         * Stops the card from opening. The trigger keeps working as a link.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens, closes and inspects the card from anywhere, and connects triggers outside it. Create one with `createHoverCardController()`. */
        controller?: HoverCardController<any>;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: PortalProps & {
        /** Whether the card is open. Pass it to control the card. */
        open?: boolean;
        /**
         * Whether the card starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the card wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<HoverCardOpenChangeReason>) => void;
        /** Runs once the card has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * card, or takes the open card over, which fires no `onOpenChange`, and so does a controller's
         * `open({ payload })` on the open card. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<HoverCardPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger, or keyboard focus stays on it, before the card opens.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the card closes once the pointer leaves the trigger and the card.
         * @defaultValue 300
         */
        closeDelay?: number;
        /**
         * Stops the card from opening. The trigger keeps working as a link.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens, closes and inspects the card from anywhere, and connects triggers outside it. Create one with `createHoverCardController()`. */
        controller?: HoverCardController<any>;
    } & PrimitiveOptions & {
        id: string;
    }) => PopupState;
    follow(current: () => PortalProps & {
        /** Whether the card is open. Pass it to control the card. */
        open?: boolean;
        /**
         * Whether the card starts open, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the card wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<HoverCardOpenChangeReason>) => void;
        /** Runs once the card has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Runs when the payload the content shows changes: a trigger with another payload opens the
         * card, or takes the open card over, which fires no `onOpenChange`, and so does a controller's
         * `open({ payload })` on the open card. `details.cancel()` keeps the previous payload.
         */
        onPayloadChange?: (payload: unknown, details: ChangeDetails<HoverCardPayloadChangeReason>) => void;
        /**
         * Milliseconds the pointer rests on the trigger, or keyboard focus stays on it, before the card opens.
         * @defaultValue 600
         */
        delay?: number;
        /**
         * Milliseconds before the card closes once the pointer leaves the trigger and the card.
         * @defaultValue 300
         */
        closeDelay?: number;
        /**
         * Stops the card from opening. The trigger keeps working as a link.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens, closes and inspects the card from anywhere, and connects triggers outside it. Create one with `createHoverCardController()`. */
        controller?: HoverCardController<any>;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: PopupState, before?: HoverCardOptions | undefined) => Partial<PopupState> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        trigger: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardTriggerState>>;
        content: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, NoInfer<ContentProps> & import("../../index.js").BaseSlotProps, NoInfer<HoverCardContentState<unknown>>>;
        arrow: import("../../index.js").SlotDefinition<PopupState, HoverCardApi, import("../../index.js").BaseSlotProps, NoInfer<import("../../index.js").PopupPartState>>;
    };
};
/**
 * The type of `hoverCard`.
 * @stable
 */
interface HoverCardPrimitive extends Named<typeof hoverCardPrimitive> {
}
/**
 * The hover card primitive, with the slots `trigger`, `content`, `arrow`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const hoverCard: HoverCardPrimitive;
export { createHoverCardController, hoverCard, hoverCardPreset, type HoverCardApi, type HoverCardArrowState, type HoverCardContentProps, type HoverCardContentState, type HoverCardController, type HoverCardOpenChangeReason, type HoverCardOptions, type HoverCardPayloadChangeReason, type HoverCardPrimitive, type HoverCardTriggerProps, type HoverCardTriggerState, };
