import { type Component, defineAsyncComponent } from "vue";
import { useUIComponentOverride, type ViteHubUIComponentName } from "./ui-components.ts";

export { uiComponentsKey, type ViteHubUIComponentName, type ViteHubUIComponents } from "./ui-components.ts";

type DefaultComponentName = Exclude<ViteHubUIComponentName, `UEditor${string}`>;

function uiSdk(name: DefaultComponentName): Component {
  return defineAsyncComponent({ loader: () => import("../ui-sdk/components.ts").then(parts => parts.uiSdkComponents[name]), suspensible: false });
}

const defaults = new Map<DefaultComponentName, Component>();

/**
 * The component that a part renders for `name`: the one given to `createViteHubUI({ components })`, else one that the
 * app registered globally under that name, else the ui-sdk one from `uiSdkComponents`. Call it in `setup()`.
 */
export function useUIComponent(name: DefaultComponentName): Component {
  const own = useUIComponentOverride(name);
  if (own) return own;
  const component = defaults.get(name) ?? uiSdk(name);
  defaults.set(name, component);
  return component;
}
