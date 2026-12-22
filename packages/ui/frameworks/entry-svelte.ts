import "../../kit/src/styles/tokens.css";
import { hydrate, mount, unmount } from "svelte";
import type { Component } from "svelte";
import { componentName } from "./entries.ts";
import type { FrameworkEntry } from "./entries.ts";

const modules = import.meta.glob<{ default: Component }>(["./.generated/svelte/components/vitehub/example-*/*.svelte", "./fixtures/*/*.svelte"]);
const load = async (example: string) => (await (modules[`./.generated/svelte/components/vitehub/example-${example}/${componentName(example)}.svelte`] ?? modules[`./fixtures/${example}/${componentName(example)}.svelte`])!()).default;

export const entry: FrameworkEntry = {
  async render(example) {
    const { render } = await import("svelte/server");
    return render(await load(example)).body;
  },
  async mount(example, target, isHydration) {
    const component = (isHydration ? hydrate : mount)(await load(example), { target });
    return () => void unmount(component);
  },
};
