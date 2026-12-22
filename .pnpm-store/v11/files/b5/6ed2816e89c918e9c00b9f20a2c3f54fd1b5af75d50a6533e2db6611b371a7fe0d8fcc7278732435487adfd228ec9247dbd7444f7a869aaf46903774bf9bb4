import { type DialogState } from "../dialog/dialog-api.js";
import type { PhysicalSide } from "../../foundation/platform/sides.js";
import type { DrawerOptions, DrawerSnapPointChangeReason } from "./drawer.js";
import { type SnapPoint } from "../../foundation/motion/snap-points.js";
import type { ChangeOptions } from "../../foundation/kernel/details.js";
import type { PrimitiveContext } from "../../foundation/kernel/primitive-types.js";
declare const loadSheet: () => Promise<void>;
declare const sheetLoaded: () => boolean;
type DrawerState = DialogState & {
    snapPoint: SnapPoint | null;
    dragging: boolean;
    interactive: boolean;
    modalSetting: boolean | "trap-focus";
    side: PhysicalSide;
    snapIndex: number;
    snapCount: number;
};
declare function defaultSnap(options: DrawerOptions): SnapPoint;
declare function interactiveByOrder(options: DrawerOptions, point: SnapPoint | null): boolean;
declare const handleTouchAction: (handle: Element) => "none" | "pan-y";
/**
 * The snap point a handle moves to. `"cycle"` goes to the next larger one and
 * wraps to the smallest, like iOS's grabber; `"expand"` and `"collapse"` step
 * once without wrapping; `"first"` and `"last"` jump to the ends.
 */
declare function stepSnapIndex(index: number, count: number, action: "cycle" | "expand" | "collapse" | "first" | "last"): number;
declare function drawerApiBody(context: PrimitiveContext<DrawerOptions, DrawerState, string>): {
    getSnapPoint: () => SnapPoint | null;
    setSnapPoint: (point: SnapPoint, { reason, event, }?: ChangeOptions<DrawerSnapPointChangeReason>) => boolean;
    internal: {
        attach: (el: HTMLElement, host: HTMLElement, backdrop: () => HTMLElement | undefined) => void;
        detach: () => void;
        stepHandle: (action: Parameters<typeof stepSnapIndex>[2], reason: DrawerSnapPointChangeReason, event?: Event) => void;
        registerOutlet(el: HTMLElement, key: string): () => void;
        label: string;
        role: import("../../index.js").PopupPreset["role"];
        store: import("../../index.js").Store<import("../../index.js").PopupState>;
        options: (() => import("../../foundation/popups/create-popup.js").PopupOptions) & (() => import("../dialog/dialog.js").DialogOptions);
        onOptions: (listener: () => void) => void;
        onDestroy: (cleanup: () => void) => void;
        element: (slot: string, key?: string) => HTMLElement | undefined;
        parts: () => Iterable<import("../../index.js").Part>;
        preset: import("../../index.js").PopupPreset;
        popup: ReturnType<typeof import("../../foundation/popups/popup.js").createPopupLayer>;
        control: ReturnType<typeof import("../../foundation/popups/index.js").createOpenSteps>;
        triggerElement: () => HTMLElement | undefined;
        triggerSlot: string;
        firstTrigger: () => string | undefined;
        nextTrigger: (except?: string) => string | undefined;
        triggerDisabled: (key: string) => boolean;
        contentProps: (key?: string) => import("../../index.js").PopupContentProps;
        rules: import("../../foundation/popups/create-popup.js").PopupRules;
        dismissal: {
            allows(reason: string, event?: Event): boolean;
            sheet: {
                dismissible: () => boolean;
                onDismissAttempt: (event?: Event) => void | undefined;
            };
        };
        presentation: {
            open: () => void;
            resolve: () => string;
            bind(el: HTMLElement, config: import("../../foundation/popups/index.js").SheetConfig): () => void;
        } | undefined;
        press: {
            press: (key: string, props: import("../../index.js").PopupTriggerProps, event?: Event) => void | Promise<import("../../index.js").PopupResult<string, string>>;
            contains: (target: Node, event?: Event) => boolean;
            initialFocus: typeof import("../../foundation/popups/index.js").initialFocusTarget;
            contentAttrs: (state: import("../../index.js").PopupState, id: string, role: string | undefined) => {
                "aria-labelledby": string | undefined;
                "aria-describedby": string | undefined;
                "aria-modal": string | undefined;
                "data-presentation": "dialog" | "popover" | "sheet" | undefined;
            };
            triggerAttrs(state: import("../../index.js").PopupState, id: string, key: string, props: import("../../index.js").PopupTriggerProps, role?: string): {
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
        };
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
        } | undefined;
        focus: {
            clear: () => void;
            enter(key: string, payload: unknown, event: FocusEvent): void;
            leave(event: FocusEvent): void;
            keydown(event: KeyboardEvent): boolean;
            triggerAttrs(state: import("../../index.js").PopupState, id: string, key: string, props: import("../../index.js").PopupTriggerProps, role?: string): {
                "aria-describedby": string | undefined;
                "data-disabled": string | undefined;
                "data-open": string | undefined;
                "data-closed": string | undefined;
            };
        } | undefined;
        triggerName: {
            contentAttrs: (state: import("../../index.js").PopupState, id: string) => {
                "aria-labelledby": string | undefined;
                "aria-label": string | undefined;
                "aria-modal": string | undefined;
            };
        };
        show: (request?: import("../../index.js").PopupChangeOptions<string> & {
            payload?: unknown;
            anchor?: import("../../index.js").Anchor;
            signal?: AbortSignal;
        } & Partial<{}> & {
            by?: import("../../foundation/popups/index.js").PopupOpener;
            trigger?: string;
        }, openReason?: string | undefined) => Promise<import("../../index.js").PopupResult<string, string>>;
        hide: (request?: ChangeOptions<string> & {
            focus?: import("../../foundation/popups/popup.js").ReturnMode;
            returnValue?: string | undefined;
        }) => boolean;
        takeOver: ({ trigger, payload, anchor, reason, event, }: {
            trigger: string;
            payload: unknown;
            anchor?: import("../../index.js").Anchor;
            reason: string;
            event?: Event;
        }) => void;
        alert: boolean;
        initialFocus: () => HTMLElement | undefined;
        chosenFocus: () => boolean;
        closePress: (key: string, props: {
            value?: string;
            action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
        }, event?: Event) => boolean | undefined;
        shortcutPress: (key: string, event: KeyboardEvent) => boolean | undefined;
        shortcutOf: (el: HTMLElement) => string | undefined;
        backdropElement: () => HTMLElement | undefined;
    };
    focus: () => void;
    close: (options?: (import("../../index.js").PopupChangeOptions<import("../dialog/dialog.js").DialogOpenChangeReason> & {
        returnValue?: any;
    }) | undefined) => boolean;
    open: (options?: (import("../../index.js").PopupChangeOptions<import("../dialog/dialog.js").DialogPayloadChangeReason> & {
        payload?: any;
        anchor?: import("../../index.js").Anchor;
        signal?: AbortSignal;
    }) | undefined) => Promise<import("../../index.js").PopupResult<import("../dialog/dialog.js").DialogOpenChangeReason, any>>;
    toggle: (options?: import("../../index.js").PopupChangeOptions<import("../dialog/dialog.js").DialogOpenChangeReason> | undefined) => boolean;
    isOpen: () => boolean;
    setOpen: (open: boolean, options?: import("../../index.js").PopupChangeOptions<import("../dialog/dialog.js").DialogOpenChangeReason> | undefined) => boolean;
    getPayload: () => any;
};
declare const drawerApi: (...args: Parameters<typeof drawerApiBody>) => DrawerApi;
/**
 * `drawer`'s api, which its slots and controller call. Adapters
 * expose it as `api`.
 * @stable
 */
interface DrawerApi extends ReturnType<typeof drawerApiBody> {
}
export { defaultSnap, type DrawerApi, drawerApi, type DrawerState, handleTouchAction, interactiveByOrder, loadSheet, sheetLoaded, };
