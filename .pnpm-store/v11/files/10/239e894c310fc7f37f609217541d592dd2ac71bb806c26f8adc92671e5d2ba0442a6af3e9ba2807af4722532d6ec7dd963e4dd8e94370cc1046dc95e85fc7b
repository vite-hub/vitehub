import { type ObservedChange } from "../observe/registry.js";
/**
 * One component as an agent sees it.
 * @stable
 */
type AgentComponent = {
    /** What a step's `ref` and `query`'s `within` take. Stable while the component stays on the page. */
    ref: string;
    /** The component, like `"select"`. */
    component: string;
    /** Its accessible name, from its label or its element. */
    label?: string;
    /** Other text on its row, like the name beside a member's menu. */
    row?: string;
    /** Its value, checked or open state, and more it reports, like `min` and `max`. */
    [state: string]: unknown;
    /** The items it takes, like a radio group's, when they're on the page or few. `query` finds the rest. */
    items?: {
        value: string;
        label: string;
    }[];
    /** How many items it has that `items` leaves out. `query` with `within` lists them. */
    more?: number;
    /** Text it shows, like a dialog's title and description. */
    text?: string[];
    /** Buttons inside it, for `press`, like a dialog's Cancel and Delete. */
    buttons?: string[];
    /** Whether a button's action is running, like a save. */
    pending?: boolean;
    /** Why a button's action failed. */
    error?: string;
    /** The labelled regions it's in, like `"Notifications > Email"`, when another component has its name or it's off the page. */
    section?: string;
    /** What `data-agent-confirm` says it does, when a person must make its change. */
    confirm?: string;
    /** True for a component that left the page, like a closed tab's field, with the state it had. */
    offPage?: boolean;
    /**
     * Where the app writes it, like `"components/header.tsx:24"`. Development builds
     * only, from a `data-review-loc` attribute on it or an element around it, or Svelte's own locations.
     */
    source?: string;
    /** The api methods it takes now. None while it's disabled or read-only. */
    actions: string[];
};
/**
 * A change a call made, as the component's `on<Key>Change` saw it.
 * @stable
 */
type AgentChange = {
    component: string;
    label?: string;
    key: string;
    value: unknown;
};
/**
 * One step for `act`: a component's ref or label, and one of its `actions` with its arguments.
 * @stable
 */
type AgentStep = {
    ref: string;
    action: string;
    args?: unknown[];
};
/**
 * A step an agent asks to run, resolved to its component, for `allow` to decide.
 * @stable
 */
type AgentAction = {
    ref: string;
    component: string;
    label?: string;
    /** One of the component's `actions`, like `"setValue"`, or `"press"` with the button's text, if any, as its argument. */
    action: string;
    args: unknown[];
    /** What `data-agent-confirm` says the step does, when a person must approve it. */
    confirm?: string;
};
/**
 * The page's components for an AI agent, as three methods that are also its
 * tools, with the same names, input and output as `agentTools`: `snapshot`
 * lists what's there with its state, `query` finds components and list
 * items, like a select's, and `act` runs steps through each component's
 * api, many in one go, like setting a select or pressing a dialog's Delete.
 * Every change reports the source `"agent"` to the component's
 * `on<Key>Change`, so the app can tell, and `allow` can refuse a step before
 * it runs. A step on an element inside `data-agent-confirm` needs a person:
 * without `allow` it fails and leaves the change to them, and with `allow`
 * it waits for the answer. Agents never see what's inside
 * `data-agent-hidden`, and values inside `data-agent-secret` read
 * `"[redacted]"`. Create it before the page renders: it hears components as
 * they're made. `registerTools` hands the three to the browser's agent.
 *
 * @example
 * const agent = createAgent({ allow: (step) => (step.confirm ? chat.confirm(step.confirm) : true) })
 * agent.snapshot() // [{ ref: "c1", component: "select", label: "Region", value: null, actions: ["setValue", "setOpen", ...] }]
 * await agent.act({ steps: [{ ref: "Region", action: "setValue", args: ["Frankfurt"] }, { ref: "Create", action: "press" }] })
 * await agent[call.name](call.input) // a model's tool call
 * @stable
 */
declare function createAgent(options?: {
    /**
     * Whether a step may run, given its component. Return false, or a promise
     * of false, to refuse it. `signal` aborts when the step stops waiting, so
     * a confirm the app shows can close.
     */
    allow?: Allow;
    /** How long a step waits for `allow` before it fails, in milliseconds. 5 minutes by default. */
    timeout?: number;
}): {
    /**
     * Every component on the page, as an agent sees it, except an empty one
     * with no name, state or actions, like an unlabelled scroll area, then
     * the ones that left it with `offPage: true` and the state they had, like
     * a closed tab's fields. A long page stops after 100, open popups kept since
     * they're in front of the person, and ends with `{ ref: "more",
     * component: "more", more, use: "query" }`, how many were left out. A
     * page with closed tabs or sections ends with `{ ref: "closed",
     * component: "closed", closed, note }`, their names.
     */
    snapshot: () => AgentComponent[];
    /**
     * Runs steps in order, as the agent, and reports what they changed
     * together. A step names its component by ref, or by its label or row
     * text, whole words regardless of case and accents, so it can reach one
     * an earlier step brought onto the page. Stops at the first step that
     * fails, and says which. A call or a step with the wrong shape, like a
     * value outside `args`, fails before any step runs. When `signal` aborts,
     * a step waiting on `allow` fails as cancelled and later steps don't run.
     */
    act: (input: {
        steps: AgentStep[];
    }, options?: {
        signal?: AbortSignal;
    }) => Promise<{
        appeared: AgentComponent[];
        values: Record<string, unknown>;
        open?: AgentComponent[] | undefined;
        steps: {
            step: number;
            ref: string;
            result?: unknown;
            warning?: string;
            changes?: AgentChange[];
            gone?: string[];
        }[];
        error?: {
            step: number;
            message: string;
        } | undefined;
        ok: boolean;
    }>;
    /**
     * Finds components without listing the page. `text` matches a
     * component's label or row text by whole words, and a list's items, which
     * come back under it; `within` names one list and returns its items,
     * matching `text`, 50 at most, read from its data or the page, with a
     * `note` when they show only while it's open, since a query never opens
     * a list, and `from` skips that many of them, to read past 50; `kind`
     * keeps one kind, like `"select"`; `closed` reads other tabs and closed
     * sections too, opening each to look and going back, and alone lists the
     * whole page.
     */
    query: (input: {
        text?: string;
        within?: string;
        kind?: string;
        closed?: boolean;
        from?: number;
    }) => Promise<AgentComponent[] | {
        error: string;
    }>;
    /**
     * Calls `listener` with every change to a component, from a person or an
     * agent, with its ref, label, reason, source and value before, until the
     * returned function runs. The same as `observe`: a change an interaction
     * commits, like a slider's drag, comes once, when it commits. A change to
     * a component that's hidden, which `snapshot` leaves out, isn't reported,
     * apart from it opening or closing.
     */
    subscribe: (listener: (change: ObservedChange) => void) => () => void;
    /**
     * `agentTools`: what `act`, `query` and `snapshot` take, with a description
     * of each, for an agent that finds the bridge on the page and reads it.
     */
    tools: ({
        name: string;
        description: string;
        inputSchema: {
            type: string;
            properties: {
                steps: {
                    type: string;
                    items: {
                        type: string;
                        properties: {
                            ref: {
                                type: string;
                            };
                            action: {
                                type: string;
                            };
                            args: {
                                type: string;
                                items: {};
                            };
                        };
                        required: string[];
                        additionalProperties: boolean;
                    };
                };
                text?: undefined;
                within?: undefined;
                kind?: undefined;
                closed?: undefined;
                from?: undefined;
            };
            required: string[];
            additionalProperties: boolean;
        };
    } | {
        name: string;
        description: string;
        inputSchema: {
            type: string;
            properties: {
                text: {
                    type: string;
                };
                within: {
                    type: string;
                };
                kind: {
                    type: string;
                };
                closed: {
                    type: string;
                };
                from: {
                    type: string;
                };
                steps?: undefined;
            };
            required?: undefined;
            additionalProperties?: undefined;
        };
    } | {
        name: string;
        description: string;
        inputSchema: {
            type: string;
            properties: {
                steps?: undefined;
                text?: undefined;
                within?: undefined;
                kind?: undefined;
                closed?: undefined;
                from?: undefined;
            };
            required?: undefined;
            additionalProperties?: undefined;
        };
    })[];
};
type Allow = (step: AgentAction, context: {
    signal: AbortSignal;
}) => boolean | Promise<boolean>;
/**
 * Registers an agent's three tools with the browser's own agent through
 * WebMCP, `document.modelContext.registerTool`, where the browser has it, and
 * does nothing where it doesn't. Returns a function that unregisters them.
 *
 * The browser's agent isn't one you wrote, so `allow` is required: it decides
 * each step that agent asks for, after the agent's own `allow`. A step with
 * `confirm` is one the page marked for a person, and `true` answers for them.
 *
 * @example
 * registerTools(agent, { allow: (step) => step.action !== "press" || confirm(`Press ${step.args[0]}?`) })
 * @stable
 */
declare function registerTools(agent: ReturnType<typeof createAgent>, { allow }: {
    allow: Allow;
}): () => void;
/**
 * `createAgent`'s tools as JSON Schema, the shape model APIs and WebMCP take.
 * @stable
 */
declare const agentTools: ({
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            steps: {
                type: string;
                items: {
                    type: string;
                    properties: {
                        ref: {
                            type: string;
                        };
                        action: {
                            type: string;
                        };
                        args: {
                            type: string;
                            items: {};
                        };
                    };
                    required: string[];
                    additionalProperties: boolean;
                };
            };
            text?: undefined;
            within?: undefined;
            kind?: undefined;
            closed?: undefined;
            from?: undefined;
        };
        required: string[];
        additionalProperties: boolean;
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            text: {
                type: string;
            };
            within: {
                type: string;
            };
            kind: {
                type: string;
            };
            closed: {
                type: string;
            };
            from: {
                type: string;
            };
            steps?: undefined;
        };
        required?: undefined;
        additionalProperties?: undefined;
    };
} | {
    name: string;
    description: string;
    inputSchema: {
        type: string;
        properties: {
            steps?: undefined;
            text?: undefined;
            within?: undefined;
            kind?: undefined;
            closed?: undefined;
            from?: undefined;
        };
        required?: undefined;
        additionalProperties?: undefined;
    };
})[];
export { type AgentAction, type AgentChange, type AgentComponent, type AgentStep, agentTools, createAgent, registerTools, };
export type { ObservedChange } from "../observe/registry.js";
