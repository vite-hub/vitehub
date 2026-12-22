import type { ChangeSource } from "../../foundation/kernel/details.js";
import type { AgentStep, createAgent } from "./agent.js";
declare const guardedActions: WeakMap<object, (steps: AgentStep[], guard: () => boolean, source: ChangeSource) => ReturnType<ReturnType<typeof createAgent>["act"]>>;
declare const withLook: <T>(ref: string, run: () => T) => T;
declare const isLooking: (ref: string) => boolean;
export { guardedActions, isLooking, withLook };
