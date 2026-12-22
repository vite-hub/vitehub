import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Why a collapsible opened or closed: its trigger was pressed, find in page
 * matched text in its closed panel, or a controller or `api` call changed it.
 * @stable
 */
type CollapsibleOpenChangeReason = "trigger-press" | "find-in-page" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type CollapsibleChangeOptions = ChangeOptions<CollapsibleOpenChangeReason>;
/**
 * Opens and closes a collapsible from outside it. Pass it as the `controller` option.
 * @stable
 */
declare function createCollapsibleController(): {
    /** Whether the panel is open. */
    isOpen: () => boolean;
    /** Opens or closes the panel. Returns false when the change was canceled or not possible. */
    setOpen: (open: boolean, options?: CollapsibleChangeOptions) => boolean;
    /** Opens the panel. */
    open: (options?: CollapsibleChangeOptions) => boolean;
    /** Closes the panel. */
    close: (options?: CollapsibleChangeOptions) => boolean;
    /** Opens the panel when it's closed, and closes it when it's open. */
    toggle: (options?: CollapsibleChangeOptions) => boolean;
    /** Moves focus to the trigger. */
    focus: () => void;
};
/**
 * A controller from `createCollapsibleController()`. Pass it as the
 * `controller` option.
 * @stable
 */
type CollapsibleController = ReturnType<typeof createCollapsibleController>;
/**
 * The options `collapsible` takes. A component takes them as props on its
 * root.
 * @stable
 */
type CollapsibleOptions = {
    /** Whether the panel is open. Pass it to control the collapsible. */
    open?: boolean;
    /**
     * Whether the panel is open at first, when uncontrolled.
     * @defaultValue false
     */
    defaultOpen?: boolean;
    /** Runs when the panel wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onOpenChange?: (open: boolean, details: ChangeDetails<CollapsibleOpenChangeReason>) => void;
    /** Runs once the panel has finished opening or closing, after any animation. */
    onOpenChangeComplete?: (open: boolean) => void;
    /**
     * Stops the trigger from opening or closing the panel. The trigger stays focusable.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Opens and closes the panel from anywhere. Create one with `createCollapsibleController()`. */
    controller?: CollapsibleController;
} & PrimitiveOptions;
/**
 * The props the `panel` slot of `collapsible` takes.
 * @stable
 */
type CollapsiblePanelProps = {
    /**
     * Whether the panel stays in the page, hidden, while closed.
     * @defaultValue false
     */
    keepMounted?: boolean;
    /**
     * Keeps the closed panel in the page as `hidden="until-found"`, so the
     * browser's find in page can match its text and open it.
     * @defaultValue false
     */
    hiddenUntilFound?: boolean;
};
/**
 * The props the `trigger` slot of `collapsible` takes.
 * @stable
 */
type CollapsibleTriggerProps = {};
/**
 * What `render` functions and state-based class names receive on every part.
 * @stable
 */
type CollapsibleState = {
    /** Whether the panel is open. */
    open: boolean;
    /** Whether the trigger ignores presses, by its own `disabled` or a disabled fieldset around it. The `open` option and the controller can still open and close it. */
    disabled: boolean;
};
/**
 * The state the `trigger` slot of `collapsible` hands `render` functions and
 * state-based class names.
 * @stable
 */
type CollapsibleTriggerState = CollapsibleState;
/**
 * The state the `panel` slot of `collapsible` hands `render` functions and
 * state-based class names.
 * @stable
 */
type CollapsiblePanelState = CollapsibleState;
type Cause = {
    reason?: CollapsibleOpenChangeReason;
    event?: Event;
};
/**
 * `collapsible`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
type CollapsibleApi = ReturnType<typeof collapsible>["api"];
declare const collapsiblePrimitive: ((initialOptions: {
    /** Whether the panel is open. Pass it to control the collapsible. */
    open?: boolean;
    /**
     * Whether the panel is open at first, when uncontrolled.
     * @defaultValue false
     */
    defaultOpen?: boolean;
    /** Runs when the panel wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onOpenChange?: (open: boolean, details: ChangeDetails<CollapsibleOpenChangeReason>) => void;
    /** Runs once the panel has finished opening or closing, after any animation. */
    onOpenChangeComplete?: (open: boolean) => void;
    /**
     * Stops the trigger from opening or closing the panel. The trigger stays focusable.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Opens and closes the panel from anywhere. Create one with `createCollapsibleController()`. */
    controller?: CollapsibleController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: CollapsibleOptions;
        state: {
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        };
        api: {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        };
        slots: {
            root: import("../../index.js").SlotDefinition<{
                open: boolean;
                disabled: boolean;
                formDisabled: boolean;
                exiting: boolean;
                panel: boolean | null;
            }, {
                id: string;
                options: () => CollapsibleOptions;
                isOpen: () => boolean;
                setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
                open: (cause?: Cause) => boolean;
                close: (cause?: Cause) => boolean;
                toggle: (cause?: Cause) => boolean;
                focus: () => void | undefined;
                internal: {
                    triggerElement: () => HTMLElement | undefined;
                    opening: () => "animate" | "instant" | "mount";
                    registerPanel(): () => void;
                    exited: () => void;
                    settled(open: boolean): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
            trigger: import("../../index.js").SlotDefinition<{
                open: boolean;
                disabled: boolean;
                formDisabled: boolean;
                exiting: boolean;
                panel: boolean | null;
            }, {
                id: string;
                options: () => CollapsibleOptions;
                isOpen: () => boolean;
                setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
                open: (cause?: Cause) => boolean;
                close: (cause?: Cause) => boolean;
                toggle: (cause?: Cause) => boolean;
                focus: () => void | undefined;
                internal: {
                    triggerElement: () => HTMLElement | undefined;
                    opening: () => "animate" | "instant" | "mount";
                    registerPanel(): () => void;
                    exited: () => void;
                    settled(open: boolean): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
            panel: import("../../index.js").SlotDefinition<{
                open: boolean;
                disabled: boolean;
                formDisabled: boolean;
                exiting: boolean;
                panel: boolean | null;
            }, {
                id: string;
                options: () => CollapsibleOptions;
                isOpen: () => boolean;
                setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
                open: (cause?: Cause) => boolean;
                close: (cause?: Cause) => boolean;
                toggle: (cause?: Cause) => boolean;
                focus: () => void | undefined;
                internal: {
                    triggerElement: () => HTMLElement | undefined;
                    opening: () => "animate" | "instant" | "mount";
                    registerPanel(): () => void;
                    exited: () => void;
                    settled(open: boolean): void;
                };
            }, NoInfer<CollapsiblePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
        };
    };
    name: string;
    id: string;
    get: () => {
        open: boolean;
        disabled: boolean;
        formDisabled: boolean;
        exiting: boolean;
        panel: boolean | null;
    };
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        id: string;
        options: () => CollapsibleOptions;
        isOpen: () => boolean;
        setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
        open: (cause?: Cause) => boolean;
        close: (cause?: Cause) => boolean;
        toggle: (cause?: Cause) => boolean;
        focus: () => void | undefined;
        internal: {
            triggerElement: () => HTMLElement | undefined;
            opening: () => "animate" | "instant" | "mount";
            registerPanel(): () => void;
            exited: () => void;
            settled(open: boolean): void;
        };
    };
    part: <S extends "root" | "trigger" | "panel">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
        trigger: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
        panel: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, NoInfer<CollapsiblePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{
        open: boolean;
        disabled: boolean;
        formDisabled: boolean;
        exiting: boolean;
        panel: boolean | null;
    }, {
        id: string;
        options: () => CollapsibleOptions;
        isOpen: () => boolean;
        setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
        open: (cause?: Cause) => boolean;
        close: (cause?: Cause) => boolean;
        toggle: (cause?: Cause) => boolean;
        focus: () => void | undefined;
        internal: {
            triggerElement: () => HTMLElement | undefined;
            opening: () => "animate" | "instant" | "mount";
            registerPanel(): () => void;
            exited: () => void;
            settled(open: boolean): void;
        };
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
        trigger: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
        panel: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, NoInfer<CollapsiblePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        id: string;
        options: () => CollapsibleOptions;
        isOpen: () => boolean;
        setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
        open: (cause?: Cause) => boolean;
        close: (cause?: Cause) => boolean;
        toggle: (cause?: Cause) => boolean;
        focus: () => void | undefined;
        internal: {
            triggerElement: () => HTMLElement | undefined;
            opening: () => "animate" | "instant" | "mount";
            registerPanel(): () => void;
            exited: () => void;
            settled(open: boolean): void;
        };
    }>) => void;
    preview(next: {
        /** Whether the panel is open. Pass it to control the collapsible. */
        open?: boolean;
        /**
         * Whether the panel is open at first, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the panel wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<CollapsibleOpenChangeReason>) => void;
        /** Runs once the panel has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Stops the trigger from opening or closing the panel. The trigger stays focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens and closes the panel from anywhere. Create one with `createCollapsibleController()`. */
        controller?: CollapsibleController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): {
        open: boolean;
        disabled: boolean;
        formDisabled: boolean;
        exiting: boolean;
        panel: boolean | null;
    } | undefined;
    readonly derives: boolean;
    view<T>(state: {
        open: boolean;
        disabled: boolean;
        formDisabled: boolean;
        exiting: boolean;
        panel: boolean | null;
    }, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** Whether the panel is open. Pass it to control the collapsible. */
        open?: boolean;
        /**
         * Whether the panel is open at first, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the panel wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<CollapsibleOpenChangeReason>) => void;
        /** Runs once the panel has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Stops the trigger from opening or closing the panel. The trigger stays focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens and closes the panel from anywhere. Create one with `createCollapsibleController()`. */
        controller?: CollapsibleController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** Whether the panel is open. Pass it to control the collapsible. */
        open?: boolean;
        /**
         * Whether the panel is open at first, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the panel wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<CollapsibleOpenChangeReason>) => void;
        /** Runs once the panel has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Stops the trigger from opening or closing the panel. The trigger stays focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens and closes the panel from anywhere. Create one with `createCollapsibleController()`. */
        controller?: CollapsibleController;
    } & PrimitiveOptions & {
        id: string;
    }) => {
        open: boolean;
        disabled: boolean;
        formDisabled: boolean;
        exiting: boolean;
        panel: boolean | null;
    };
    follow(current: () => {
        /** Whether the panel is open. Pass it to control the collapsible. */
        open?: boolean;
        /**
         * Whether the panel is open at first, when uncontrolled.
         * @defaultValue false
         */
        defaultOpen?: boolean;
        /** Runs when the panel wants to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onOpenChange?: (open: boolean, details: ChangeDetails<CollapsibleOpenChangeReason>) => void;
        /** Runs once the panel has finished opening or closing, after any animation. */
        onOpenChangeComplete?: (open: boolean) => void;
        /**
         * Stops the trigger from opening or closing the panel. The trigger stays focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Opens and closes the panel from anywhere. Create one with `createCollapsibleController()`. */
        controller?: CollapsibleController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: {
        open: boolean;
        disabled: boolean;
        formDisabled: boolean;
        exiting: boolean;
        panel: boolean | null;
    }, before?: CollapsibleOptions | undefined) => Partial<{
        open: boolean;
        disabled: boolean;
        formDisabled: boolean;
        exiting: boolean;
        panel: boolean | null;
    }> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
        trigger: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
        panel: import("../../index.js").SlotDefinition<{
            open: boolean;
            disabled: boolean;
            formDisabled: boolean;
            exiting: boolean;
            panel: boolean | null;
        }, {
            id: string;
            options: () => CollapsibleOptions;
            isOpen: () => boolean;
            setOpen: (open: boolean, { reason: why, event }?: Cause) => boolean;
            open: (cause?: Cause) => boolean;
            close: (cause?: Cause) => boolean;
            toggle: (cause?: Cause) => boolean;
            focus: () => void | undefined;
            internal: {
                triggerElement: () => HTMLElement | undefined;
                opening: () => "animate" | "instant" | "mount";
                registerPanel(): () => void;
                exited: () => void;
                settled(open: boolean): void;
            };
        }, NoInfer<CollapsiblePanelProps> & import("../../index.js").BaseSlotProps, NoInfer<CollapsibleState>>;
    };
};
/**
 * The type of `collapsible`.
 * @stable
 */
interface CollapsiblePrimitive extends Named<typeof collapsiblePrimitive> {
}
/**
 * The collapsible primitive, with the slots `root`, `trigger`, `panel`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const collapsible: CollapsiblePrimitive;
export { collapsible, type CollapsibleApi, type CollapsibleChangeOptions, type CollapsibleController, type CollapsibleOpenChangeReason, type CollapsibleOptions, type CollapsiblePanelProps, type CollapsiblePanelState, type CollapsiblePrimitive, type CollapsibleState, type CollapsibleTriggerProps, type CollapsibleTriggerState, createCollapsibleController, };
