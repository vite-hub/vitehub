import { type ChangeDetails } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Where the image is: no image, loading, loaded, or failed.
 * @stable
 */
type AvatarLoadingStatus = "idle" | "loading" | "loaded" | "error";
/**
 * Why the image's loading status changed.
 * @stable
 */
type AvatarLoadingStatusChangeReason = "image-load" | "image-error" | "src-change";
/**
 * The options `avatar` takes. A component takes them as props on its root.
 * @stable
 */
type AvatarOptions = {
    /**
     * Runs when the image's loading status changes: `"loading"` when it gets a
     * source, `"loaded"`, `"error"`, and `"idle"` when it leaves the page.
     * `details.reason` says why, and `details.event` is the image's `load` or
     * `error` event, or undefined when the status was known at once, like for a
     * cached image.
     */
    onLoadingStatusChange?: (status: AvatarLoadingStatus, details: ChangeDetails<AvatarLoadingStatusChangeReason>) => void;
} & PrimitiveOptions;
type AvatarInternalOptions = AvatarOptions & {
    fallbackDelay?: number;
};
/**
 * The props the `fallback` slot of `avatar` takes.
 * @stable
 */
type AvatarFallbackProps = {
    /**
     * How long to wait, in milliseconds, before showing the fallback, so a fast
     * image appears without the fallback flashing first. Without one, the
     * fallback shows at once, server markup included.
     * @defaultValue 0
     */
    delay?: number;
};
/**
 * What `render` functions and state-based class names receive.
 * @stable
 */
type AvatarState = {
    /** Where the image is: `"idle"`, `"loading"`, `"loaded"` or `"error"`. */
    loadingStatus: AvatarLoadingStatus;
};
type State = AvatarState & {
    delayElapsed: boolean;
};
declare const avatarPrimitive: ((initialOptions: {
    /**
     * Runs when the image's loading status changes: `"loading"` when it gets a
     * source, `"loaded"`, `"error"`, and `"idle"` when it leaves the page.
     * `details.reason` says why, and `details.event` is the image's `load` or
     * `error` event, or undefined when the status was known at once, like for a
     * cached image.
     */
    onLoadingStatusChange?: (status: AvatarLoadingStatus, details: ChangeDetails<AvatarLoadingStatusChangeReason>) => void;
} & PrimitiveOptions & {
    fallbackDelay?: number;
} & {
    id: string;
}) => {
    types: {
        options: AvatarInternalOptions;
        state: State;
        api: {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        };
        slots: {
            root: import("../../index.js").SlotDefinition<State, {
                internal: {
                    watchImage(img: HTMLImageElement): () => void;
                    watchImageRemoval(root: HTMLElement): () => void;
                    startDelay(): () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
            image: import("../../index.js").SlotDefinition<State, {
                internal: {
                    watchImage(img: HTMLImageElement): () => void;
                    watchImageRemoval(root: HTMLElement): () => void;
                    startDelay(): () => void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
            fallback: import("../../index.js").SlotDefinition<State, {
                internal: {
                    watchImage(img: HTMLImageElement): () => void;
                    watchImageRemoval(root: HTMLElement): () => void;
                    startDelay(): () => void;
                };
            }, NoInfer<AvatarFallbackProps> & import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        internal: {
            watchImage(img: HTMLImageElement): () => void;
            watchImageRemoval(root: HTMLElement): () => void;
            startDelay(): () => void;
        };
    };
    part: <S extends "image" | "root" | "fallback">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
        image: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
        fallback: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, NoInfer<AvatarFallbackProps> & import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, {
        internal: {
            watchImage(img: HTMLImageElement): () => void;
            watchImageRemoval(root: HTMLElement): () => void;
            startDelay(): () => void;
        };
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
        image: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
        fallback: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, NoInfer<AvatarFallbackProps> & import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        internal: {
            watchImage(img: HTMLImageElement): () => void;
            watchImageRemoval(root: HTMLElement): () => void;
            startDelay(): () => void;
        };
    }>) => void;
    preview(next: {
        /**
         * Runs when the image's loading status changes: `"loading"` when it gets a
         * source, `"loaded"`, `"error"`, and `"idle"` when it leaves the page.
         * `details.reason` says why, and `details.event` is the image's `load` or
         * `error` event, or undefined when the status was known at once, like for a
         * cached image.
         */
        onLoadingStatusChange?: (status: AvatarLoadingStatus, details: ChangeDetails<AvatarLoadingStatusChangeReason>) => void;
    } & PrimitiveOptions & {
        fallbackDelay?: number;
    } & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /**
         * Runs when the image's loading status changes: `"loading"` when it gets a
         * source, `"loaded"`, `"error"`, and `"idle"` when it leaves the page.
         * `details.reason` says why, and `details.event` is the image's `load` or
         * `error` event, or undefined when the status was known at once, like for a
         * cached image.
         */
        onLoadingStatusChange?: (status: AvatarLoadingStatus, details: ChangeDetails<AvatarLoadingStatusChangeReason>) => void;
    } & PrimitiveOptions & {
        fallbackDelay?: number;
    } & {
        id: string;
    }): void;
    startState: (next: {
        /**
         * Runs when the image's loading status changes: `"loading"` when it gets a
         * source, `"loaded"`, `"error"`, and `"idle"` when it leaves the page.
         * `details.reason` says why, and `details.event` is the image's `load` or
         * `error` event, or undefined when the status was known at once, like for a
         * cached image.
         */
        onLoadingStatusChange?: (status: AvatarLoadingStatus, details: ChangeDetails<AvatarLoadingStatusChangeReason>) => void;
    } & PrimitiveOptions & {
        fallbackDelay?: number;
    } & {
        id: string;
    }) => State;
    follow(current: () => {
        /**
         * Runs when the image's loading status changes: `"loading"` when it gets a
         * source, `"loaded"`, `"error"`, and `"idle"` when it leaves the page.
         * `details.reason` says why, and `details.event` is the image's `load` or
         * `error` event, or undefined when the status was known at once, like for a
         * cached image.
         */
        onLoadingStatusChange?: (status: AvatarLoadingStatus, details: ChangeDetails<AvatarLoadingStatusChangeReason>) => void;
    } & PrimitiveOptions & {
        fallbackDelay?: number;
    } & {
        id: string;
    }): (state?: State, before?: AvatarInternalOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
        image: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
        fallback: import("../../index.js").SlotDefinition<State, {
            internal: {
                watchImage(img: HTMLImageElement): () => void;
                watchImageRemoval(root: HTMLElement): () => void;
                startDelay(): () => void;
            };
        }, NoInfer<AvatarFallbackProps> & import("../../index.js").BaseSlotProps, NoInfer<AvatarState>>;
    };
};
/**
 * The type of `avatar`.
 * @stable
 */
interface AvatarPrimitive extends Named<typeof avatarPrimitive> {
}
/**
 * The avatar primitive, with the slots `root`, `image`, `fallback`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const avatar: AvatarPrimitive;
export { avatar, type AvatarFallbackProps, type AvatarLoadingStatus, type AvatarLoadingStatusChangeReason, type AvatarOptions, type AvatarPrimitive, type AvatarState, };
