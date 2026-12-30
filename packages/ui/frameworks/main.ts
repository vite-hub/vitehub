import { entries } from "./entries.ts";

declare global {
  interface Window {
    frameworks: { ready: boolean; unmount: () => void };
  }
}

window.frameworks = { ready: false, unmount: () => {} };
const query = new URLSearchParams(location.search);
const framework = query.get("framework");
const example = query.get("example");
const target = document.querySelector<HTMLElement>("#app");
if ((framework === "vue" || framework === "react" || framework === "svelte") && example && target) {
  const entry = await entries[framework]();
  window.frameworks.unmount = await entry.mount(example, target, query.get("mode") === "ssr");
  window.frameworks.ready = true;
}
