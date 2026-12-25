import type { Component } from "vue";
import type * as Contract from "./types.ts";

export { default as Workbench } from "./Workbench.vue";
export type { WorkbenchEmits, WorkbenchExposed, WorkbenchLocation, WorkbenchPlace } from "./types.ts";
export type WorkbenchSurface = Contract.WorkbenchSurface<Component>;
export type WorkbenchProps = Contract.WorkbenchProps<Component>;
export type WorkbenchSlots = Contract.WorkbenchSlots<Component>;
