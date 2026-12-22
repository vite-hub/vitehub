import { type PaginationRangeItem } from "./pagination-range.js";
import type { ChangeDetails, ChangeOptions } from "../../foundation/kernel/details.js";
import type { Named, PrimitiveOptions } from "../../foundation/kernel/primitive-types.js";
/**
 * Why a pagination's page wants to change.
 * @stable
 */
type PaginationPageChangeReason = "item-press" | "previous-press" | "next-press" | "first-press" | "last-press" | "imperative";
/**
 * Options for every write method on a controller.
 * @stable
 */
type PaginationChangeOptions = ChangeOptions<PaginationPageChangeReason>;
/**
 * Pages a pagination from anywhere. Pass it as the `controller` option.
 * @stable
 */
declare function createPaginationController(): {
    /** The current page, from 1. */
    getPage: () => number;
    /** How many pages there are. */
    getPageCount: () => number;
    /** Goes to a page, clamped to the range. Returns false when canceled or already there. */
    setPage: (page: number, options?: PaginationChangeOptions) => boolean;
    /** Goes to the next page. Returns false on the last page. */
    next: (options?: PaginationChangeOptions) => boolean;
    /** Goes to the previous page. Returns false on the first page. */
    previous: (options?: PaginationChangeOptions) => boolean;
    /** Goes to the first page. */
    first: (options?: PaginationChangeOptions) => boolean;
    /** Goes to the last page. */
    last: (options?: PaginationChangeOptions) => boolean;
};
/**
 * A controller from `createPaginationController()`. Pass it as the
 * `controller` option.
 * @stable
 */
type PaginationController = ReturnType<typeof createPaginationController>;
/**
 * The options `pagination` takes. A component takes them as props on its root.
 * @stable
 */
type PaginationOptions = {
    /** The current page, from 1. Pass it to control the pagination. */
    page?: number;
    /**
     * The page it starts on, when uncontrolled.
     * @defaultValue 1
     */
    defaultPage?: number;
    /**
     * Runs when the page wants to change: a page link (`"item-press"`), the
     * Previous, Next, First or Last part, or a controller (`"imperative"`).
     * `details.cancel()` keeps the page, and stops a link from navigating.
     */
    onPageChange?: (page: number, details: ChangeDetails<PaginationPageChangeReason>) => void;
    /** How many pages there are. Or pass `total` and `pageSize`. */
    pageCount?: number;
    /** How many items there are, for `pageCount` from `pageSize`. */
    total?: number;
    /**
     * How many items fit on a page, with `total`.
     * @defaultValue 10
     */
    pageSize?: number;
    /**
     * How many pages show on each side of the current one.
     * @defaultValue 1
     */
    siblings?: number;
    /**
     * How many pages always show at each end.
     * @defaultValue 1
     */
    boundaries?: number;
    /**
     * The URL of a page. With it, parts are links: they navigate, open in a new
     * tab with a modifier key, and work before JavaScript loads. Without it, they're buttons.
     */
    getHref?: (page: number) => string;
    /**
     * Whether every page and step does nothing, like a step at its end. A controller still pages it.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Pages it from anywhere. Create one with `createPaginationController()`. */
    controller?: PaginationController;
} & PrimitiveOptions;
/**
 * What `render` functions and state-based class names of Pagination and PaginationList receive.
 * @stable
 */
type PaginationState = {
    /** The current page, from 1. */
    page: number;
    /** How many pages there are. */
    pageCount: number;
    /** The pages to show, with an ellipsis for each gap. Render a PaginationLink or a PaginationEllipsis for each. */
    items: PaginationRangeItem[];
};
/**
 * What `render` functions and state-based class names of PaginationLink receive.
 * @stable
 */
type PaginationLinkState = {
    /** The page it goes to, from its `page` prop. */
    page: number;
    /** Whether it's the current page. */
    current: boolean;
};
/**
 * What `render` functions and state-based class names of PaginationPrevious, PaginationNext, PaginationFirst and PaginationLast receive.
 * @stable
 */
type PaginationStepState = {
    /** The page it goes to. */
    page: number;
    /** Whether it's at the end it goes to, or the pagination is disabled, so it does nothing. */
    disabled: boolean;
};
/**
 * The props the `link` slot of `pagination` takes.
 * @stable
 */
type PaginationLinkProps = {
    /** The page the link goes to, from 1. */
    page: number;
};
type State = {
    page: number;
    pageCount: number;
    siblings: number;
    boundaries: number;
    getHref: ((page: number) => string) | undefined;
    disabled: boolean;
    held: {
        step: Step;
        page: number;
    } | null;
};
type Step = "previous" | "next" | "first" | "last";
declare const paginationPrimitive: ((initialOptions: {
    /** The current page, from 1. Pass it to control the pagination. */
    page?: number;
    /**
     * The page it starts on, when uncontrolled.
     * @defaultValue 1
     */
    defaultPage?: number;
    /**
     * Runs when the page wants to change: a page link (`"item-press"`), the
     * Previous, Next, First or Last part, or a controller (`"imperative"`).
     * `details.cancel()` keeps the page, and stops a link from navigating.
     */
    onPageChange?: (page: number, details: ChangeDetails<PaginationPageChangeReason>) => void;
    /** How many pages there are. Or pass `total` and `pageSize`. */
    pageCount?: number;
    /** How many items there are, for `pageCount` from `pageSize`. */
    total?: number;
    /**
     * How many items fit on a page, with `total`.
     * @defaultValue 10
     */
    pageSize?: number;
    /**
     * How many pages show on each side of the current one.
     * @defaultValue 1
     */
    siblings?: number;
    /**
     * How many pages always show at each end.
     * @defaultValue 1
     */
    boundaries?: number;
    /**
     * The URL of a page. With it, parts are links: they navigate, open in a new
     * tab with a modifier key, and work before JavaScript loads. Without it, they're buttons.
     */
    getHref?: (page: number) => string;
    /**
     * Whether every page and step does nothing, like a step at its end. A controller still pages it.
     * @defaultValue false
     */
    disabled?: boolean;
    /** Pages it from anywhere. Create one with `createPaginationController()`. */
    controller?: PaginationController;
} & PrimitiveOptions & {
    id: string;
}) => {
    types: {
        options: PaginationOptions;
        state: State;
        api: {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        };
        slots: {
            root: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
            list: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
            item: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, {}>;
            link: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, NoInfer<PaginationLinkProps> & import("../../index.js").BaseSlotProps, NoInfer<PaginationLinkState>>;
            previous: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
            next: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
            first: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
            last: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
            ellipsis: import("../../index.js").SlotDefinition<State, {
                getPage: () => number;
                getPageCount: () => number;
                setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
                next: ({ reason, event }?: PaginationChangeOptions) => boolean;
                previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
                first: ({ reason, event }?: PaginationChangeOptions) => boolean;
                last: ({ reason, event }?: PaginationChangeOptions) => boolean;
                internal: {
                    items: () => PaginationRangeItem[];
                    press(slot: "link" | Step, target: {
                        page: number;
                        disabled?: boolean;
                    }, event: Event | undefined, el: HTMLElement | undefined): void;
                };
            }, import("../../index.js").BaseSlotProps, {}>;
        };
    };
    name: string;
    id: string;
    get: () => State;
    subscribe: (listener: import("../../index.js").Listener) => () => void;
    readonly api: {
        getPage: () => number;
        getPageCount: () => number;
        setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
        next: ({ reason, event }?: PaginationChangeOptions) => boolean;
        previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
        first: ({ reason, event }?: PaginationChangeOptions) => boolean;
        last: ({ reason, event }?: PaginationChangeOptions) => boolean;
        internal: {
            items: () => PaginationRangeItem[];
            press(slot: "link" | Step, target: {
                page: number;
                disabled?: boolean;
            }, event: Event | undefined, el: HTMLElement | undefined): void;
        };
    };
    part: <S extends "link" | "list" | "root" | "first" | "item" | "next" | "previous" | "last" | "ellipsis">(slot: S, props?: import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
        list: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
        item: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
        link: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, NoInfer<PaginationLinkProps> & import("../../index.js").BaseSlotProps, NoInfer<PaginationLinkState>>;
        previous: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        next: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        first: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        last: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        ellipsis: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
    }[S]>, rendering?: boolean) => import("../../index.js").Part<State, {
        getPage: () => number;
        getPageCount: () => number;
        setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
        next: ({ reason, event }?: PaginationChangeOptions) => boolean;
        previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
        first: ({ reason, event }?: PaginationChangeOptions) => boolean;
        last: ({ reason, event }?: PaginationChangeOptions) => boolean;
        internal: {
            items: () => PaginationRangeItem[];
            press(slot: "link" | Step, target: {
                page: number;
                disabled?: boolean;
            }, event: Event | undefined, el: HTMLElement | undefined): void;
        };
    }, import("../../index.js").SlotProps<{
        root: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
        list: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
        item: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
        link: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, NoInfer<PaginationLinkProps> & import("../../index.js").BaseSlotProps, NoInfer<PaginationLinkState>>;
        previous: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        next: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        first: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        last: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        ellipsis: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
    }[S]>>;
    use: (feature: import("../../index.js").Feature<{
        getPage: () => number;
        getPageCount: () => number;
        setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
        next: ({ reason, event }?: PaginationChangeOptions) => boolean;
        previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
        first: ({ reason, event }?: PaginationChangeOptions) => boolean;
        last: ({ reason, event }?: PaginationChangeOptions) => boolean;
        internal: {
            items: () => PaginationRangeItem[];
            press(slot: "link" | Step, target: {
                page: number;
                disabled?: boolean;
            }, event: Event | undefined, el: HTMLElement | undefined): void;
        };
    }>) => void;
    preview(next: {
        /** The current page, from 1. Pass it to control the pagination. */
        page?: number;
        /**
         * The page it starts on, when uncontrolled.
         * @defaultValue 1
         */
        defaultPage?: number;
        /**
         * Runs when the page wants to change: a page link (`"item-press"`), the
         * Previous, Next, First or Last part, or a controller (`"imperative"`).
         * `details.cancel()` keeps the page, and stops a link from navigating.
         */
        onPageChange?: (page: number, details: ChangeDetails<PaginationPageChangeReason>) => void;
        /** How many pages there are. Or pass `total` and `pageSize`. */
        pageCount?: number;
        /** How many items there are, for `pageCount` from `pageSize`. */
        total?: number;
        /**
         * How many items fit on a page, with `total`.
         * @defaultValue 10
         */
        pageSize?: number;
        /**
         * How many pages show on each side of the current one.
         * @defaultValue 1
         */
        siblings?: number;
        /**
         * How many pages always show at each end.
         * @defaultValue 1
         */
        boundaries?: number;
        /**
         * The URL of a page. With it, parts are links: they navigate, open in a new
         * tab with a modifier key, and work before JavaScript loads. Without it, they're buttons.
         */
        getHref?: (page: number) => string;
        /**
         * Whether every page and step does nothing, like a step at its end. A controller still pages it.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Pages it from anywhere. Create one with `createPaginationController()`. */
        controller?: PaginationController;
    } & PrimitiveOptions & {
        id: string;
    }, rendering?: boolean): State | undefined;
    readonly derives: boolean;
    view<T>(state: State, read: () => T, around?: Record<string, object>): T;
    setOptions(next: {
        /** The current page, from 1. Pass it to control the pagination. */
        page?: number;
        /**
         * The page it starts on, when uncontrolled.
         * @defaultValue 1
         */
        defaultPage?: number;
        /**
         * Runs when the page wants to change: a page link (`"item-press"`), the
         * Previous, Next, First or Last part, or a controller (`"imperative"`).
         * `details.cancel()` keeps the page, and stops a link from navigating.
         */
        onPageChange?: (page: number, details: ChangeDetails<PaginationPageChangeReason>) => void;
        /** How many pages there are. Or pass `total` and `pageSize`. */
        pageCount?: number;
        /** How many items there are, for `pageCount` from `pageSize`. */
        total?: number;
        /**
         * How many items fit on a page, with `total`.
         * @defaultValue 10
         */
        pageSize?: number;
        /**
         * How many pages show on each side of the current one.
         * @defaultValue 1
         */
        siblings?: number;
        /**
         * How many pages always show at each end.
         * @defaultValue 1
         */
        boundaries?: number;
        /**
         * The URL of a page. With it, parts are links: they navigate, open in a new
         * tab with a modifier key, and work before JavaScript loads. Without it, they're buttons.
         */
        getHref?: (page: number) => string;
        /**
         * Whether every page and step does nothing, like a step at its end. A controller still pages it.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Pages it from anywhere. Create one with `createPaginationController()`. */
        controller?: PaginationController;
    } & PrimitiveOptions & {
        id: string;
    }): void;
    startState: (next: {
        /** The current page, from 1. Pass it to control the pagination. */
        page?: number;
        /**
         * The page it starts on, when uncontrolled.
         * @defaultValue 1
         */
        defaultPage?: number;
        /**
         * Runs when the page wants to change: a page link (`"item-press"`), the
         * Previous, Next, First or Last part, or a controller (`"imperative"`).
         * `details.cancel()` keeps the page, and stops a link from navigating.
         */
        onPageChange?: (page: number, details: ChangeDetails<PaginationPageChangeReason>) => void;
        /** How many pages there are. Or pass `total` and `pageSize`. */
        pageCount?: number;
        /** How many items there are, for `pageCount` from `pageSize`. */
        total?: number;
        /**
         * How many items fit on a page, with `total`.
         * @defaultValue 10
         */
        pageSize?: number;
        /**
         * How many pages show on each side of the current one.
         * @defaultValue 1
         */
        siblings?: number;
        /**
         * How many pages always show at each end.
         * @defaultValue 1
         */
        boundaries?: number;
        /**
         * The URL of a page. With it, parts are links: they navigate, open in a new
         * tab with a modifier key, and work before JavaScript loads. Without it, they're buttons.
         */
        getHref?: (page: number) => string;
        /**
         * Whether every page and step does nothing, like a step at its end. A controller still pages it.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Pages it from anywhere. Create one with `createPaginationController()`. */
        controller?: PaginationController;
    } & PrimitiveOptions & {
        id: string;
    }) => State;
    follow(current: () => {
        /** The current page, from 1. Pass it to control the pagination. */
        page?: number;
        /**
         * The page it starts on, when uncontrolled.
         * @defaultValue 1
         */
        defaultPage?: number;
        /**
         * Runs when the page wants to change: a page link (`"item-press"`), the
         * Previous, Next, First or Last part, or a controller (`"imperative"`).
         * `details.cancel()` keeps the page, and stops a link from navigating.
         */
        onPageChange?: (page: number, details: ChangeDetails<PaginationPageChangeReason>) => void;
        /** How many pages there are. Or pass `total` and `pageSize`. */
        pageCount?: number;
        /** How many items there are, for `pageCount` from `pageSize`. */
        total?: number;
        /**
         * How many items fit on a page, with `total`.
         * @defaultValue 10
         */
        pageSize?: number;
        /**
         * How many pages show on each side of the current one.
         * @defaultValue 1
         */
        siblings?: number;
        /**
         * How many pages always show at each end.
         * @defaultValue 1
         */
        boundaries?: number;
        /**
         * The URL of a page. With it, parts are links: they navigate, open in a new
         * tab with a modifier key, and work before JavaScript loads. Without it, they're buttons.
         */
        getHref?: (page: number) => string;
        /**
         * Whether every page and step does nothing, like a step at its end. A controller still pages it.
         * @defaultValue false
         */
        disabled?: boolean;
        /** Pages it from anywhere. Create one with `createPaginationController()`. */
        controller?: PaginationController;
    } & PrimitiveOptions & {
        id: string;
    }): (state?: State, before?: PaginationOptions | undefined) => Partial<State> | undefined;
    destroy(): void;
}) & {
    options: Record<string, import("../../index.js").PropSpec> | undefined;
    slots: {
        root: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
        list: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationState>>;
        item: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
        link: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, NoInfer<PaginationLinkProps> & import("../../index.js").BaseSlotProps, NoInfer<PaginationLinkState>>;
        previous: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        next: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        first: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        last: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, NoInfer<PaginationStepState>>;
        ellipsis: import("../../index.js").SlotDefinition<State, {
            getPage: () => number;
            getPageCount: () => number;
            setPage: (page: number, { reason, event }?: PaginationChangeOptions) => boolean;
            next: ({ reason, event }?: PaginationChangeOptions) => boolean;
            previous: ({ reason, event }?: PaginationChangeOptions) => boolean;
            first: ({ reason, event }?: PaginationChangeOptions) => boolean;
            last: ({ reason, event }?: PaginationChangeOptions) => boolean;
            internal: {
                items: () => PaginationRangeItem[];
                press(slot: "link" | Step, target: {
                    page: number;
                    disabled?: boolean;
                }, event: Event | undefined, el: HTMLElement | undefined): void;
            };
        }, import("../../index.js").BaseSlotProps, {}>;
    };
};
/**
 * The type of `pagination`.
 * @stable
 */
interface PaginationPrimitive extends Named<typeof paginationPrimitive> {
}
/**
 * The pagination primitive, with the slots `root`, `list`, `item`, `link`,
 * `previous`, `next`, `first`, `last`, `ellipsis`.
 * Render it with an adapter's `usePrimitive`, or compose it inside your own
 * primitive.
 * @stable
 */
declare const pagination: PaginationPrimitive;
export { createPaginationController, pagination, type PaginationChangeOptions, type PaginationController, type PaginationLinkProps, type PaginationLinkState, type PaginationOptions, type PaginationPageChangeReason, type PaginationPrimitive, type PaginationState, type PaginationStepState, };
export { paginationRange, type PaginationRangeItem, type PaginationRangeOptions, } from "./pagination-range.js";
