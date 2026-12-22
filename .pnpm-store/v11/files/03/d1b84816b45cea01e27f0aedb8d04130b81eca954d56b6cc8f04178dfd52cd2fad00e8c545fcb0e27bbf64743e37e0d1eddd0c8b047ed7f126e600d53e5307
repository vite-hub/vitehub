import { type ChangeSource } from "./details.js";
import type { PrimitiveContext, ReasonFor } from "./primitive-types.js";
type InputSource = (reason: string, event?: Event) => ChangeSource;
type LogContext = {
    id: string;
    label: string;
    options: () => unknown;
};
declare function changeFrom<Options, State extends object>(context: PrimitiveContext<Options, State, any>, source: InputSource): <Key extends keyof State & string>(key: Key, value: State[Key], details: {
    reason: ReasonFor<Options, Key>;
    event?: Event | undefined;
    source?: ChangeSource;
    [extra: string]: unknown;
}) => boolean;
declare function commitFrom(context: LogContext, source: InputSource): (key: string, value: unknown, details: {
    reason: string;
    event?: Event;
    [extra: string]: unknown;
}) => void;
/**
 * Records a state write that isn't a change anyone can refuse, like an action
 * going pending: the devtools see it, and `debug` logs it. Pass `source` when
 * an event explains it.
 */
declare function log(context: LogContext, key: string, value: unknown, details: {
    reason: string;
    source?: ChangeSource;
}): void;
export { changeFrom, commitFrom, log };
