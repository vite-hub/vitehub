import type { AccordionGeneric } from "./accordion-generic.js";
import { type ChangeDetails, type ChangeOptions } from "../../foundation/kernel/details.js";
import type { PrimitiveContext, PrimitiveOptions, WithGeneric } from "../../foundation/kernel/primitive-types.js";
/**
 * Why items opened or closed: a trigger was pressed, find in page matched
 * text in a closed panel, or a controller or `api` call changed them.
 * @stable
 */
type AccordionValueChangeReason = "trigger-press" | "find-in-page" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type AccordionChangeOptions = ChangeOptions<AccordionValueChangeReason>;
/**
 * Opens and closes items from outside the accordion: an "Expand all" button,
 * a link to a question on the page or a test. Pass it as the `controller` option.
 * @stable
 */
declare function createAccordionController<T extends string = string>(): {
    /** The open items' values. */
    getValue: () => T[];
    /** Sets the open items. Only the first counts unless `multiple` is set. Returns false when canceled. */
    setValue: (value: T[], options?: AccordionChangeOptions) => boolean;
    /** Whether an item is open. */
    isOpen: (value: T) => boolean;
    /** Opens an item. With one item open at a time, closes the others. */
    open: (value: T, options?: AccordionChangeOptions) => boolean;
    /** Closes an item, unless it's the one item that must stay open. */
    close: (value: T, options?: AccordionChangeOptions) => boolean;
    /** Opens a closed item, or closes an open one. */
    toggle: (value: T, options?: AccordionChangeOptions) => boolean;
    /** Opens every enabled item. Only when `multiple` is set. */
    openAll: (options?: AccordionChangeOptions) => boolean;
    /** Closes every item that may close. */
    closeAll: (options?: AccordionChangeOptions) => boolean;
    /** Moves focus to an item's trigger, or the first trigger. */
    focus: (value?: T) => void;
};
/**
 * A controller from `createAccordionController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type AccordionController<T extends string = string> = ReturnType<typeof createAccordionController<T>>;
/**
 * The options `accordion` takes. A component takes them as props on its root.
 * @stable
 */
type AccordionOptions<T extends string = string> = {
    /** The open items' values. Pass it to control the accordion. */
    value?: T[];
    /**
     * The items open at first, when uncontrolled.
     * @defaultValue []
     */
    defaultValue?: T[];
    /** Runs when items want to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: T[], details: ChangeDetails<AccordionValueChangeReason>) => void;
    /**
     * Whether several items can be open at once. Otherwise opening one closes the others.
     * @defaultValue false
     */
    multiple?: boolean;
    /**
     * Whether the open item can close when only one may be open. With `false`,
     * one item always stays open and its trigger reports it can't be pressed.
     * @defaultValue true
     */
    collapsible?: boolean;
    /**
     * Stops every item from opening or closing. Triggers stay focusable.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Whether closed panels stay in the page, hidden.
     * @defaultValue false
     */
    keepMounted?: boolean;
    /**
     * Keeps closed panels in the page as `hidden="until-found"`, so the browser's
     * find in page can match their text and open them.
     * @defaultValue false
     */
    hiddenUntilFound?: boolean;
    /** Opens and closes items from anywhere. Create one with `createAccordionController()`. */
    controller?: AccordionController<T>;
} & PrimitiveOptions;
type ItemProps = {
    /** Identifies the item. The accordion's value lists the open items' values. Defaults to a generated id. */
    value: string;
    /**
     * Stops the item from opening or closing. Its trigger stays focusable.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Runs before the item opens or closes, before the accordion's `onValueChange`. `details.cancel()` stops it. */
    onOpenChange?: (open: boolean, details: ChangeDetails<AccordionValueChangeReason>) => void;
    /** Runs once the item's panel has finished opening or closing, after any animation. */
    onOpenChangeComplete?: (open: boolean) => void;
};
type HeaderProps = {
    /** @internal The value of the item the header belongs to. Parts read it from the item. */
    value?: string;
};
type TriggerProps = {
    /** @internal The value of the item the trigger belongs to. Parts read it from the item. */
    value?: string;
    /**
     * Stops this trigger from opening or closing the item. It stays focusable.
     * @defaultValue false
     */
    disabled?: boolean;
};
type PanelProps = {
    /** @internal The value of the item the panel belongs to. Parts read it from the item. */
    value?: string;
    /** Whether the panel stays in the page, hidden, while closed. Overrides the accordion's. */
    keepMounted?: boolean;
    /** Whether the panel stays findable with `hidden="until-found"` while closed. Overrides the accordion's. */
    hiddenUntilFound?: boolean;
};
/**
 * The props the `item` slot of `accordion` takes.
 * @stable
 */
type AccordionItemProps<T extends string = string> = Omit<ItemProps, "value"> & {
    /** Identifies the item. The accordion's value lists the open items' values. Defaults to a generated id. */
    value?: T;
};
/**
 * The props the `header` slot of `accordion` takes.
 * @stable
 */
type AccordionHeaderProps = Omit<HeaderProps, "value">;
/**
 * The props the `trigger` slot of `accordion` takes.
 * @stable
 */
type AccordionTriggerProps = Omit<TriggerProps, "value">;
/**
 * The props the `panel` slot of `accordion` takes.
 * @stable
 */
type AccordionPanelProps = Omit<PanelProps, "value">;
/**
 * The state the `root` slot of `accordion` hands `render` functions and
 * state-based class names.
 * @stable
 */
type AccordionState<T extends string = string> = {
    /** The open items' values. */
    value: T[];
    /** Whether the whole accordion is disabled, by its `disabled` option or a disabled fieldset around it. */
    disabled: boolean;
    /** Whether several items can be open at once. */
    multiple: boolean;
};
/**
 * The state the `item` slot of `accordion` hands `render` functions and
 * state-based class names.
 * @stable
 */
type AccordionItemState = {
    /** Whether the accordion's `value` holds this item's value. */
    open: boolean;
    /** Whether the item can't open or close. */
    disabled: boolean;
    /** The item's position among the accordion's items, from 0. -1 until it's in the page. */
    index: number;
};
/**
 * The state the `header` slot of `accordion` hands `render` functions and
 * state-based class names.
 * @stable
 */
type AccordionHeaderState = AccordionItemState;
/**
 * The state the `trigger` slot of `accordion` hands `render` functions and
 * state-based class names.
 * @stable
 */
type AccordionTriggerState = AccordionItemState;
/**
 * The state the `panel` slot of `accordion` hands `render` functions and
 * state-based class names.
 * @stable
 */
type AccordionPanelState = AccordionItemState;
type AccordionStore = {
    value: string[];
    multiple: boolean;
    collapsible: boolean;
    disabled: boolean;
    formDisabled: boolean;
    keepMounted: boolean;
    hiddenUntilFound: boolean;
    exiting: string[];
    panels: string[];
    items: string[];
};
type Cause = AccordionChangeOptions;
/**
 * `accordion`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface AccordionApi extends ReturnType<typeof accordionApiBody> {
}
declare function accordionApiBody(context: PrimitiveContext<AccordionOptions, AccordionStore, string>): {
    id: string;
    options: () => AccordionOptions<string>;
    getValue: () => string[];
    setValue: (value: string[], { reason: why, event }?: Cause) => boolean;
    isOpen: (key: string) => boolean;
    open: (value: string, cause?: Cause) => boolean;
    close: (value: string, cause?: Cause) => boolean;
    toggle: (value: string, cause?: Cause) => boolean;
    openAll(cause?: Cause): boolean;
    closeAll(cause?: Cause): boolean;
    focus(value?: string): void;
    internal: {
        itemDisabled: (key: string) => boolean;
        syncItems: () => void;
        triggerElement: (value: string) => HTMLElement | undefined;
        opening: (key: string) => "animate" | "instant" | "mount";
        settled(key: string, open: boolean): void;
        registerItem(key: string, el: Element): () => void;
        insideItem(node: Node | null, root: Element): boolean;
        registerPanel(key: string): () => void;
        finishExit(key: string): void;
    };
};
declare const accordionPrimitive: ((initialOptions: {
    /** The open items' values. Pass it to control the accordion. */
    value?: string[] | undefined;
    /**
     * The items open at first, when uncontrolled.
     * @defaultValue []
     */
    defaultValue?: string[] | undefined;
    /** Runs when items want to open or close. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: ((value: string[], details: ChangeDetails<AccordionValueChangeReason>) => void) | undefined;
    /**
     * Whether several items can be open at once. Otherwise opening one closes the others.
     * @defaultValue false
     */
    multiple?: boolean;
    /**
     * Whether the open item can close when only one may be open. With `false`,
     * one item always stays open and its trigger reports it can't be pressed.
     * @defaultValue true
     */
    collapsible?: boolean;
    /**
     * Stops every item from opening or closing. Triggers stay focusable.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Whether closed panels stay in the page, hidden.
     * @defaultValue false
     */
    keepMounted?: boolean;
    /**
     * Keeps closed panels in the page as `hidden="until-found"`, so the browser's
     * find in page can match their text and open them.
     * @defaultValue false
     */
    hiddenUntilFound?: boolean;
    /** Opens and closes items from anywhere. Create one with `createAccordionController()`. */
    controller?: {
        /** The open items' values. */
        getValue: () => string[];
        /** Sets the open items. Only the first counts unless `multiple` is set. Returns false when canceled. */
        setValue: (value: string[], options?: AccordionChangeOptions) => boolean;
        /** Whether an item is open. */
        isOpen: (value: string) => boolean;
        /** Opens an item. With one item open at a time, closes the others. */
        open: (value: string, options?: AccordionChangeOptions) => boolean;
        /** Closes an item, unless it's the one item that must stay open. */
        close: (value: string, options?: AccordionChangeOptions) => boolean;
        /** Opens a closed item, or closes an open one. */
        toggle: (value: string, options?: AccordionChangeOptions) => boolean;
        /** Opens every enabled item. Only when `multiple` is set. */
        openAll: (options?: AccordionChangeOptions) => boolean;
        /** Closes every item that may close. */
        closeAll: (options?: AccordionChangeOptions) => boolean;
        /** Moves focus to an item's trigger, or the first trigger. */
        focus: (value?: string | undefined) => void;
    } | undefined;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: AccordionOptions<string>;
        state: AccordionStore;
        api: AccordionApi;
        slots: {
            root: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, import("../../index.js").BaseSlotProps, NoInfer<AccordionState<string>>>;
            item: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
            header: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<HeaderProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
            trigger: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
            panel: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<PanelProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        };
    };
    name: string;
    id: string;
    get: () => AccordionStore;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: AccordionApi;
    part: <S extends "header" | "root" | "item" | "trigger" | "panel">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, import("../../index.js").BaseSlotProps, NoInfer<AccordionState<string>>>;
        item: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        header: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<HeaderProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        trigger: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        panel: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<PanelProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<AccordionStore, AccordionApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, import("../../index.js").BaseSlotProps, NoInfer<AccordionState<string>>>;
        item: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        header: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<HeaderProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        trigger: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        panel: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<PanelProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<AccordionApi>) => void;
    preview(next: {
        /** The open items' values. Pass it to control the accordion. */
        value?: string[] | undefined;
        /**
         * The items open at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when items want to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<AccordionValueChangeReason>) => void) | undefined;
        /**
         * Whether several items can be open at once. Otherwise opening one closes the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the open item can close when only one may be open. With `false`,
         * one item always stays open and its trigger reports it can't be pressed.
         * @defaultValue true
         */
        collapsible?: boolean;
        /**
         * Stops every item from opening or closing. Triggers stay focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether closed panels stay in the page, hidden.
         * @defaultValue false
         */
        keepMounted?: boolean;
        /**
         * Keeps closed panels in the page as `hidden="until-found"`, so the browser's
         * find in page can match their text and open them.
         * @defaultValue false
         */
        hiddenUntilFound?: boolean;
        /** Opens and closes items from anywhere. Create one with `createAccordionController()`. */
        controller?: {
            /** The open items' values. */
            getValue: () => string[];
            /** Sets the open items. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: AccordionChangeOptions) => boolean;
            /** Whether an item is open. */
            isOpen: (value: string) => boolean;
            /** Opens an item. With one item open at a time, closes the others. */
            open: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Closes an item, unless it's the one item that must stay open. */
            close: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens a closed item, or closes an open one. */
            toggle: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens every enabled item. Only when `multiple` is set. */
            openAll: (options?: AccordionChangeOptions) => boolean;
            /** Closes every item that may close. */
            closeAll: (options?: AccordionChangeOptions) => boolean;
            /** Moves focus to an item's trigger, or the first trigger. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): AccordionStore | undefined;
    readonly derives: boolean;
    view<T>(state: AccordionStore, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The open items' values. Pass it to control the accordion. */
        value?: string[] | undefined;
        /**
         * The items open at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when items want to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<AccordionValueChangeReason>) => void) | undefined;
        /**
         * Whether several items can be open at once. Otherwise opening one closes the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the open item can close when only one may be open. With `false`,
         * one item always stays open and its trigger reports it can't be pressed.
         * @defaultValue true
         */
        collapsible?: boolean;
        /**
         * Stops every item from opening or closing. Triggers stay focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether closed panels stay in the page, hidden.
         * @defaultValue false
         */
        keepMounted?: boolean;
        /**
         * Keeps closed panels in the page as `hidden="until-found"`, so the browser's
         * find in page can match their text and open them.
         * @defaultValue false
         */
        hiddenUntilFound?: boolean;
        /** Opens and closes items from anywhere. Create one with `createAccordionController()`. */
        controller?: {
            /** The open items' values. */
            getValue: () => string[];
            /** Sets the open items. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: AccordionChangeOptions) => boolean;
            /** Whether an item is open. */
            isOpen: (value: string) => boolean;
            /** Opens an item. With one item open at a time, closes the others. */
            open: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Closes an item, unless it's the one item that must stay open. */
            close: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens a closed item, or closes an open one. */
            toggle: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens every enabled item. Only when `multiple` is set. */
            openAll: (options?: AccordionChangeOptions) => boolean;
            /** Closes every item that may close. */
            closeAll: (options?: AccordionChangeOptions) => boolean;
            /** Moves focus to an item's trigger, or the first trigger. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** The open items' values. Pass it to control the accordion. */
        value?: string[] | undefined;
        /**
         * The items open at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when items want to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<AccordionValueChangeReason>) => void) | undefined;
        /**
         * Whether several items can be open at once. Otherwise opening one closes the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the open item can close when only one may be open. With `false`,
         * one item always stays open and its trigger reports it can't be pressed.
         * @defaultValue true
         */
        collapsible?: boolean;
        /**
         * Stops every item from opening or closing. Triggers stay focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether closed panels stay in the page, hidden.
         * @defaultValue false
         */
        keepMounted?: boolean;
        /**
         * Keeps closed panels in the page as `hidden="until-found"`, so the browser's
         * find in page can match their text and open them.
         * @defaultValue false
         */
        hiddenUntilFound?: boolean;
        /** Opens and closes items from anywhere. Create one with `createAccordionController()`. */
        controller?: {
            /** The open items' values. */
            getValue: () => string[];
            /** Sets the open items. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: AccordionChangeOptions) => boolean;
            /** Whether an item is open. */
            isOpen: (value: string) => boolean;
            /** Opens an item. With one item open at a time, closes the others. */
            open: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Closes an item, unless it's the one item that must stay open. */
            close: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens a closed item, or closes an open one. */
            toggle: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens every enabled item. Only when `multiple` is set. */
            openAll: (options?: AccordionChangeOptions) => boolean;
            /** Closes every item that may close. */
            closeAll: (options?: AccordionChangeOptions) => boolean;
            /** Moves focus to an item's trigger, or the first trigger. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }) => AccordionStore;
    follow(current: () => {
        /** The open items' values. Pass it to control the accordion. */
        value?: string[] | undefined;
        /**
         * The items open at first, when uncontrolled.
         * @defaultValue []
         */
        defaultValue?: string[] | undefined;
        /** Runs when items want to open or close. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: string[], details: ChangeDetails<AccordionValueChangeReason>) => void) | undefined;
        /**
         * Whether several items can be open at once. Otherwise opening one closes the others.
         * @defaultValue false
         */
        multiple?: boolean;
        /**
         * Whether the open item can close when only one may be open. With `false`,
         * one item always stays open and its trigger reports it can't be pressed.
         * @defaultValue true
         */
        collapsible?: boolean;
        /**
         * Stops every item from opening or closing. Triggers stay focusable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * Whether closed panels stay in the page, hidden.
         * @defaultValue false
         */
        keepMounted?: boolean;
        /**
         * Keeps closed panels in the page as `hidden="until-found"`, so the browser's
         * find in page can match their text and open them.
         * @defaultValue false
         */
        hiddenUntilFound?: boolean;
        /** Opens and closes items from anywhere. Create one with `createAccordionController()`. */
        controller?: {
            /** The open items' values. */
            getValue: () => string[];
            /** Sets the open items. Only the first counts unless `multiple` is set. Returns false when canceled. */
            setValue: (value: string[], options?: AccordionChangeOptions) => boolean;
            /** Whether an item is open. */
            isOpen: (value: string) => boolean;
            /** Opens an item. With one item open at a time, closes the others. */
            open: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Closes an item, unless it's the one item that must stay open. */
            close: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens a closed item, or closes an open one. */
            toggle: (value: string, options?: AccordionChangeOptions) => boolean;
            /** Opens every enabled item. Only when `multiple` is set. */
            openAll: (options?: AccordionChangeOptions) => boolean;
            /** Closes every item that may close. */
            closeAll: (options?: AccordionChangeOptions) => boolean;
            /** Moves focus to an item's trigger, or the first trigger. */
            focus: (value?: string | undefined) => void;
        } | undefined;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: AccordionStore, before?: AccordionOptions<string> | undefined) => Partial<AccordionStore> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, import("../../index.js").BaseSlotProps, NoInfer<AccordionState<string>>>;
        item: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        header: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<HeaderProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        trigger: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<TriggerProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
        panel: import("../../index.js").SlotDefinition<AccordionStore, AccordionApi, NoInfer<PanelProps> & import("../../index.js").BaseSlotProps, NoInfer<AccordionItemState>>;
    };
};
/**
 * The type of `accordion`.
 * @stable
 */
interface AccordionPrimitive extends WithGeneric<typeof accordionPrimitive, AccordionGeneric> {
}
/**
 * The accordion primitive, with the slots `root`, `item`, `header`, `trigger`,
 * `panel`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const accordion: AccordionPrimitive;
export { accordion, type AccordionApi, type AccordionChangeOptions, type AccordionController, type AccordionHeaderProps, type AccordionHeaderState, type AccordionItemProps, type AccordionItemState, type AccordionOptions, type AccordionPanelProps, type AccordionPanelState, type AccordionPrimitive, type AccordionState, type AccordionTriggerProps, type AccordionTriggerState, type AccordionValueChangeReason, createAccordionController, };
