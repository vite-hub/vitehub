import type { Named } from "../../foundation/kernel/primitive-types.js";
import { type Overlays } from "../../page/overlays/overlays.js";
import type { AlertDialogOpenChangeReason, AlertDialogOptions, AlertDialogPayloadChangeReason, ConfirmOptions } from "./dialog.js";
/**
 * Opens, closes and inspects an alert dialog from outside it. Pass it as the
 * `controller` option. `open()` resolves once it closes, with why and the
 * `value` of the Close part that closed it.
 * @stable
 */
declare function createAlertDialogController<Payload = unknown, Result = string>(): import("../../index.js").PopupController<Payload, AlertDialogOpenChangeReason, {}, Result, import("./dialog.js").DialogPayloadChangeReason>;
/**
 * Asks a question with an alert dialog and resolves with the answer, for
 * `if (await confirm({ title: "Delete it?" })) remove()`. With your own
 * `AlertDialog`, pass it `confirm.controller` and give the Close part that
 * agrees `value="confirm"`. Without one, the overlay host renders an alert
 * dialog from the options, one question at a time. Any other close, like
 * Cancel or Escape, resolves `false`, and so does an abort of the `signal`
 * passed as `confirm(payload, { signal })`.
 * @stable
 */
declare function createConfirm<Payload = ConfirmOptions>({ overlays, }?: {
    /**
     * The registry whose host renders the alert dialog when you render none.
     * @defaultValue the shared `overlays`
     */
    overlays?: Overlays;
}): ((payload?: Payload, { signal, }?: {
    /** Withdraws the question when it aborts: an open dialog closes, a waiting one never opens, and it resolves `false`. */
    signal?: AbortSignal;
}) => Promise<boolean>) & {
    /** The alert dialog's controller. Pass it as the `controller` option of your own alert dialog. */
    controller: import("../../index.js").PopupController<Payload, AlertDialogOpenChangeReason, {}, string, import("./dialog.js").DialogPayloadChangeReason>;
};
/**
 * Asks a question and resolves with the answer, through the overlay host's
 * alert dialog: `if (await confirm({ title: "Delete this project?" })) remove()`.
 * @stable
 */
declare const confirm: ((payload?: ConfirmOptions | undefined, { signal, }?: {
    /** Withdraws the question when it aborts: an open dialog closes, a waiting one never opens, and it resolves `false`. */
    signal?: AbortSignal;
}) => Promise<boolean>) & {
    /** The alert dialog's controller. Pass it as the `controller` option of your own alert dialog. */
    controller: import("../../index.js").PopupController<ConfirmOptions, AlertDialogOpenChangeReason, {}, string, import("./dialog.js").DialogPayloadChangeReason>;
};
declare const alertDialogPrimitive: ((initialOptions: import("../../index.js").PortalProps & {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChangeComplete?: (open: boolean) => void;
    dismissible?: boolean;
    onDismissAttempt?: (details: import("./dialog.js").DialogDismissAttemptDetails) => void;
    persistentElements?: (Element | string)[] | (() => Element[]);
    pendingAnnouncement?: string;
} & import("../../index.js").PrimitiveOptions & {
    onOpenChange?: (open: boolean, details: import("./dialog.js").DialogOpenChangeDetails<AlertDialogOpenChangeReason>) => void;
    onPayloadChange?: (payload: unknown, details: import("../../index.js").ChangeDetails<AlertDialogPayloadChangeReason>) => void;
    controller?: import("./dialog.js").AlertDialogController<any, any>;
} & {
    id: string;
}) => {
    types: {
        options: AlertDialogOptions;
        state: import("./dialog-api.js").DialogState;
        api: import("./dialog-api.js").DialogApi;
        slots: {
            trigger: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
                shortcut?: string | undefined;
                disabled?: boolean | undefined;
                payload?: unknown;
                focusableWhenDisabled?: boolean | undefined;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
            backdrop: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
            content: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<import("../../index.js").PortalProps & {
                initialFocus?: import("./dialog.js").DialogInitialFocus;
                finalFocus?: import("./dialog.js").DialogFinalFocus;
                keepMounted?: boolean;
                inline?: boolean;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
            title: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
            description: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
            close: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
                value?: string;
                action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
            shortcut: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
                shortcut?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<{
                text: string;
            }>>;
        };
    };
    name: string;
    id: string;
    get: () => import("./dialog-api.js").DialogState;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: import("./dialog-api.js").DialogApi;
    part: <S extends "shortcut" | "close" | "title" | "content" | "trigger" | "backdrop" | "description">(slot: S, props?: import("../../index.js").SlotProps<{
        trigger: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            shortcut?: string | undefined;
            disabled?: boolean | undefined;
            payload?: unknown;
            focusableWhenDisabled?: boolean | undefined;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
        backdrop: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
        content: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<import("../../index.js").PortalProps & {
            initialFocus?: import("./dialog.js").DialogInitialFocus;
            finalFocus?: import("./dialog.js").DialogFinalFocus;
            keepMounted?: boolean;
            inline?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
        title: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
        description: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
        close: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            value?: string;
            action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
        shortcut: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            shortcut?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            text: string;
        }>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").SlotProps<{
        trigger: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            shortcut?: string | undefined;
            disabled?: boolean | undefined;
            payload?: unknown;
            focusableWhenDisabled?: boolean | undefined;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
        backdrop: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
        content: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<import("../../index.js").PortalProps & {
            initialFocus?: import("./dialog.js").DialogInitialFocus;
            finalFocus?: import("./dialog.js").DialogFinalFocus;
            keepMounted?: boolean;
            inline?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
        title: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
        description: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
        close: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            value?: string;
            action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
        shortcut: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            shortcut?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            text: string;
        }>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<import("./dialog-api.js").DialogApi>) => void;
    preview(next: import("../../index.js").PortalProps & {
        open?: boolean;
        defaultOpen?: boolean;
        onOpenChangeComplete?: (open: boolean) => void;
        dismissible?: boolean;
        onDismissAttempt?: (details: import("./dialog.js").DialogDismissAttemptDetails) => void;
        persistentElements?: (Element | string)[] | (() => Element[]);
        pendingAnnouncement?: string;
    } & import("../../index.js").PrimitiveOptions & {
        onOpenChange?: (open: boolean, details: import("./dialog.js").DialogOpenChangeDetails<AlertDialogOpenChangeReason>) => void;
        onPayloadChange?: (payload: unknown, details: import("../../index.js").ChangeDetails<AlertDialogPayloadChangeReason>) => void;
        controller?: import("./dialog.js").AlertDialogController<any, any>;
    } & {
        id: string;
    }, rendering?: boolean): import("./dialog-api.js").DialogState | undefined;
    readonly derives: boolean;
    view<T>(state: import("./dialog-api.js").DialogState, read: () => T, around?: Record<string, object>): T;
    setOptions(next: import("../../index.js").PortalProps & {
        open?: boolean;
        defaultOpen?: boolean;
        onOpenChangeComplete?: (open: boolean) => void;
        dismissible?: boolean;
        onDismissAttempt?: (details: import("./dialog.js").DialogDismissAttemptDetails) => void;
        persistentElements?: (Element | string)[] | (() => Element[]);
        pendingAnnouncement?: string;
    } & import("../../index.js").PrimitiveOptions & {
        onOpenChange?: (open: boolean, details: import("./dialog.js").DialogOpenChangeDetails<AlertDialogOpenChangeReason>) => void;
        onPayloadChange?: (payload: unknown, details: import("../../index.js").ChangeDetails<AlertDialogPayloadChangeReason>) => void;
        controller?: import("./dialog.js").AlertDialogController<any, any>;
    } & {
        id: string;
    }): void;
    startState: (next: import("../../index.js").PortalProps & {
        open?: boolean;
        defaultOpen?: boolean;
        onOpenChangeComplete?: (open: boolean) => void;
        dismissible?: boolean;
        onDismissAttempt?: (details: import("./dialog.js").DialogDismissAttemptDetails) => void;
        persistentElements?: (Element | string)[] | (() => Element[]);
        pendingAnnouncement?: string;
    } & import("../../index.js").PrimitiveOptions & {
        onOpenChange?: (open: boolean, details: import("./dialog.js").DialogOpenChangeDetails<AlertDialogOpenChangeReason>) => void;
        onPayloadChange?: (payload: unknown, details: import("../../index.js").ChangeDetails<AlertDialogPayloadChangeReason>) => void;
        controller?: import("./dialog.js").AlertDialogController<any, any>;
    } & {
        id: string;
    }) => import("./dialog-api.js").DialogState;
    follow(current: () => import("../../index.js").PortalProps & {
        open?: boolean;
        defaultOpen?: boolean;
        onOpenChangeComplete?: (open: boolean) => void;
        dismissible?: boolean;
        onDismissAttempt?: (details: import("./dialog.js").DialogDismissAttemptDetails) => void;
        persistentElements?: (Element | string)[] | (() => Element[]);
        pendingAnnouncement?: string;
    } & import("../../index.js").PrimitiveOptions & {
        onOpenChange?: (open: boolean, details: import("./dialog.js").DialogOpenChangeDetails<AlertDialogOpenChangeReason>) => void;
        onPayloadChange?: (payload: unknown, details: import("../../index.js").ChangeDetails<AlertDialogPayloadChangeReason>) => void;
        controller?: import("./dialog.js").AlertDialogController<any, any>;
    } & {
        id: string;
    }): (state?: import("./dialog-api.js").DialogState, before?: AlertDialogOptions | undefined) => Partial<import("./dialog-api.js").DialogState> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        trigger: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            shortcut?: string | undefined;
            disabled?: boolean | undefined;
            payload?: unknown;
            focusableWhenDisabled?: boolean | undefined;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
        backdrop: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
        content: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<import("../../index.js").PortalProps & {
            initialFocus?: import("./dialog.js").DialogInitialFocus;
            finalFocus?: import("./dialog.js").DialogFinalFocus;
            keepMounted?: boolean;
            inline?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
        title: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
        description: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, import("../../index.js").BaseSlotProps, {}>;
        close: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            value?: string;
            action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
        shortcut: import("../../index.js").SlotDefinition<import("./dialog-api.js").DialogState, import("./dialog-api.js").DialogApi, NoInfer<{
            shortcut?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            text: string;
        }>>;
    };
};
/**
 * The type of `alertDialog`.
 * @stable
 */
interface AlertDialogPrimitive extends Named<typeof alertDialogPrimitive> {
}
/**
 * The alert dialog primitive, with the slots `trigger`, `backdrop`, `content`,
 * `title`, `description`, `close`, `shortcut`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const alertDialog: AlertDialogPrimitive;
export { alertDialog, type AlertDialogPrimitive, confirm, createAlertDialogController, createConfirm, };
export type { AlertDialogBackdropState, AlertDialogCloseActionDetails, AlertDialogCloseProps, AlertDialogCloseState, AlertDialogContentProps, AlertDialogContentState, AlertDialogController, AlertDialogOpenChangeReason, AlertDialogOptions, AlertDialogPayloadChangeReason, AlertDialogShortcutProps, AlertDialogShortcutState, AlertDialogTriggerProps, AlertDialogTriggerState, ConfirmEntry, ConfirmOptions, } from "./dialog.js";
