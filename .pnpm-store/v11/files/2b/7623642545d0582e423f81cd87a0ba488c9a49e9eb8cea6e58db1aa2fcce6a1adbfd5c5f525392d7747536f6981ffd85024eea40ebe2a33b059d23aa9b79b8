import { type ButtonElement } from "../../foundation/platform/button.js";
import { type RovingScope } from "../../foundation/focus/roving-scope.js";
import type { Named, Part, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Focuses a toolbar from outside it, like the Alt+F10 shortcut editors give
 * their toolbars. Pass it as the `controller` option.
 * @stable
 */
declare function createToolbarController(): {
    /** Moves focus to the item that holds the toolbar's tab stop: the one focused last, or the first. */
    focus: () => void;
};
/**
 * A controller from `createToolbarController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type ToolbarController = ReturnType<typeof createToolbarController>;
/**
 * Which way the toolbar runs, which picks the arrow keys that move between its
 * items.
 * @stable
 */
type ToolbarOrientation = "horizontal" | "vertical";
/**
 * The options `toolbar` takes. A component takes them as props on its root.
 * @stable
 */
type ToolbarOptions = {
    /**
     * Which arrow keys move between items: left and right, or up and down.
     * @defaultValue "horizontal"
     */
    orientation?: ToolbarOrientation;
    /**
     * Whether arrow keys wrap from the last item to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Stops every item from being used. Items stay focusable with
     * `aria-disabled`, so the toolbar keeps its tab stop and stays discoverable.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Focuses the toolbar from anywhere. Create one with `createToolbarController()`. */
    controller?: ToolbarController;
} & PrimitiveOptions;
type ItemProps = {
    /**
     * Stops the item from being used. It stays focusable with `aria-disabled`,
     * so arrow keys still reach it and a tooltip can say why.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * Whether a disabled item stays reachable with arrow keys. Turn it off to
     * skip it, natively disabled.
     * @defaultValue true
     */
    focusableWhenDisabled?: boolean;
    /** @internal Whether the group the item sits in is disabled. Set by each framework. */
    groupDisabled?: boolean;
};
type GroupProps = {
    /**
     * Disables every item in the group. They stay focusable with `aria-disabled`.
     * @defaultValue false
     */
    disabled?: boolean;
};
/**
 * The props the `button` slot of `toolbar` takes.
 * @stable
 */
type ToolbarButtonProps = Omit<ItemProps, "groupDisabled">;
/**
 * The props the `input` slot of `toolbar` takes.
 * @stable
 */
type ToolbarInputProps = Omit<ItemProps, "groupDisabled">;
/**
 * The props the `group` slot of `toolbar` takes.
 * @stable
 */
type ToolbarGroupProps = GroupProps;
/**
 * The state the `root` slot of `toolbar` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ToolbarState = {
    /** The toolbar's `orientation` option: `"vertical"`, or `"horizontal"` for anything else. */
    orientation: ToolbarOrientation;
    /** Whether the whole toolbar is disabled, by its `disabled` option or a disabled fieldset around it. */
    disabled: boolean;
};
/**
 * The state the `button` slot of `toolbar` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ToolbarButtonState = {
    /** Whether the item is disabled, by itself, its group or the toolbar. */
    disabled: boolean;
    /** The toolbar's `orientation` option: `"vertical"`, or `"horizontal"` for anything else. */
    orientation: ToolbarOrientation;
};
/**
 * The state the `link` slot of `toolbar` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ToolbarLinkState = {
    /** Whether the link is disabled, by its group or the toolbar. */
    disabled: boolean;
    /** The toolbar's `orientation` option: `"vertical"`, or `"horizontal"` for anything else. */
    orientation: ToolbarOrientation;
};
/**
 * The state the `input` slot of `toolbar` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ToolbarInputState = ToolbarButtonState;
/**
 * The state the `group` slot of `toolbar` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ToolbarGroupState = {
    /** Whether the group is disabled, by itself or the toolbar. */
    disabled: boolean;
    /** The toolbar's `orientation` option: `"vertical"`, or `"horizontal"` for anything else. */
    orientation: ToolbarOrientation;
};
/**
 * The state the `separator` slot of `toolbar` hands `render` functions and
 * state-based class names.
 * @stable
 */
type ToolbarSeparatorState = {
    /** Which way the line runs: across the toolbar, so vertical in a horizontal toolbar. */
    orientation: ToolbarOrientation;
};
type State = {
    orientation: ToolbarOrientation;
    disabled: boolean;
    formDisabled: boolean;
    stop: string | null;
    elements: Record<string, ButtonElement>;
    bound: boolean;
};
declare function toolbarApiBody(context: PrimitiveContext<ToolbarOptions, State, string>): {
    focus: () => void;
    internal: {
        orientation: () => ToolbarOrientation;
        scope: RovingScope;
        scopeIn: (groupDisabled: boolean) => RovingScope;
        join: (part: Part, el: HTMLElement, keeps?: (event: KeyboardEvent) => boolean) => () => void;
        isStop: (key: string, enabled: boolean) => boolean;
        keydown: (event: KeyboardEvent) => void;
        setElement(key: string, el: HTMLElement): void;
    };
};
/**
 * `toolbar`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface ToolbarApi extends ReturnType<typeof toolbarApiBody> {
}
declare const toolbarPrimitive: ((initialOptions: {
    /**
     * Which arrow keys move between items: left and right, or up and down.
     * @defaultValue "horizontal"
     */
    orientation?: ToolbarOrientation;
    /**
     * Whether arrow keys wrap from the last item to the first.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Stops every item from being used. Items stay focusable with
     * `aria-disabled`, so the toolbar keeps its tab stop and stays discoverable.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Focuses the toolbar from anywhere. Create one with `createToolbarController()`. */
    controller?: ToolbarController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: ToolbarOptions;
        state: State;
        api: ToolbarApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarState>>;
            button: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
            link: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<Pick<ItemProps, "groupDisabled">> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarLinkState>>;
            input: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
            group: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<GroupProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarGroupState>>;
            separator: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarSeparatorState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: ToolbarApi;
    part: <S extends "button" | "group" | "link" | "separator" | "input" | "root">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarState>>;
        button: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
        link: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<Pick<ItemProps, "groupDisabled">> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarLinkState>>;
        input: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
        group: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<GroupProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarGroupState>>;
        separator: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarSeparatorState>>;
    }[S]>, rendering?: boolean) => Part<State, ToolbarApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarState>>;
        button: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
        link: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<Pick<ItemProps, "groupDisabled">> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarLinkState>>;
        input: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
        group: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<GroupProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarGroupState>>;
        separator: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarSeparatorState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<ToolbarApi>) => void;
    preview(next: {
        /**
         * Which arrow keys move between items: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToolbarOrientation;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every item from being used. Items stay focusable with
         * `aria-disabled`, so the toolbar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Focuses the toolbar from anywhere. Create one with `createToolbarController()`. */
        controller?: ToolbarController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Which arrow keys move between items: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToolbarOrientation;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every item from being used. Items stay focusable with
         * `aria-disabled`, so the toolbar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Focuses the toolbar from anywhere. Create one with `createToolbarController()`. */
        controller?: ToolbarController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Which arrow keys move between items: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToolbarOrientation;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every item from being used. Items stay focusable with
         * `aria-disabled`, so the toolbar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Focuses the toolbar from anywhere. Create one with `createToolbarController()`. */
        controller?: ToolbarController;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => {
        /**
         * Which arrow keys move between items: left and right, or up and down.
         * @defaultValue "horizontal"
         */
        orientation?: ToolbarOrientation;
        /**
         * Whether arrow keys wrap from the last item to the first.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every item from being used. Items stay focusable with
         * `aria-disabled`, so the toolbar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Focuses the toolbar from anywhere. Create one with `createToolbarController()`. */
        controller?: ToolbarController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: ToolbarOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarState>>;
        button: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
        link: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<Pick<ItemProps, "groupDisabled">> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarLinkState>>;
        input: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<ItemProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarButtonState>>;
        group: import("../../index.js").SlotDefinition<State, ToolbarApi, NoInfer<GroupProps> & import("../../index.js").BaseSlotProps, NoInfer<ToolbarGroupState>>;
        separator: import("../../index.js").SlotDefinition<State, ToolbarApi, import("../../index.js").BaseSlotProps, NoInfer<ToolbarSeparatorState>>;
    };
};
/**
 * The type of `toolbar`.
 * @stable
 */
interface ToolbarPrimitive extends Named<typeof toolbarPrimitive> {
}
/**
 * The toolbar primitive, with the slots `root`, `button`, `link`, `input`,
 * `group`, `separator`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const toolbar: ToolbarPrimitive;
export { createToolbarController, toolbar, type ToolbarApi, type ToolbarButtonProps, type ToolbarButtonState, type ToolbarController, type ToolbarGroupProps, type ToolbarGroupState, type ToolbarInputProps, type ToolbarInputState, type ToolbarLinkState, type ToolbarOptions, type ToolbarOrientation, type ToolbarPrimitive, type ToolbarState, type ToolbarSeparatorState, };
