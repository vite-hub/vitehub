import "../../kit/src/styles/tokens.css";
import { createApp, createSSRApp } from "vue";
import type { Component } from "vue";
import { examples } from "./.generated/vue.ts";
import type { FrameworkEntry } from "./entries.ts";

const load = async (example: string): Promise<Component> => (await (examples as Record<string, () => Promise<{ default: Component }>>)[example]!()).default;

export const entry: FrameworkEntry = {
  async render(example) {
    const { renderToString } = await import("vue/server-renderer");
    return renderToString(createSSRApp(await load(example)));
  },
  async mount(example, target, hydrate) {
    const app = (hydrate ? createSSRApp : createApp)(await load(example));
    app.mount(target);
    return () => app.unmount();
  },
};
