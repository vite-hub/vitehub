import { type OTPInputChangeOptions, type OTPInputOptions as Options } from "./otp-input-api.js";
import { type OTPInputSlotData } from "./otp-input-model.js";
import type { Named } from "../../foundation/kernel/primitive-types.js";
/**
 * Reads and writes the code from anywhere. Pass it as the `controller` option.
 * @stable
 */
declare function createOTPInputController(): {
    /** The code. */
    getValue: () => string;
    /**
     * Sets the code, as typing it would. Characters that don't fit the pattern are dropped.
     * Returns false when the change was canceled or nothing changed.
     */
    setValue: (value: string, options?: OTPInputChangeOptions) => boolean;
    /** Empties the code. Returns false when the change was canceled or nothing changed. */
    clear: (options?: OTPInputChangeOptions) => boolean;
    /** Moves focus to the input. */
    focus: () => void;
};
/**
 * A controller from `createOTPInputController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type OTPInputController = ReturnType<typeof createOTPInputController>;
/**
 * The options `otpInput` takes. A component takes them as props on its root.
 * @stable
 */
type OTPInputOptions = Omit<Options, "controller"> & {
    /** Reads and writes the code from anywhere. Create one with `createOTPInputController()`. */
    controller?: OTPInputController;
};
/**
 * The props the `slot` slot of `otpInput` takes: one character's box.
 * @stable
 */
type OTPInputSlotProps = {
    /** Which character of the code the slot shows, from 0. */
    index: number;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type OTPInputState = {
    /** The code. */
    value: string;
    /** One entry per slot: its character, whether it's active, and whether it draws a caret. */
    slots: OTPInputSlotData[];
    /** Whether the input has focus. */
    focused: boolean;
    /** Whether every slot is filled. */
    complete: boolean;
    /** Whether it's disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
};
/**
 * The state the `slot` slot of `otpInput` hands `render` functions and
 * state-based class names.
 * @stable
 */
type OTPInputSlotState = OTPInputSlotData & {
    /** Which character of the code the slot shows. */
    index: number;
    /** Whether the input has focus. */
    focused: boolean;
    /** Whether it's disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
};
declare const otpInputPrimitive: ((initialOptions: Omit<Options, "controller"> & {
    /** Reads and writes the code from anywhere. Create one with `createOTPInputController()`. */
    controller?: OTPInputController;
} & {
    id: string;
}) => {
    types: {
        options: OTPInputOptions;
        state: {
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        };
        api: import("./otp-input-api.js").OTPInputApi;
        slots: {
            root: import("../../index.js").SlotDefinition<{
                value: string;
                initial: string;
                formDisabled: boolean;
                tooShort: boolean;
                focused: boolean;
                selection: {
                    start: number;
                    end: number;
                };
                pushBadge: boolean;
                maxLength: number;
                pattern: import("./otp-input-model.js").OTPInputPattern;
                inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
                textAlign: "center" | "end" | "start";
                autoComplete: string;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
                name: string | undefined;
                form: string | undefined;
            }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
            control: import("../../index.js").SlotDefinition<{
                value: string;
                initial: string;
                formDisabled: boolean;
                tooShort: boolean;
                focused: boolean;
                selection: {
                    start: number;
                    end: number;
                };
                pushBadge: boolean;
                maxLength: number;
                pattern: import("./otp-input-model.js").OTPInputPattern;
                inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
                textAlign: "center" | "end" | "start";
                autoComplete: string;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
                name: string | undefined;
                form: string | undefined;
            }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
            group: import("../../index.js").SlotDefinition<{
                value: string;
                initial: string;
                formDisabled: boolean;
                tooShort: boolean;
                focused: boolean;
                selection: {
                    start: number;
                    end: number;
                };
                pushBadge: boolean;
                maxLength: number;
                pattern: import("./otp-input-model.js").OTPInputPattern;
                inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
                textAlign: "center" | "end" | "start";
                autoComplete: string;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
                name: string | undefined;
                form: string | undefined;
            }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
            slot: import("../../index.js").SlotDefinition<{
                value: string;
                initial: string;
                formDisabled: boolean;
                tooShort: boolean;
                focused: boolean;
                selection: {
                    start: number;
                    end: number;
                };
                pushBadge: boolean;
                maxLength: number;
                pattern: import("./otp-input-model.js").OTPInputPattern;
                inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
                textAlign: "center" | "end" | "start";
                autoComplete: string;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
                name: string | undefined;
                form: string | undefined;
            }, import("./otp-input-api.js").OTPInputApi, NoInfer<OTPInputSlotProps> & import("../../index.js").BaseSlotProps, NoInfer<OTPInputSlotState>>;
            separator: import("../../index.js").SlotDefinition<{
                value: string;
                initial: string;
                formDisabled: boolean;
                tooShort: boolean;
                focused: boolean;
                selection: {
                    start: number;
                    end: number;
                };
                pushBadge: boolean;
                maxLength: number;
                pattern: import("./otp-input-model.js").OTPInputPattern;
                inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
                textAlign: "center" | "end" | "start";
                autoComplete: string;
                disabled: boolean;
                readOnly: boolean;
                required: boolean;
                name: string | undefined;
                form: string | undefined;
            }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        };
    };
    name: string;
    id: string;
    get: () => {
        value: string;
        initial: string;
        formDisabled: boolean;
        tooShort: boolean;
        focused: boolean;
        selection: {
            start: number;
            end: number;
        };
        pushBadge: boolean;
        maxLength: number;
        pattern: import("./otp-input-model.js").OTPInputPattern;
        inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
        textAlign: "center" | "end" | "start";
        autoComplete: string;
        disabled: boolean;
        readOnly: boolean;
        required: boolean;
        name: string | undefined;
        form: string | undefined;
    };
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: import("./otp-input-api.js").OTPInputApi;
    part: <S extends "group" | "separator" | "slot" | "root" | "control">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        control: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        group: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        slot: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, NoInfer<OTPInputSlotProps> & import("../../index.js").BaseSlotProps, NoInfer<OTPInputSlotState>>;
        separator: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<{
        value: string;
        initial: string;
        formDisabled: boolean;
        tooShort: boolean;
        focused: boolean;
        selection: {
            start: number;
            end: number;
        };
        pushBadge: boolean;
        maxLength: number;
        pattern: import("./otp-input-model.js").OTPInputPattern;
        inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
        textAlign: "center" | "end" | "start";
        autoComplete: string;
        disabled: boolean;
        readOnly: boolean;
        required: boolean;
        name: string | undefined;
        form: string | undefined;
    }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        control: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        group: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        slot: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, NoInfer<OTPInputSlotProps> & import("../../index.js").BaseSlotProps, NoInfer<OTPInputSlotState>>;
        separator: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<import("./otp-input-api.js").OTPInputApi>) => void;
    preview(next: Omit<Options, "controller"> & {
        /** Reads and writes the code from anywhere. Create one with `createOTPInputController()`. */
        controller?: OTPInputController;
    } & {
        id: string;
    }, rendering?: boolean): {
        value: string;
        initial: string;
        formDisabled: boolean;
        tooShort: boolean;
        focused: boolean;
        selection: {
            start: number;
            end: number;
        };
        pushBadge: boolean;
        maxLength: number;
        pattern: import("./otp-input-model.js").OTPInputPattern;
        inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
        textAlign: "center" | "end" | "start";
        autoComplete: string;
        disabled: boolean;
        readOnly: boolean;
        required: boolean;
        name: string | undefined;
        form: string | undefined;
    } | undefined;
    readonly derives: boolean;
    view<T>(state: {
        value: string;
        initial: string;
        formDisabled: boolean;
        tooShort: boolean;
        focused: boolean;
        selection: {
            start: number;
            end: number;
        };
        pushBadge: boolean;
        maxLength: number;
        pattern: import("./otp-input-model.js").OTPInputPattern;
        inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
        textAlign: "center" | "end" | "start";
        autoComplete: string;
        disabled: boolean;
        readOnly: boolean;
        required: boolean;
        name: string | undefined;
        form: string | undefined;
    }, read: () => T, around?: Record<string, object>): T;
    setOptions(next: Omit<Options, "controller"> & {
        /** Reads and writes the code from anywhere. Create one with `createOTPInputController()`. */
        controller?: OTPInputController;
    } & {
        id: string;
    }): void;
    startState: (next: Omit<Options, "controller"> & {
        /** Reads and writes the code from anywhere. Create one with `createOTPInputController()`. */
        controller?: OTPInputController;
    } & {
        id: string;
    }) => {
        value: string;
        initial: string;
        formDisabled: boolean;
        tooShort: boolean;
        focused: boolean;
        selection: {
            start: number;
            end: number;
        };
        pushBadge: boolean;
        maxLength: number;
        pattern: import("./otp-input-model.js").OTPInputPattern;
        inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
        textAlign: "center" | "end" | "start";
        autoComplete: string;
        disabled: boolean;
        readOnly: boolean;
        required: boolean;
        name: string | undefined;
        form: string | undefined;
    };
    follow(current: () => Omit<Options, "controller"> & {
        /** Reads and writes the code from anywhere. Create one with `createOTPInputController()`. */
        controller?: OTPInputController;
    } & {
        id: string;
    }): (state?: {
        value: string;
        initial: string;
        formDisabled: boolean;
        tooShort: boolean;
        focused: boolean;
        selection: {
            start: number;
            end: number;
        };
        pushBadge: boolean;
        maxLength: number;
        pattern: import("./otp-input-model.js").OTPInputPattern;
        inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
        textAlign: "center" | "end" | "start";
        autoComplete: string;
        disabled: boolean;
        readOnly: boolean;
        required: boolean;
        name: string | undefined;
        form: string | undefined;
    }, before?: OTPInputOptions | undefined) => Partial<{
        value: string;
        initial: string;
        formDisabled: boolean;
        tooShort: boolean;
        focused: boolean;
        selection: {
            start: number;
            end: number;
        };
        pushBadge: boolean;
        maxLength: number;
        pattern: import("./otp-input-model.js").OTPInputPattern;
        inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
        textAlign: "center" | "end" | "start";
        autoComplete: string;
        disabled: boolean;
        readOnly: boolean;
        required: boolean;
        name: string | undefined;
        form: string | undefined;
    }> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        control: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        group: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
        slot: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, NoInfer<OTPInputSlotProps> & import("../../index.js").BaseSlotProps, NoInfer<OTPInputSlotState>>;
        separator: import("../../index.js").SlotDefinition<{
            value: string;
            initial: string;
            formDisabled: boolean;
            tooShort: boolean;
            focused: boolean;
            selection: {
                start: number;
                end: number;
            };
            pushBadge: boolean;
            maxLength: number;
            pattern: import("./otp-input-model.js").OTPInputPattern;
            inputMode: "none" | "text" | "tel" | "numeric" | "decimal" | undefined;
            textAlign: "center" | "end" | "start";
            autoComplete: string;
            disabled: boolean;
            readOnly: boolean;
            required: boolean;
            name: string | undefined;
            form: string | undefined;
        }, import("./otp-input-api.js").OTPInputApi, import("../../index.js").BaseSlotProps, NoInfer<OTPInputState>>;
    };
};
/**
 * The type of `otpInput`.
 * @stable
 */
interface OtpInputPrimitive extends Named<typeof otpInputPrimitive> {
}
/**
 * The otp input primitive, with the slots `root`, `control`, `group`, `slot`,
 * `separator`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const otpInput: OtpInputPrimitive;
export { createOTPInputController, otpInput, type OTPInputController, type OTPInputOptions, type OtpInputPrimitive, type OTPInputSlotProps, type OTPInputSlotState, type OTPInputState, };
export type { OTPInputApi, OTPInputChangeOptions, OTPInputValueChangeReason, } from "./otp-input-api.js";
export type { OTPInputPattern, OTPInputSlotData } from "./otp-input-model.js";
