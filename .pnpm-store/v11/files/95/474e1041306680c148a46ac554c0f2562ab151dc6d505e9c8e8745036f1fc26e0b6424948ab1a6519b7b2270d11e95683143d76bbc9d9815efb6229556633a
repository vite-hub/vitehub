import type { ItemsOf } from "../../foundation/lists/listbox-value.js";
import { type ItemIconProps, type ItemIconState } from "../../foundation/lists/item-icon.js";
import { type ListData, type ListHighlightDetails } from "../../foundation/lists/listbox.js";
import type { ListboxGeneric } from "./listbox-root-generic.js";
import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { PrimitiveOptions, WithGeneric } from "../../foundation/kernel/primitive-types.js";
/**
 * Why a listbox's value wants to change.
 * @stable
 */
type ListboxValueChangeReason = "item-press" | "list-navigation" | "reset" | "restore" | "imperative";
/**
 * The value of a listbox: one item's value or `null`, or a list with `multiple`.
 * @stable
 */
type ListboxValue<T = string, Multiple extends boolean | undefined = false> = Multiple extends true ? T[] : T | null;
/**
 * Options for every write method on a listbox controller.
 * @stable
 */
type ListboxChangeOptions = ChangeOptions<ListboxValueChangeReason>;
/**
 * Reads and sets a listbox from outside it, like a reset button or a test. Pass it as the `controller` option.
 * @stable
 */
declare function createListboxController<T = string, Multiple extends boolean | undefined = false>(): {
    /** The selected value. */
    getValue: () => ListboxValue<T, Multiple>;
    /**
     * Selects a value, as a user would. A disabled or read-only listbox ignores it.
     * Returns false when the change was canceled or nothing changed.
     */
    setValue: (value: ListboxValue<T, Multiple>, options?: ListboxChangeOptions) => boolean;
    /**
     * Selects nothing: `null`, or an empty list with `multiple`.
     * Returns false when the change was canceled or nothing changed.
     */
    clear: (options?: ListboxChangeOptions) => boolean;
    /**
     * Selects every enabled item, with `multiple`.
     * Returns false when the change was canceled or nothing changed.
     */
    selectAll: (options?: ListboxChangeOptions) => boolean;
    /** The value of the highlighted option, or null when none is, like while focus is outside the list. */
    getHighlighted: () => T | null;
    /**
     * Highlights the option with this value, scrolled into view, or none with null. While focus is
     * outside the list, the option takes the tab stop instead, so focus lands on it next.
     * Returns false when no enabled option has the value.
     */
    highlight: (value: T | null) => boolean;
    /** Moves focus into the list, onto the option that holds its tab stop. */
    focus: () => void;
};
/**
 * A controller from `createListboxController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type ListboxController<T = string, Multiple extends boolean | undefined = false> = ReturnType<typeof createListboxController<T, Multiple>>;
/**
 * The options `listbox` takes. A component takes them as props on its root.
 * `multiple` picks the shape of the value, and `Multiple` true requires it.
 * @stable
 */
type ListboxOptions<T = string, Multiple extends boolean | undefined = false> = ListboxSharedOptions<T> & (ListboxMultipleOptions<T, Multiple> | ListboxSingleOptions<T, Multiple> | ListboxEitherOptions<T, Multiple>);
/** The value options of a listbox that selects one item. `Multiple` true or `boolean` rules them out. */
type ListboxSingleOptions<T, Multiple> = {
    /**
     * Whether several items can be selected. The value is then a list, Shift selects ranges, and Ctrl or ⌘ with A selects every item.
     * @defaultValue false
     */
    multiple?: false;
    /** The selected value. Pass it to control the listbox. `null` selects nothing. */
    value?: T | ItemsOf<T> | null;
    /** The value selected at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: T | ItemsOf<T> | null;
    /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: NoInfer<T> | null, details: ChangeDetails<ListboxValueChangeReason>) => void;
} & (boolean extends Multiple ? never : [Multiple] extends [true] ? never : unknown);
/** The value options of a listbox that selects several items. `Multiple` `boolean` rules them out. */
type ListboxMultipleOptions<T, Multiple> = {
    /** Whether several items can be selected. The value is then a list, Shift selects ranges, and Ctrl or ⌘ with A selects every item. */
    multiple: true;
    /** The selected values. Pass it to control the listbox. */
    value?: T[];
    /** The values selected at first, when uncontrolled. A form reset returns to them. */
    defaultValue?: T[];
    /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: T[], details: ChangeDetails<ListboxValueChangeReason>) => void;
} & (boolean extends Multiple ? never : unknown);
/** The value options of a listbox whose `multiple` is known only at run time. */
type ListboxEitherOptions<T, Multiple> = {
    /**
     * Whether several items can be selected.
     * @defaultValue false
     */
    multiple?: boolean;
    /** The selected value, or values with `multiple`. Pass it to control the listbox. */
    value?: T | T[] | null;
    /** The value or values selected at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: T | T[] | null;
    /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: (value: NoInfer<T> | NoInfer<T>[] | null, details: ChangeDetails<ListboxValueChangeReason>) => void;
} & (boolean extends Multiple ? unknown : never);
/**
 * The options of a listbox that don't depend on `multiple`.
 * @stable
 */
type ListboxSharedOptions<T = string> = {
    /**
     * Whether the selection follows focus. `"automatic"`: arrow keys, Home, End and typing select the option they move to, and with `multiple` a press replaces the selection while Ctrl or ⌘ adds to it, like a native multiple select. `"manual"`: keys only move focus, and Space, Enter or a press selects, or toggles with `multiple`.
     * @defaultValue "automatic", or "manual" with `multiple`
     */
    activation?: "automatic" | "manual";
    /**
     * Whether pressing the selected item of a single listbox unselects it, so nothing is selected.
     * @defaultValue false
     */
    deselectable?: boolean;
    /**
     * Which arrow keys move between items. Horizontal lists use Left and Right, swapped in right-to-left text.
     * @defaultValue "vertical"
     */
    orientation?: "horizontal" | "vertical";
    /**
     * Whether arrow keys wrap from the last item to the first. Shift with an arrow never wraps.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Keeps focus on the list itself, which points at the highlighted option with `aria-activedescendant`, instead of moving focus onto the options.
     * @defaultValue false
     */
    virtualFocus?: boolean;
    /**
     * Whether the list scrolls the option keys move to into view, and the selected option when it first shows. Turn it off when something else scrolls the list, like `bindScrollPicker`.
     * @defaultValue true
     */
    keepInView?: boolean;
    /** The items as data. Renders them for you, and lets typing find items a virtualized list hasn't rendered. */
    items?: ListData<T>;
    /** The string an item's value submits as and is identified by, for object values. Strings pass through, and objects use their `value` or `id`. */
    itemToValue?: (value: T) => string;
    /** Whether an item's value is the selected value, for object values that aren't the same object. */
    isItemEqualToValue?: (itemValue: T, value: T) => boolean;
    /** Runs when focus moves to another item, with its index among the items, so a virtualized list can scroll to it. */
    onHighlight?: (value: T | null, details: ListHighlightDetails) => void;
    /** Disables the listbox like a native control: its items can't be focused or chosen, and the value isn't submitted. */
    disabled?: boolean;
    /** Keeps the listbox focusable and its value submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission until a value is selected, with the browser's own message. */
    required?: boolean;
    /** The name the value submits under. Without one, the listbox submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the listbox isn't inside that form. */
    form?: string;
    /** Reads and sets the listbox from anywhere. Create one with `createListboxController()`. */
    controller?: ListboxController<any, any>;
} & PrimitiveOptions;
/**
 * Props of an item, in every framework.
 * @stable
 */
type ListboxItemProps<T = string> = {
    /** What the value becomes when the item is chosen. A string, or any value with `itemToValue`. */
    value: T;
    /** The text typing finds, when the content isn't plain text. Not the accessible name: use `aria-label` for that. */
    label?: string;
    /** Keeps the item from being chosen. Arrow keys, typing and ranges skip it. Sets `data-disabled` and `aria-disabled`. */
    disabled?: boolean;
    /** The item's position among all items, for virtualized lists that render only some. Sets `aria-posinset` and `aria-setsize`. */
    index?: number;
};
/**
 * Props of the check inside an item, in every framework.
 * @stable
 */
type ListboxItemIndicatorProps = {
    /**
     * Whether the indicator stays in the page while its item isn't selected, so it can be styled or animated in both states.
     * @defaultValue false
     */
    keepMounted?: boolean;
};
/**
 * The state the `root` slot of `listbox` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ListboxState = {
    /**
     * Whether several items can be selected.
     * @defaultValue false
     */
    multiple?: boolean;
    /** Which arrow keys move between items. */
    orientation: "horizontal" | "vertical";
    /** Whether the listbox is disabled, by itself, a Field or a `<fieldset>`. */
    disabled: boolean;
    /** Whether the listbox keeps its value but refuses changes, from its `readOnly` option. A form reset still restores it. */
    readOnly: boolean;
    /** Whether a value is required. */
    required: boolean;
    /** The data items, for rendering a virtualized list yourself. Empty without `items`. */
    items: ListData<unknown>;
};
/**
 * The state the `item` slot of `listbox` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ListboxItemState = {
    /** Whether the item has focus. */
    highlighted: boolean;
    /** Whether its value is in the listbox's value, compared with `isItemEqualToValue` when you pass one. */
    selected: boolean;
    /** Whether the item can't be chosen, by itself or a disabled listbox. */
    disabled: boolean;
};
/**
 * The state the `item-indicator` slot of `listbox` hands `render` functions
 * and state-based class names.
 * @stable
 */
type ListboxItemIndicatorState = {
    /** Whether its item is selected. While false, the indicator isn't shown unless `keepMounted` is set. */
    selected: boolean;
};
/**
 * The props the `item-icon` slot of `listbox` takes.
 * @stable
 */
type ListboxItemIconProps = ItemIconProps;
/**
 * The state the `item-icon` slot of `listbox` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ListboxItemIconState = ItemIconState;
declare const listboxPrimitive: ((initialOptions: {
    /**
     * Whether the selection follows focus. `"automatic"`: arrow keys, Home, End and typing select the option they move to, and with `multiple` a press replaces the selection while Ctrl or ⌘ adds to it, like a native multiple select. `"manual"`: keys only move focus, and Space, Enter or a press selects, or toggles with `multiple`.
     * @defaultValue "automatic", or "manual" with `multiple`
     */
    activation?: "automatic" | "manual";
    /**
     * Whether pressing the selected item of a single listbox unselects it, so nothing is selected.
     * @defaultValue false
     */
    deselectable?: boolean;
    /**
     * Which arrow keys move between items. Horizontal lists use Left and Right, swapped in right-to-left text.
     * @defaultValue "vertical"
     */
    orientation?: "horizontal" | "vertical";
    /**
     * Whether arrow keys wrap from the last item to the first. Shift with an arrow never wraps.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Keeps focus on the list itself, which points at the highlighted option with `aria-activedescendant`, instead of moving focus onto the options.
     * @defaultValue false
     */
    virtualFocus?: boolean;
    /**
     * Whether the list scrolls the option keys move to into view, and the selected option when it first shows. Turn it off when something else scrolls the list, like `bindScrollPicker`.
     * @defaultValue true
     */
    keepInView?: boolean;
    /** The items as data. Renders them for you, and lets typing find items a virtualized list hasn't rendered. */
    items?: ListData<any> | undefined;
    /** The string an item's value submits as and is identified by, for object values. Strings pass through, and objects use their `value` or `id`. */
    itemToValue?: ((value: any) => string) | undefined;
    /** Whether an item's value is the selected value, for object values that aren't the same object. */
    isItemEqualToValue?: ((itemValue: any, value: any) => boolean) | undefined;
    /** Runs when focus moves to another item, with its index among the items, so a virtualized list can scroll to it. */
    onHighlight?: ((value: any, details: ListHighlightDetails) => void) | undefined;
    /** Disables the listbox like a native control: its items can't be focused or chosen, and the value isn't submitted. */
    disabled?: boolean;
    /** Keeps the listbox focusable and its value submitted, but stops changes. */
    readOnly?: boolean;
    /** Blocks form submission until a value is selected, with the browser's own message. */
    required?: boolean;
    /** The name the value submits under. Without one, the listbox submits nothing. */
    name?: string;
    /** The id of a form to belong to, when the listbox isn't inside that form. */
    form?: string;
    /** Reads and sets the listbox from anywhere. Create one with `createListboxController()`. */
    controller?: ListboxController<any, any>;
} & PrimitiveOptions & {
    /**
     * Whether several items can be selected.
     * @defaultValue false
     */
    multiple?: boolean;
    /** The selected value, or values with `multiple`. Pass it to control the listbox. */
    value?: any;
    /** The value or values selected at first, when uncontrolled. A form reset returns to it. */
    defaultValue?: any;
    /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
    onValueChange?: ((value: any, details: ChangeDetails<ListboxValueChangeReason>) => void) | undefined;
} & {
    id: string;
}) => {
    types: {
        options: ListboxOptions<any, any>;
        state: import("./listbox-root-api.js").ListboxStore;
        api: import("./listbox-root-api.js").ListboxApi;
        slots: {
            root: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, NoInfer<ListboxState>>;
            item: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemProps<unknown> & {
                group?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemState>>;
            "item-indicator": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemIndicatorProps & {
                item?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemIndicatorState>>;
            "item-icon": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ItemIconProps & {
                item?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<{
                mirror: boolean;
            }>>;
            group: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
            "group-label": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
                group?: string;
            }> & import("../../index.js").BaseSlotProps, {}>;
            separator: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
            "form-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
            "value-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
                value: string;
            }> & import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => import("./listbox-root-api.js").ListboxStore;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: import("./listbox-root-api.js").ListboxApi;
    part: <S extends "group" | "separator" | "root" | "item" | "item-icon" | "group-label" | "form-input" | "value-input" | "item-indicator">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, NoInfer<ListboxState>>;
        item: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemProps<unknown> & {
            group?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemState>>;
        "item-indicator": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemIndicatorProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemIndicatorState>>;
        "item-icon": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ItemIconProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            mirror: boolean;
        }>>;
        group: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "group-label": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
            group?: string;
        }> & import("../../index.js").BaseSlotProps, {}>;
        separator: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "form-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "value-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
            value: string;
        }> & import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, NoInfer<ListboxState>>;
        item: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemProps<unknown> & {
            group?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemState>>;
        "item-indicator": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemIndicatorProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemIndicatorState>>;
        "item-icon": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ItemIconProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            mirror: boolean;
        }>>;
        group: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "group-label": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
            group?: string;
        }> & import("../../index.js").BaseSlotProps, {}>;
        separator: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "form-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "value-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
            value: string;
        }> & import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<import("./listbox-root-api.js").ListboxApi>) => void;
    preview(next: {
        /**
         * Whether the selection follows focus. `"automatic"`: arrow keys, Home, End and typing select the option they move to, and with `multiple` a press replaces the selection while Ctrl or ⌘ adds to it, like a native multiple select. `"manual"`: keys only move focus, and Space, Enter or a press selects, or toggles with `multiple`.
         * @defaultValue "automatic", or "manual" with `multiple`
         */
        activation?: "automatic" | "manual";
        /**
         * Whether pressing the selected item of a single listbox unselects it, so nothing is selected.
         * @defaultValue false
         */
        deselectable?: boolean;
        /**
         * Which arrow keys move between items. Horizontal lists use Left and Right, swapped in right-to-left text.
         * @defaultValue "vertical"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Whether arrow keys wrap from the last item to the first. Shift with an arrow never wraps.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Keeps focus on the list itself, which points at the highlighted option with `aria-activedescendant`, instead of moving focus onto the options.
         * @defaultValue false
         */
        virtualFocus?: boolean;
        /**
         * Whether the list scrolls the option keys move to into view, and the selected option when it first shows. Turn it off when something else scrolls the list, like `bindScrollPicker`.
         * @defaultValue true
         */
        keepInView?: boolean;
        /** The items as data. Renders them for you, and lets typing find items a virtualized list hasn't rendered. */
        items?: ListData<any> | undefined;
        /** The string an item's value submits as and is identified by, for object values. Strings pass through, and objects use their `value` or `id`. */
        itemToValue?: ((value: any) => string) | undefined;
        /** Whether an item's value is the selected value, for object values that aren't the same object. */
        isItemEqualToValue?: ((itemValue: any, value: any) => boolean) | undefined;
        /** Runs when focus moves to another item, with its index among the items, so a virtualized list can scroll to it. */
        onHighlight?: ((value: any, details: ListHighlightDetails) => void) | undefined;
        /** Disables the listbox like a native control: its items can't be focused or chosen, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the listbox focusable and its value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until a value is selected, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the listbox submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the listbox isn't inside that form. */
        form?: string;
        /** Reads and sets the listbox from anywhere. Create one with `createListboxController()`. */
        controller?: ListboxController<any, any>;
    } & PrimitiveOptions & {
        /**
         * Whether several items can be selected.
         * @defaultValue false
         */
        multiple?: boolean;
        /** The selected value, or values with `multiple`. Pass it to control the listbox. */
        value?: any;
        /** The value or values selected at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: any;
        /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: any, details: ChangeDetails<ListboxValueChangeReason>) => void) | undefined;
    } & {
        id: string;
    }, rendering?: boolean): import("./listbox-root-api.js").ListboxStore | undefined;
    readonly derives: boolean;
    view<T>(state: import("./listbox-root-api.js").ListboxStore, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Whether the selection follows focus. `"automatic"`: arrow keys, Home, End and typing select the option they move to, and with `multiple` a press replaces the selection while Ctrl or ⌘ adds to it, like a native multiple select. `"manual"`: keys only move focus, and Space, Enter or a press selects, or toggles with `multiple`.
         * @defaultValue "automatic", or "manual" with `multiple`
         */
        activation?: "automatic" | "manual";
        /**
         * Whether pressing the selected item of a single listbox unselects it, so nothing is selected.
         * @defaultValue false
         */
        deselectable?: boolean;
        /**
         * Which arrow keys move between items. Horizontal lists use Left and Right, swapped in right-to-left text.
         * @defaultValue "vertical"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Whether arrow keys wrap from the last item to the first. Shift with an arrow never wraps.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Keeps focus on the list itself, which points at the highlighted option with `aria-activedescendant`, instead of moving focus onto the options.
         * @defaultValue false
         */
        virtualFocus?: boolean;
        /**
         * Whether the list scrolls the option keys move to into view, and the selected option when it first shows. Turn it off when something else scrolls the list, like `bindScrollPicker`.
         * @defaultValue true
         */
        keepInView?: boolean;
        /** The items as data. Renders them for you, and lets typing find items a virtualized list hasn't rendered. */
        items?: ListData<any> | undefined;
        /** The string an item's value submits as and is identified by, for object values. Strings pass through, and objects use their `value` or `id`. */
        itemToValue?: ((value: any) => string) | undefined;
        /** Whether an item's value is the selected value, for object values that aren't the same object. */
        isItemEqualToValue?: ((itemValue: any, value: any) => boolean) | undefined;
        /** Runs when focus moves to another item, with its index among the items, so a virtualized list can scroll to it. */
        onHighlight?: ((value: any, details: ListHighlightDetails) => void) | undefined;
        /** Disables the listbox like a native control: its items can't be focused or chosen, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the listbox focusable and its value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until a value is selected, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the listbox submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the listbox isn't inside that form. */
        form?: string;
        /** Reads and sets the listbox from anywhere. Create one with `createListboxController()`. */
        controller?: ListboxController<any, any>;
    } & PrimitiveOptions & {
        /**
         * Whether several items can be selected.
         * @defaultValue false
         */
        multiple?: boolean;
        /** The selected value, or values with `multiple`. Pass it to control the listbox. */
        value?: any;
        /** The value or values selected at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: any;
        /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: any, details: ChangeDetails<ListboxValueChangeReason>) => void) | undefined;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Whether the selection follows focus. `"automatic"`: arrow keys, Home, End and typing select the option they move to, and with `multiple` a press replaces the selection while Ctrl or ⌘ adds to it, like a native multiple select. `"manual"`: keys only move focus, and Space, Enter or a press selects, or toggles with `multiple`.
         * @defaultValue "automatic", or "manual" with `multiple`
         */
        activation?: "automatic" | "manual";
        /**
         * Whether pressing the selected item of a single listbox unselects it, so nothing is selected.
         * @defaultValue false
         */
        deselectable?: boolean;
        /**
         * Which arrow keys move between items. Horizontal lists use Left and Right, swapped in right-to-left text.
         * @defaultValue "vertical"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Whether arrow keys wrap from the last item to the first. Shift with an arrow never wraps.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Keeps focus on the list itself, which points at the highlighted option with `aria-activedescendant`, instead of moving focus onto the options.
         * @defaultValue false
         */
        virtualFocus?: boolean;
        /**
         * Whether the list scrolls the option keys move to into view, and the selected option when it first shows. Turn it off when something else scrolls the list, like `bindScrollPicker`.
         * @defaultValue true
         */
        keepInView?: boolean;
        /** The items as data. Renders them for you, and lets typing find items a virtualized list hasn't rendered. */
        items?: ListData<any> | undefined;
        /** The string an item's value submits as and is identified by, for object values. Strings pass through, and objects use their `value` or `id`. */
        itemToValue?: ((value: any) => string) | undefined;
        /** Whether an item's value is the selected value, for object values that aren't the same object. */
        isItemEqualToValue?: ((itemValue: any, value: any) => boolean) | undefined;
        /** Runs when focus moves to another item, with its index among the items, so a virtualized list can scroll to it. */
        onHighlight?: ((value: any, details: ListHighlightDetails) => void) | undefined;
        /** Disables the listbox like a native control: its items can't be focused or chosen, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the listbox focusable and its value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until a value is selected, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the listbox submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the listbox isn't inside that form. */
        form?: string;
        /** Reads and sets the listbox from anywhere. Create one with `createListboxController()`. */
        controller?: ListboxController<any, any>;
    } & PrimitiveOptions & {
        /**
         * Whether several items can be selected.
         * @defaultValue false
         */
        multiple?: boolean;
        /** The selected value, or values with `multiple`. Pass it to control the listbox. */
        value?: any;
        /** The value or values selected at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: any;
        /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: any, details: ChangeDetails<ListboxValueChangeReason>) => void) | undefined;
    } & {
        id: string;
    }) => import("./listbox-root-api.js").ListboxStore;
    follow(current: () => {
        /**
         * Whether the selection follows focus. `"automatic"`: arrow keys, Home, End and typing select the option they move to, and with `multiple` a press replaces the selection while Ctrl or ⌘ adds to it, like a native multiple select. `"manual"`: keys only move focus, and Space, Enter or a press selects, or toggles with `multiple`.
         * @defaultValue "automatic", or "manual" with `multiple`
         */
        activation?: "automatic" | "manual";
        /**
         * Whether pressing the selected item of a single listbox unselects it, so nothing is selected.
         * @defaultValue false
         */
        deselectable?: boolean;
        /**
         * Which arrow keys move between items. Horizontal lists use Left and Right, swapped in right-to-left text.
         * @defaultValue "vertical"
         */
        orientation?: "horizontal" | "vertical";
        /**
         * Whether arrow keys wrap from the last item to the first. Shift with an arrow never wraps.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Keeps focus on the list itself, which points at the highlighted option with `aria-activedescendant`, instead of moving focus onto the options.
         * @defaultValue false
         */
        virtualFocus?: boolean;
        /**
         * Whether the list scrolls the option keys move to into view, and the selected option when it first shows. Turn it off when something else scrolls the list, like `bindScrollPicker`.
         * @defaultValue true
         */
        keepInView?: boolean;
        /** The items as data. Renders them for you, and lets typing find items a virtualized list hasn't rendered. */
        items?: ListData<any> | undefined;
        /** The string an item's value submits as and is identified by, for object values. Strings pass through, and objects use their `value` or `id`. */
        itemToValue?: ((value: any) => string) | undefined;
        /** Whether an item's value is the selected value, for object values that aren't the same object. */
        isItemEqualToValue?: ((itemValue: any, value: any) => boolean) | undefined;
        /** Runs when focus moves to another item, with its index among the items, so a virtualized list can scroll to it. */
        onHighlight?: ((value: any, details: ListHighlightDetails) => void) | undefined;
        /** Disables the listbox like a native control: its items can't be focused or chosen, and the value isn't submitted. */
        disabled?: boolean;
        /** Keeps the listbox focusable and its value submitted, but stops changes. */
        readOnly?: boolean;
        /** Blocks form submission until a value is selected, with the browser's own message. */
        required?: boolean;
        /** The name the value submits under. Without one, the listbox submits nothing. */
        name?: string;
        /** The id of a form to belong to, when the listbox isn't inside that form. */
        form?: string;
        /** Reads and sets the listbox from anywhere. Create one with `createListboxController()`. */
        controller?: ListboxController<any, any>;
    } & PrimitiveOptions & {
        /**
         * Whether several items can be selected.
         * @defaultValue false
         */
        multiple?: boolean;
        /** The selected value, or values with `multiple`. Pass it to control the listbox. */
        value?: any;
        /** The value or values selected at first, when uncontrolled. A form reset returns to it. */
        defaultValue?: any;
        /** Runs when a user, a form reset or a controller wants to change the value. `details.reason` says why, and `details.cancel()` stops it. */
        onValueChange?: ((value: any, details: ChangeDetails<ListboxValueChangeReason>) => void) | undefined;
    } & {
        id: string;
    }): (state?: import("./listbox-root-api.js").ListboxStore, before?: ListboxOptions<any, any> | undefined) => Partial<import("./listbox-root-api.js").ListboxStore> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, NoInfer<ListboxState>>;
        item: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemProps<unknown> & {
            group?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemState>>;
        "item-indicator": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ListboxItemIndicatorProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<ListboxItemIndicatorState>>;
        "item-icon": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<ItemIconProps & {
            item?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            mirror: boolean;
        }>>;
        group: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "group-label": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
            group?: string;
        }> & import("../../index.js").BaseSlotProps, {}>;
        separator: import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "form-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, import("../../index.js").BaseSlotProps, {}>;
        "value-input": import("../../index.js").SlotDefinition<import("./listbox-root-api.js").ListboxStore, import("./listbox-root-api.js").ListboxApi, NoInfer<{
            value: string;
        }> & import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `listbox`.
 * @stable
 */
interface ListboxPrimitive extends WithGeneric<typeof listboxPrimitive, ListboxGeneric> {
}
/**
 * The listbox primitive, with the slots `root`, `item`, `item-indicator`,
 * `item-icon`, `group`, `group-label`, `separator`, `form-input`,
 * `value-input`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const listbox: ListboxPrimitive;
export { createListboxController, listbox, type ListboxChangeOptions, type ListboxController, type ListboxItemIconProps, type ListboxItemIconState, type ListboxItemIndicatorProps, type ListboxItemIndicatorState, type ListboxItemProps, type ListboxItemState, type ListboxOptions, type ListboxPrimitive, type ListboxSharedOptions, type ListboxState, type ListboxValue, type ListboxValueChangeReason, };
export type { ListData, ListGroup, ListHighlightDetails, ListItem, ListSeparator, } from "../../foundation/lists/listbox.js";
export type { ListboxApi } from "./listbox-root-api.js";
