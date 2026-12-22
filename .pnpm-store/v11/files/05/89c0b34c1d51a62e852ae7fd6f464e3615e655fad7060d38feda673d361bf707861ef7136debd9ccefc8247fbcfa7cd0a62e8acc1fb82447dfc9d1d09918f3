import type { PropSchema, SlotFactory } from "../../foundation/kernel/primitive-types.js";
import type { Store } from "../../foundation/kernel/store.js";
import type { AlertDialogController, DialogController, DialogSharedOptions } from "./dialog.js";
import { type DialogApi, type DialogRules, type DialogState } from "./dialog-api.js";
declare function defineDialog<Options extends DialogSharedOptions & {
    modal?: boolean | "trap-focus";
    controller?: DialogController<any, any> | AlertDialogController<any, any>;
}, Extra extends object = {}>(name: string, alert: boolean, options: PropSchema<Omit<Options, keyof DialogSharedOptions>>, extension?: {
    /** Behavior beyond the shared api. */
    rules: (store: Store<DialogState>, options: () => Options) => DialogRules;
    /** Parts beyond the shared ones. */
    slots: (slot: SlotFactory<DialogState, DialogApi>) => Extra;
    /** The props of the part the app placed around the content, which keeps it mounted with it. */
    around?: (view: {
        api: DialogApi;
    }) => {
        keepMounted?: boolean;
    } | undefined;
}): ((initialOptions: Options & {
    id: string;
}) => {
    types: {
        options: Options;
        state: DialogState;
        api: DialogApi;
        slots: {
            trigger: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
                shortcut?: string | undefined;
                disabled?: boolean | undefined;
                payload?: unknown;
                focusableWhenDisabled?: boolean | undefined;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
            backdrop: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
            content: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<import("../../index.js").PortalProps & {
                initialFocus?: import("./dialog.js").DialogInitialFocus;
                finalFocus?: import("./dialog.js").DialogFinalFocus;
                keepMounted?: boolean;
                inline?: boolean;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
            title: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
            description: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
            close: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
                value?: string;
                action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
            }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
            shortcut: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
                shortcut?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<{
                text: string;
            }>>;
        } & Extra;
    };
    name: string;
    id: string;
    get: () => DialogState;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: DialogApi;
    part: <S extends "shortcut" | "close" | "title" | "content" | "trigger" | "backdrop" | "description" | (keyof Extra & string)>(slot: S, props?: import("../../index.js").SlotProps<({
        trigger: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            shortcut?: string | undefined;
            disabled?: boolean | undefined;
            payload?: unknown;
            focusableWhenDisabled?: boolean | undefined;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
        backdrop: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
        content: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<import("../../index.js").PortalProps & {
            initialFocus?: import("./dialog.js").DialogInitialFocus;
            finalFocus?: import("./dialog.js").DialogFinalFocus;
            keepMounted?: boolean;
            inline?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
        title: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
        description: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
        close: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            value?: string;
            action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
        shortcut: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            shortcut?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            text: string;
        }>>;
    } & Extra)[S]>, rendering?: boolean) => import("../../index.js").Part<DialogState, DialogApi, import("../../index.js").SlotProps<({
        trigger: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            shortcut?: string | undefined;
            disabled?: boolean | undefined;
            payload?: unknown;
            focusableWhenDisabled?: boolean | undefined;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
        backdrop: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
        content: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<import("../../index.js").PortalProps & {
            initialFocus?: import("./dialog.js").DialogInitialFocus;
            finalFocus?: import("./dialog.js").DialogFinalFocus;
            keepMounted?: boolean;
            inline?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
        title: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
        description: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
        close: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            value?: string;
            action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
        shortcut: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            shortcut?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            text: string;
        }>>;
    } & Extra)[S]>>;
    use: (feature: import("../../index.js").Feature<DialogApi>) => void;
    preview(next: Options & {
        id: string;
    }, rendering?: boolean): DialogState | undefined;
    readonly derives: boolean;
    view<T>(state: DialogState, read: () => T, around?: Record<string, object>): T;
    setOptions(next: Options & {
        id: string;
    }): void;
    startState: (next: Options & {
        id: string;
    }) => DialogState;
    follow(current: () => Options & {
        id: string;
    }): (state?: DialogState, before?: Options | undefined) => Partial<DialogState> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        trigger: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            shortcut?: string | undefined;
            disabled?: boolean | undefined;
            payload?: unknown;
            focusableWhenDisabled?: boolean | undefined;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogTriggerState>>;
        backdrop: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogBackdropState>>;
        content: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<import("../../index.js").PortalProps & {
            initialFocus?: import("./dialog.js").DialogInitialFocus;
            finalFocus?: import("./dialog.js").DialogFinalFocus;
            keepMounted?: boolean;
            inline?: boolean;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogContentState>>;
        title: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
        description: import("../../index.js").SlotDefinition<DialogState, DialogApi, import("../../index.js").BaseSlotProps, {}>;
        close: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            value?: string;
            action?: (event: Event | undefined, details: import("../../index.js").ActionDetails) => unknown;
        }> & import("../../index.js").BaseSlotProps, NoInfer<import("./dialog.js").DialogCloseState>>;
        shortcut: import("../../index.js").SlotDefinition<DialogState, DialogApi, NoInfer<{
            shortcut?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<{
            text: string;
        }>>;
    } & Extra;
};
export { defineDialog };
