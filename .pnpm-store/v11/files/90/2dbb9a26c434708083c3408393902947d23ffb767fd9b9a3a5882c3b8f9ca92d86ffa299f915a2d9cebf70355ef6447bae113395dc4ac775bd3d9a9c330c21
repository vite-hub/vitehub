import { type State } from "./file-input-api.js";
import type { FileRejection, FileRules } from "../../foundation/forms/files.js";
import type { ChangeDetails, ChangeOptions, CommitDetails } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Why a file input's value wants to change.
 * @stable
 */
type FileInputValueChangeReason = "picker" | "drop" | "paste" | "remove-press" | "reset" | "imperative";
/**
 * What a change did, beside the new value.
 * @stable
 */
type FileInputChange = {
    /** Why it changed. */
    reason: FileInputValueChangeReason;
    /** The files that joined the value. Files that failed the checks are in `rejected` instead. */
    added: File[];
    /** The files that left the value, including the one a new file replaces without `multiple`. */
    removed: File[];
    /** The files that didn't pass the checks, each with its reasons. They never join the value. */
    rejected: FileRejection[];
};
/**
 * What `onValueChange` receives after the files: the reason, and what the change added, removed and rejected.
 * @stable
 */
type FileInputValueChangeDetails = ChangeDetails<FileInputValueChangeReason> & Omit<FileInputChange, "reason">;
/**
 * Options for every write method on a controller.
 * @stable
 */
type FileInputChangeOptions = ChangeOptions<FileInputValueChangeReason>;
/**
 * Adds, removes and reads files, and opens the picker, from outside the file input. Pass it as the `controller` option.
 * @stable
 */
declare function createFileInputController(): {
    /** The files it holds. */
    getValue: () => readonly File[];
    /** Replaces the files, without checking them. Returns false when canceled. */
    setValue: (files: readonly File[], options?: FileInputChangeOptions) => boolean;
    /** Runs files through the checks and adds the accepted ones, like a drop. Returns false when disabled or canceled. */
    addFiles: (files: readonly File[] | FileList, options?: FileInputChangeOptions) => boolean;
    /** Removes one file. Returns false when it isn't there, or the change is canceled. */
    removeFile: (file: File, options?: FileInputChangeOptions) => boolean;
    /** Removes every file. */
    clear: (options?: FileInputChangeOptions) => boolean;
    /** Opens the file picker. Browsers only allow it during a user action, like a click. Returns false when disabled. */
    open: () => boolean;
    /** Moves focus to the trigger. */
    focus: () => void;
    /** Whether files are being dragged over a drop zone. */
    isDragging: () => boolean;
};
/**
 * A controller from `createFileInputController()`. Pass it as the `controller`
 * option.
 * @stable
 */
type FileInputController = ReturnType<typeof createFileInputController>;
/**
 * The options `fileInput` takes. A component takes them as props on its root.
 * @stable
 */
type FileInputOptions = Omit<FileRules, "multiple"> & {
    /** The files, to control the file input. */
    value?: File[];
    /**
     * The files at first, when uncontrolled. A form reset returns to them.
     * @defaultValue []
     */
    defaultValue?: File[];
    /** Runs when files are added or removed, with what changed in the details. `details.cancel()` stops it. */
    onValueChange?: (value: File[], details: FileInputValueChangeDetails) => void;
    /** Runs when files fail the checks, after `onValueChange`, with every reason each failed, even when none were accepted. */
    onReject?: (rejected: FileRejection[], details: CommitDetails<FileInputValueChangeReason>) => void;
    /**
     * Holds more than one file. New files join the ones it has, up to
     * `maxFiles` in all. Without it, a new file replaces the one it has.
     * @defaultValue false
     */
    multiple?: boolean;
    /** Picks a whole folder, with every file inside it. Turns on `multiple`. */
    directory?: boolean;
    /** Opens the camera on phones instead of the files: `"user"` for the front camera, `"environment"` for the back one, or `true` for the default one. */
    capture?: boolean | "user" | "environment";
    /** The name the files submit under. Without one, nothing is submitted. */
    name?: string;
    /** The id of a form to belong to, when it isn't inside that form. */
    form?: string;
    /** Blocks form submission until it holds a file, with the browser's own message. */
    required?: boolean;
    /** Disables it like a native control: the trigger can't be focused or used, drops and pastes are ignored, and nothing is submitted. */
    disabled?: boolean;
    /**
     * What screen readers hear after a change. Return null for nothing.
     * @defaultValue "2 files accepted. 1 file rejected.", or "photo.png removed."
     */
    announcement?: (change: FileInputChange) => string | null | undefined;
    /** Adds and removes files from anywhere. Create one with `createFileInputController()`. */
    controller?: FileInputController;
} & PrimitiveOptions;
/**
 * Where a drop zone takes drops.
 * @stable
 */
type FileInputDropzoneTarget = "element" | "document";
/**
 * Where a drop zone takes pasted files: the page, an element, a CSS selector, or a function that returns an element.
 * @stable
 */
type FileInputPasteTarget = "document" | string | Element | null | (() => Element | null | undefined);
/**
 * The props of the trigger, in every framework.
 * @stable
 */
type FileInputTriggerProps = {
    /** Connects a trigger outside the file input, like one in a toolbar, to the file input with this controller. */
    controller?: FileInputController;
};
/**
 * The props the `dropzone` slot of `fileInput` takes.
 * @stable
 */
type FileInputDropzoneProps = {
    /**
     * Where it takes drops. `"document"` takes files dropped anywhere on the
     * page, and the zone shows `data-dragging` while files are over the window,
     * so it can be a full-page overlay.
     * @defaultValue "element"
     */
    target?: FileInputDropzoneTarget;
    /**
     * Somewhere else to take pasted files from, on top of pastes while focus is
     * inside the zone: `"document"`, an element, a CSS selector, or a function
     * that returns an element, like a prompt's text area. Text pastes are left
     * alone, even with a picture of the text beside it, like cells copied from
     * a spreadsheet.
     */
    pasteTarget?: FileInputPasteTarget;
};
/**
 * The props the `item` slot of `fileInput` takes.
 * @stable
 */
type FileInputItemProps = {
    /** The file this item shows. The list passes it to the items it renders. */
    file: File;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type FileInputState = {
    /** The files it holds. */
    value: readonly File[];
    /** Whether it's disabled, by itself or by a `<fieldset>`. */
    disabled: boolean;
    /** Whether a form won't submit while it holds no files. */
    required: boolean;
    /** Whether files are being dragged over one of its drop zones. */
    dragging: boolean;
};
/**
 * The state the `dropzone` slot of `fileInput` hands `render` functions and
 * state-based class names.
 * @stable
 */
type FileInputDropzoneState = {
    /** Whether files are being dragged over it, or over the page for a page-wide zone. */
    dragging: boolean;
    /** Whether the dragged files look acceptable, from their types and count. */
    dragAccept: boolean;
    /** Whether a dragged file has a type `accept` rules out, or there are too many. */
    dragReject: boolean;
    /** Whether the file input is disabled, by itself or by a `<fieldset>`, so drops and pastes are ignored. */
    disabled: boolean;
};
/**
 * The state the `item` slot of `fileInput` hands `render` functions and
 * state-based class names.
 * @stable
 */
type FileInputItemState = {
    /** The file this item shows: the one its `FileInputList` renders it for, or its `file` prop. */
    file: File;
    /** Where it is in the value, from 0. */
    index: number;
    /** Whether the file input is disabled, so the item can't be removed. */
    disabled: boolean;
};
/**
 * The state the `item-remove` slot of `fileInput` hands `render` functions and
 * state-based class names.
 * @stable
 */
type FileInputItemRemoveState = {
    /** Whether the file input is disabled, so the button can't remove its file. */
    disabled: boolean;
};
declare const fileInputPrimitive: ((initialOptions: Omit<FileRules, "multiple"> & {
    /** The files, to control the file input. */
    value?: File[];
    /**
     * The files at first, when uncontrolled. A form reset returns to them.
     * @defaultValue []
     */
    defaultValue?: File[];
    /** Runs when files are added or removed, with what changed in the details. `details.cancel()` stops it. */
    onValueChange?: (value: File[], details: FileInputValueChangeDetails) => void;
    /** Runs when files fail the checks, after `onValueChange`, with every reason each failed, even when none were accepted. */
    onReject?: (rejected: FileRejection[], details: CommitDetails<FileInputValueChangeReason>) => void;
    /**
     * Holds more than one file. New files join the ones it has, up to
     * `maxFiles` in all. Without it, a new file replaces the one it has.
     * @defaultValue false
     */
    multiple?: boolean;
    /** Picks a whole folder, with every file inside it. Turns on `multiple`. */
    directory?: boolean;
    /** Opens the camera on phones instead of the files: `"user"` for the front camera, `"environment"` for the back one, or `true` for the default one. */
    capture?: boolean | "user" | "environment";
    /** The name the files submit under. Without one, nothing is submitted. */
    name?: string;
    /** The id of a form to belong to, when it isn't inside that form. */
    form?: string;
    /** Blocks form submission until it holds a file, with the browser's own message. */
    required?: boolean;
    /** Disables it like a native control: the trigger can't be focused or used, drops and pastes are ignored, and nothing is submitted. */
    disabled?: boolean;
    /**
     * What screen readers hear after a change. Return null for nothing.
     * @defaultValue "2 files accepted. 1 file rejected.", or "photo.png removed."
     */
    announcement?: (change: FileInputChange) => string | null | undefined;
    /** Adds and removes files from anywhere. Create one with `createFileInputController()`. */
    controller?: FileInputController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: FileInputOptions;
        state: State;
        api: import("./file-input-api.js").FileInputApi;
        slots: {
            root: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
            input: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, {}>;
            trigger: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
            dropzone: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputDropzoneProps> & import("../../index.js").BaseSlotProps, NoInfer<FileInputDropzoneState>>;
            list: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
            item: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputItemProps & {
                value: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemState>>;
            "item-remove": import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<Partial<FileInputItemProps> & {
                value?: string;
            }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemRemoveState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: import("./file-input-api.js").FileInputApi;
    part: <S extends "list" | "input" | "root" | "item" | "trigger" | "dropzone" | "item-remove">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        input: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, {}>;
        trigger: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        dropzone: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputDropzoneProps> & import("../../index.js").BaseSlotProps, NoInfer<FileInputDropzoneState>>;
        list: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        item: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputItemProps & {
            value: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemState>>;
        "item-remove": import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<Partial<FileInputItemProps> & {
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemRemoveState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, import("./file-input-api.js").FileInputApi, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        input: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, {}>;
        trigger: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        dropzone: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputDropzoneProps> & import("../../index.js").BaseSlotProps, NoInfer<FileInputDropzoneState>>;
        list: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        item: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputItemProps & {
            value: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemState>>;
        "item-remove": import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<Partial<FileInputItemProps> & {
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemRemoveState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<import("./file-input-api.js").FileInputApi>) => void;
    preview(next: Omit<FileRules, "multiple"> & {
        /** The files, to control the file input. */
        value?: File[];
        /**
         * The files at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: File[];
        /** Runs when files are added or removed, with what changed in the details. `details.cancel()` stops it. */
        onValueChange?: (value: File[], details: FileInputValueChangeDetails) => void;
        /** Runs when files fail the checks, after `onValueChange`, with every reason each failed, even when none were accepted. */
        onReject?: (rejected: FileRejection[], details: CommitDetails<FileInputValueChangeReason>) => void;
        /**
         * Holds more than one file. New files join the ones it has, up to
         * `maxFiles` in all. Without it, a new file replaces the one it has.
         * @defaultValue false
         */
        multiple?: boolean;
        /** Picks a whole folder, with every file inside it. Turns on `multiple`. */
        directory?: boolean;
        /** Opens the camera on phones instead of the files: `"user"` for the front camera, `"environment"` for the back one, or `true` for the default one. */
        capture?: boolean | "user" | "environment";
        /** The name the files submit under. Without one, nothing is submitted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Blocks form submission until it holds a file, with the browser's own message. */
        required?: boolean;
        /** Disables it like a native control: the trigger can't be focused or used, drops and pastes are ignored, and nothing is submitted. */
        disabled?: boolean;
        /**
         * What screen readers hear after a change. Return null for nothing.
         * @defaultValue "2 files accepted. 1 file rejected.", or "photo.png removed."
         */
        announcement?: (change: FileInputChange) => string | null | undefined;
        /** Adds and removes files from anywhere. Create one with `createFileInputController()`. */
        controller?: FileInputController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: Omit<FileRules, "multiple"> & {
        /** The files, to control the file input. */
        value?: File[];
        /**
         * The files at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: File[];
        /** Runs when files are added or removed, with what changed in the details. `details.cancel()` stops it. */
        onValueChange?: (value: File[], details: FileInputValueChangeDetails) => void;
        /** Runs when files fail the checks, after `onValueChange`, with every reason each failed, even when none were accepted. */
        onReject?: (rejected: FileRejection[], details: CommitDetails<FileInputValueChangeReason>) => void;
        /**
         * Holds more than one file. New files join the ones it has, up to
         * `maxFiles` in all. Without it, a new file replaces the one it has.
         * @defaultValue false
         */
        multiple?: boolean;
        /** Picks a whole folder, with every file inside it. Turns on `multiple`. */
        directory?: boolean;
        /** Opens the camera on phones instead of the files: `"user"` for the front camera, `"environment"` for the back one, or `true` for the default one. */
        capture?: boolean | "user" | "environment";
        /** The name the files submit under. Without one, nothing is submitted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Blocks form submission until it holds a file, with the browser's own message. */
        required?: boolean;
        /** Disables it like a native control: the trigger can't be focused or used, drops and pastes are ignored, and nothing is submitted. */
        disabled?: boolean;
        /**
         * What screen readers hear after a change. Return null for nothing.
         * @defaultValue "2 files accepted. 1 file rejected.", or "photo.png removed."
         */
        announcement?: (change: FileInputChange) => string | null | undefined;
        /** Adds and removes files from anywhere. Create one with `createFileInputController()`. */
        controller?: FileInputController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: Omit<FileRules, "multiple"> & {
        /** The files, to control the file input. */
        value?: File[];
        /**
         * The files at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: File[];
        /** Runs when files are added or removed, with what changed in the details. `details.cancel()` stops it. */
        onValueChange?: (value: File[], details: FileInputValueChangeDetails) => void;
        /** Runs when files fail the checks, after `onValueChange`, with every reason each failed, even when none were accepted. */
        onReject?: (rejected: FileRejection[], details: CommitDetails<FileInputValueChangeReason>) => void;
        /**
         * Holds more than one file. New files join the ones it has, up to
         * `maxFiles` in all. Without it, a new file replaces the one it has.
         * @defaultValue false
         */
        multiple?: boolean;
        /** Picks a whole folder, with every file inside it. Turns on `multiple`. */
        directory?: boolean;
        /** Opens the camera on phones instead of the files: `"user"` for the front camera, `"environment"` for the back one, or `true` for the default one. */
        capture?: boolean | "user" | "environment";
        /** The name the files submit under. Without one, nothing is submitted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Blocks form submission until it holds a file, with the browser's own message. */
        required?: boolean;
        /** Disables it like a native control: the trigger can't be focused or used, drops and pastes are ignored, and nothing is submitted. */
        disabled?: boolean;
        /**
         * What screen readers hear after a change. Return null for nothing.
         * @defaultValue "2 files accepted. 1 file rejected.", or "photo.png removed."
         */
        announcement?: (change: FileInputChange) => string | null | undefined;
        /** Adds and removes files from anywhere. Create one with `createFileInputController()`. */
        controller?: FileInputController;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => Omit<FileRules, "multiple"> & {
        /** The files, to control the file input. */
        value?: File[];
        /**
         * The files at first, when uncontrolled. A form reset returns to them.
         * @defaultValue []
         */
        defaultValue?: File[];
        /** Runs when files are added or removed, with what changed in the details. `details.cancel()` stops it. */
        onValueChange?: (value: File[], details: FileInputValueChangeDetails) => void;
        /** Runs when files fail the checks, after `onValueChange`, with every reason each failed, even when none were accepted. */
        onReject?: (rejected: FileRejection[], details: CommitDetails<FileInputValueChangeReason>) => void;
        /**
         * Holds more than one file. New files join the ones it has, up to
         * `maxFiles` in all. Without it, a new file replaces the one it has.
         * @defaultValue false
         */
        multiple?: boolean;
        /** Picks a whole folder, with every file inside it. Turns on `multiple`. */
        directory?: boolean;
        /** Opens the camera on phones instead of the files: `"user"` for the front camera, `"environment"` for the back one, or `true` for the default one. */
        capture?: boolean | "user" | "environment";
        /** The name the files submit under. Without one, nothing is submitted. */
        name?: string;
        /** The id of a form to belong to, when it isn't inside that form. */
        form?: string;
        /** Blocks form submission until it holds a file, with the browser's own message. */
        required?: boolean;
        /** Disables it like a native control: the trigger can't be focused or used, drops and pastes are ignored, and nothing is submitted. */
        disabled?: boolean;
        /**
         * What screen readers hear after a change. Return null for nothing.
         * @defaultValue "2 files accepted. 1 file rejected.", or "photo.png removed."
         */
        announcement?: (change: FileInputChange) => string | null | undefined;
        /** Adds and removes files from anywhere. Create one with `createFileInputController()`. */
        controller?: FileInputController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: FileInputOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        input: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, {}>;
        trigger: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        dropzone: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputDropzoneProps> & import("../../index.js").BaseSlotProps, NoInfer<FileInputDropzoneState>>;
        list: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, import("../../index.js").BaseSlotProps, NoInfer<FileInputState>>;
        item: import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<FileInputItemProps & {
            value: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemState>>;
        "item-remove": import("../../index.js").SlotDefinition<State, import("./file-input-api.js").FileInputApi, NoInfer<Partial<FileInputItemProps> & {
            value?: string;
        }> & import("../../index.js").BaseSlotProps, NoInfer<FileInputItemRemoveState>>;
    };
};
/**
 * The type of `fileInput`.
 * @stable
 */
interface FileInputPrimitive extends Named<typeof fileInputPrimitive> {
}
/**
 * The file input primitive, with the slots `root`, `input`, `trigger`,
 * `dropzone`, `list`, `item`, `item-remove`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const fileInput: FileInputPrimitive;
export { formatFileSize, relativePath } from "../../foundation/forms/files.js";
export type { FileLike, FileRejection, FileRejectionReason, FileRules, } from "../../foundation/forms/files.js";
export { createFileInputController, fileInput, type FileInputChange, type FileInputChangeOptions, type FileInputController, type FileInputDropzoneProps, type FileInputDropzoneState, type FileInputDropzoneTarget, type FileInputItemProps, type FileInputItemRemoveState, type FileInputItemState, type FileInputOptions, type FileInputPasteTarget, type FileInputPrimitive, type FileInputState, type FileInputTriggerProps, type FileInputValueChangeDetails, type FileInputValueChangeReason, };
export type { FileInputApi } from "./file-input-api.js";
