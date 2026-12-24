import type { Component, ComponentProps } from "svelte";
import View from "./PullRequestView.svelte";

export type * from "../types.ts";

// A binding can start undefined. Check for a setter before $bindable creates a
// local value, preserving Svelte's reactive getters and binding setters.
export const PullRequestView: Component<Omit<ComponentProps<typeof View>, "summaryMode">, Record<never, never>, "summary"> = (anchor, props) =>
  View(anchor, new Proxy(props, {
    get(target, key) {
      if (key !== "summaryMode") return Reflect.get(target, key);
      if (Object.getOwnPropertyDescriptor(target, "summary")?.set) return "bound";
      return target.summary === undefined ? "local" : "controlled";
    },
  }));
