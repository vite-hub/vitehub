import "../../kit/src/styles/tokens.css";
import { createElement, StrictMode } from "react";
import type { ComponentType } from "react";
import { componentName } from "./entries.ts";
import type { FrameworkEntry } from "./entries.ts";

const modules = import.meta.glob<Record<string, ComponentType>>(["./.generated/react/components/vitehub/example-*/*.tsx", "./fixtures/*/*.tsx"]);
const load = async (example: string) => (await (modules[`./.generated/react/components/vitehub/example-${example}/${componentName(example)}.tsx`] ?? modules[`./fixtures/${example}/${componentName(example)}.tsx`])!())[componentName(example)]!;

const caught = { onCaughtError() {} };

export const entry: FrameworkEntry = {
  async render(example) {
    const { renderToReadableStream } = await import("react-dom/server");
    const stream = await renderToReadableStream(createElement(StrictMode, null, createElement(await load(example))));
    await stream.allReady;
    return new Response(stream).text();
  },
  async mount(example, target, hydrate) {
    const { createRoot, hydrateRoot } = await import("react-dom/client");
    const { flushSync } = await import("react-dom");
    const element = createElement(StrictMode, null, createElement(await load(example)));
    const root = flushSync(() => {
      if (hydrate) return hydrateRoot(target, element, caught);
      const created = createRoot(target, caught);
      created.render(element);
      return created;
    });
    return () => root.unmount();
  },
};
