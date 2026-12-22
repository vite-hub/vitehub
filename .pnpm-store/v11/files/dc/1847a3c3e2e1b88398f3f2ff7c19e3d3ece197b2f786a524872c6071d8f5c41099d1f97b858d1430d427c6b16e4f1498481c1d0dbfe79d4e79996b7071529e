import type { PopupOpener } from "../../foundation/popups/popup.js";
import type { MenuOpenChangeReason, MenuPayloadChangeReason } from "../menu/menu.js";
import type { ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveContext, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Opens, closes and focuses a menubar's menus from outside it, like the F10
 * shortcut desktop apps give their menubars. Pass it as the `controller` option.
 * @stable
 */
declare function createMenubarController(): {
    /** Moves focus to the trigger that holds the menubar's tab stop: the one used last, or the first. */
    focus: () => void;
    /** Whether one of its menus is open. */
    isOpen: () => boolean;
    /**
     * Closes the open menu, if any, and its submenus.
     * Returns false when the close was canceled or it was already closed.
     */
    close: (options?: ChangeOptions<MenuOpenChangeReason>) => boolean;
};
/**
 * A controller from `createMenubarController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type MenubarController = ReturnType<typeof createMenubarController>;
/**
 * Which way the menubar runs, which picks the arrow keys that move between its
 * menus.
 * @stable
 */
type MenubarOrientation = "horizontal" | "vertical";
/**
 * The options `menubar` takes. A component takes them as props on its root.
 * @stable
 */
type MenubarOptions = {
    /**
     * Which arrow keys move between menus: left and right, or up and down. A
     * vertical menubar opens its menus to the side.
     * @defaultValue "horizontal"
     */
    orientation?: MenubarOrientation;
    /**
     * Whether arrow keys wrap from the last menu to the first, between triggers
     * and between open menus.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Stops every menu from opening. Triggers stay focusable with
     * `aria-disabled`, so the menubar keeps its tab stop and stays discoverable.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * The `modal` setting of every menu in the menubar that doesn't set its own.
     * `"pointer"`: an outside press only closes the open menu. `true`: also locks
     * scroll, traps focus and makes the rest of the page inert, except the menubar.
     * `false`: outside presses reach what they hit.
     * @defaultValue "pointer"
     */
    modal?: boolean | "pointer";
    /** Opens, closes and focuses the menubar from anywhere. Create one with `createMenubarController()`. */
    controller?: MenubarController;
} & PrimitiveOptions;
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type MenubarState = {
    /** Which arrow keys move between menus, from the `orientation` option. A vertical menubar opens its menus to the side. */
    orientation: MenubarOrientation;
    /** Whether the whole menubar is disabled. */
    disabled: boolean;
    /** Whether one of its menus is open. */
    open: boolean;
    /** The modal setting its menus inherit. */
    modal: boolean | "pointer";
};
/**
 * What a menubar sees of each menu in it. Menus join from their trigger.
 * @stable
 */
type MenubarMember = {
    isOpen: () => boolean;
    disabled: () => boolean;
    open: (options: {
        focus: "first" | "last" | "popup";
        reason: MenuPayloadChangeReason;
        event?: Event;
        by?: PopupOpener;
    }) => void;
    close: (options: {
        reason: MenuOpenChangeReason;
        event?: Event;
        focus: boolean;
    }) => boolean;
};
type State = {
    orientation: MenubarOrientation;
    disabled: boolean;
    modal: boolean | "pointer";
    stop: string | null;
    open: string | null;
};
declare function menubarApiBody(context: PrimitiveContext<MenubarOptions, State, string>): {
    focus: () => void;
    isOpen: () => boolean;
    close: ({ reason, event, }?: ChangeOptions<MenuOpenChangeReason>) => boolean;
    internal: {
        orientation: () => MenubarOrientation;
        disabled: () => boolean;
        modal: () => boolean | "pointer";
        stop: () => string | null;
        subscribe: (listener: import("../../index.js").Listener) => () => void;
        element: () => HTMLElement | undefined;
        isStop: (key: string, enabled: boolean) => boolean;
        join(key: string, el: HTMLElement, member: MenubarMember): () => void;
        onTrigger: (target: Node) => boolean;
        opening: (key: string, event?: Event) => boolean;
        openChanged(key: string, open: boolean): void;
        menuArrow(key: string, by: 1 | -1, event: Event): "close" | "moved" | undefined;
        triggerKeydown(event: KeyboardEvent, key: string, el: HTMLElement, disabled: boolean): void | "first" | "last";
        hover(key: string, event: PointerEvent): void;
        hoverMove(key: string, event: PointerEvent): void;
        leave(key: string, event: PointerEvent, menu: HTMLElement | undefined): void;
        enterMenu: () => void;
    };
};
/**
 * `menubar`'s api, which its slots and controller call.
 * Adapters expose it as `api`.
 * @stable
 */
interface MenubarApi extends ReturnType<typeof menubarApiBody> {
}
declare const menubarPrimitive: ((initialOptions: {
    /**
     * Which arrow keys move between menus: left and right, or up and down. A
     * vertical menubar opens its menus to the side.
     * @defaultValue "horizontal"
     */
    orientation?: MenubarOrientation;
    /**
     * Whether arrow keys wrap from the last menu to the first, between triggers
     * and between open menus.
     * @defaultValue true
     */
    loop?: boolean;
    /**
     * Stops every menu from opening. Triggers stay focusable with
     * `aria-disabled`, so the menubar keeps its tab stop and stays discoverable.
     * @defaultValue false
     */
    disabled?: boolean;
    /**
     * The `modal` setting of every menu in the menubar that doesn't set its own.
     * `"pointer"`: an outside press only closes the open menu. `true`: also locks
     * scroll, traps focus and makes the rest of the page inert, except the menubar.
     * `false`: outside presses reach what they hit.
     * @defaultValue "pointer"
     */
    modal?: boolean | "pointer";
    /** Opens, closes and focuses the menubar from anywhere. Create one with `createMenubarController()`. */
    controller?: MenubarController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: MenubarOptions;
        state: State;
        api: MenubarApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, MenubarApi, import("../../index.js").BaseSlotProps, NoInfer<MenubarState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: MenubarApi;
    part: <S extends "root">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, MenubarApi, import("../../index.js").BaseSlotProps, NoInfer<MenubarState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, MenubarApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, MenubarApi, import("../../index.js").BaseSlotProps, NoInfer<MenubarState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<MenubarApi>) => void;
    preview(next: {
        /**
         * Which arrow keys move between menus: left and right, or up and down. A
         * vertical menubar opens its menus to the side.
         * @defaultValue "horizontal"
         */
        orientation?: MenubarOrientation;
        /**
         * Whether arrow keys wrap from the last menu to the first, between triggers
         * and between open menus.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every menu from opening. Triggers stay focusable with
         * `aria-disabled`, so the menubar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * The `modal` setting of every menu in the menubar that doesn't set its own.
         * `"pointer"`: an outside press only closes the open menu. `true`: also locks
         * scroll, traps focus and makes the rest of the page inert, except the menubar.
         * `false`: outside presses reach what they hit.
         * @defaultValue "pointer"
         */
        modal?: boolean | "pointer";
        /** Opens, closes and focuses the menubar from anywhere. Create one with `createMenubarController()`. */
        controller?: MenubarController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Which arrow keys move between menus: left and right, or up and down. A
         * vertical menubar opens its menus to the side.
         * @defaultValue "horizontal"
         */
        orientation?: MenubarOrientation;
        /**
         * Whether arrow keys wrap from the last menu to the first, between triggers
         * and between open menus.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every menu from opening. Triggers stay focusable with
         * `aria-disabled`, so the menubar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * The `modal` setting of every menu in the menubar that doesn't set its own.
         * `"pointer"`: an outside press only closes the open menu. `true`: also locks
         * scroll, traps focus and makes the rest of the page inert, except the menubar.
         * `false`: outside presses reach what they hit.
         * @defaultValue "pointer"
         */
        modal?: boolean | "pointer";
        /** Opens, closes and focuses the menubar from anywhere. Create one with `createMenubarController()`. */
        controller?: MenubarController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Which arrow keys move between menus: left and right, or up and down. A
         * vertical menubar opens its menus to the side.
         * @defaultValue "horizontal"
         */
        orientation?: MenubarOrientation;
        /**
         * Whether arrow keys wrap from the last menu to the first, between triggers
         * and between open menus.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every menu from opening. Triggers stay focusable with
         * `aria-disabled`, so the menubar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * The `modal` setting of every menu in the menubar that doesn't set its own.
         * `"pointer"`: an outside press only closes the open menu. `true`: also locks
         * scroll, traps focus and makes the rest of the page inert, except the menubar.
         * `false`: outside presses reach what they hit.
         * @defaultValue "pointer"
         */
        modal?: boolean | "pointer";
        /** Opens, closes and focuses the menubar from anywhere. Create one with `createMenubarController()`. */
        controller?: MenubarController;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => {
        /**
         * Which arrow keys move between menus: left and right, or up and down. A
         * vertical menubar opens its menus to the side.
         * @defaultValue "horizontal"
         */
        orientation?: MenubarOrientation;
        /**
         * Whether arrow keys wrap from the last menu to the first, between triggers
         * and between open menus.
         * @defaultValue true
         */
        loop?: boolean;
        /**
         * Stops every menu from opening. Triggers stay focusable with
         * `aria-disabled`, so the menubar keeps its tab stop and stays discoverable.
         * @defaultValue false
         */
        disabled?: boolean;
        /**
         * The `modal` setting of every menu in the menubar that doesn't set its own.
         * `"pointer"`: an outside press only closes the open menu. `true`: also locks
         * scroll, traps focus and makes the rest of the page inert, except the menubar.
         * `false`: outside presses reach what they hit.
         * @defaultValue "pointer"
         */
        modal?: boolean | "pointer";
        /** Opens, closes and focuses the menubar from anywhere. Create one with `createMenubarController()`. */
        controller?: MenubarController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: MenubarOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, MenubarApi, import("../../index.js").BaseSlotProps, NoInfer<MenubarState>>;
    };
};
/**
 * The type of `menubar`.
 * @stable
 */
interface MenubarPrimitive extends Named<typeof menubarPrimitive> {
}
/**
 * The menubar primitive, with the slots `root`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const menubar: MenubarPrimitive;
export { createMenubarController, menubar, type MenubarApi, type MenubarController, type MenubarMember, type MenubarOptions, type MenubarOrientation, type MenubarPrimitive, type MenubarState, };
