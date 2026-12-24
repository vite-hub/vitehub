import type { Component } from "vue";
import type * as Contract from "./types.ts";

export { default as AppShell } from "./AppShell.vue";
export type { AppShellEmits, AppShellLink, AppShellSlots } from "./types.ts";
export type AppShellItem = Contract.AppShellItem<Component>;
export type AppShellGroup = Contract.AppShellGroup<Component>;
export type AppShellProps = Contract.AppShellProps<Component>;
