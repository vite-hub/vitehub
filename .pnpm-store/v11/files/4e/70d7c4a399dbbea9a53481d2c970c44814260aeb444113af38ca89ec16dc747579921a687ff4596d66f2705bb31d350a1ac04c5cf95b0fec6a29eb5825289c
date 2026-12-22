import type { AgentComponent } from "../agent/agent.js";
import { type ChangeSource } from "../../foundation/kernel/details.js";
import type { AgentSurface, Part, PrimitiveInstance, PropSpec } from "../../foundation/kernel/primitive-types.js";
/**
 * A change a person or an agent made to a component, as `observe` and `agent.subscribe` report it.
 * @stable
 */
type ObservedChange = {
    /** The component's ref, the same as in the agent's `snapshot`, like `"c4"`. */
    ref: string;
    /** The component, like `"select"`. */
    component: string;
    /** The instance's id. */
    id: string;
    /** Its accessible name, from its label or its element. */
    label?: string;
    /** Other text on its row, like the name beside a member's menu. */
    row?: string;
    /** What changed, like `"value"` or `"open"`. */
    key: string;
    /** The new value. `"[redacted]"` for a password, card or one-time-code field, or one inside `data-agent-secret`. */
    value: unknown;
    /**
     * The value before the change, redacted the same way, so a log can undo it.
     * For a change a commit settles, like a slider's drag, the value before the
     * interaction began.
     */
    previous: unknown;
    /** Why it changed, like `"item-press"` or `"escape-key"`. A settled change has its commit's. */
    reason: string;
    /** Who changed it: `"mouse"`, `"touch"`, `"pen"`, `"keyboard"`, `"virtual"`, `"programmatic"` or `"agent"`. */
    source: ChangeSource;
};
type Entry = {
    ref: string;
    id: string;
    key?: string;
    label?: string;
    row?: string;
    sections?: string[];
    listed?: number;
    shown?: boolean;
    seen?: object;
    secret?: boolean;
    offLimits?: boolean;
    component: string;
    agent: AgentSurface | undefined;
    options: Record<string, PropSpec> | undefined;
    controlled: string[] | undefined;
    commits: string[] | undefined;
    started: Map<string, unknown>;
    instance: WeakRef<PrimitiveInstance>;
};
type Bound = Part & {
    el: HTMLElement;
};
declare const entries: Map<string, Entry>;
declare const offPage: Map<string, AgentComponent>;
declare const placeOf: WeakMap<AgentComponent, string[]>;
declare const leftFrom: WeakMap<AgentComponent, number>;
declare const canceled: Map<string, string>;
type Listener = (change: ObservedChange, parts: Bound[]) => void;
declare function retire(entry: Entry): void;
declare function keepOffPage(entry: Entry, seen?: object | undefined): void;
declare const stateKeys: (entry: Entry, state: Record<string, unknown>) => string[];
declare const setterOf: (key: string) => string;
declare function refresh(entry: Entry, parts: Bound[]): boolean;
declare function bound(instance: PrimitiveInstance): Bound[];
declare function ownParts<Each extends Pick<Bound, "key" | "slot" | "props">>(parts: Each[]): Each[];
declare function shownParts(parts: Bound[]): Bound[];
declare function componentLabel(all: Bound[], entry?: Entry): string | undefined;
declare function rowElementOf(parts: Bound[]): Element | undefined;
declare function rowOf(parts: Bound[]): string | undefined;
declare function commitStep(step?: {
    entry: Entry;
    secret: boolean;
}): void;
/** Starts hearing components as they're made. The agent and `observe` both call it. */
declare function install(): void;
/**
 * Calls `listener` with every settled change, or with every step when `live`
 * is true, until the returned function runs.
 */
declare function listen(listener: Listener, live?: boolean): () => void;
/** The bound elements of the component a ref names, in the order they bound. */
declare function elementsOf(ref: string): HTMLElement[];
export { bound, type Bound, canceled, commitStep, componentLabel, elementsOf, entries, type Entry, install, keepOffPage, leftFrom, listen, type ObservedChange, offPage, ownParts, placeOf, refresh, retire, rowElementOf, rowOf, setterOf, shownParts, stateKeys, };
