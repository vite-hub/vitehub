import type { Component, ComponentProps } from "svelte";
import View from "./PullRequestView.svelte";

export type * from "../types.ts";

// A binding can start undefined. Check presence before $bindable creates a
// local value, preserving Svelte's reactive getters and binding setters.
export const PullRequestView: Component<Omit<ComponentProps<typeof View>, "hasSummary">, Record<never, never>, "summary"> = (anchor, props) =>
  View(anchor, new Proxy(props, {
    get(target, key) {
      return key === "hasSummary" ? "summary" in target : Reflect.get(target, key);
    },
  }));
