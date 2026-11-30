import { type Component, defineAsyncComponent, getCurrentInstance, inject, type InjectionKey } from "vue";

/** The names of the components that the styled parts render. They are Nuxt UI's names, so a Nuxt UI app can pass its own. */
export type ViteHubUIComponentName =
  | "UButton"
  | "UDropdownMenu"
  | "UEditorDragHandle"
  | "UEditorSuggestionMenu"
  | "UEditorToolbar"
  | "UIcon"
  | "UInput"
  | "UModal"
  | "UTabs"
  | "UTooltip";

/** Components that replace the ui-sdk ones in the parts, by name. Give them to `createViteHubUI({ components })`. */
export type ViteHubUIComponents = Partial<Record<ViteHubUIComponentName, Component>>;

export const uiComponentsKey: InjectionKey<ViteHubUIComponents> = Symbol("ViteHubUIComponents");

// The ui-sdk set loads on first render, so an entry that never renders a part, or that passes its own components,
// never loads it.
function uiSdk(name: ViteHubUIComponentName): Component {
  return defineAsyncComponent({ loader: () => import("../ui-sdk/components.ts").then(parts => parts.uiSdkComponents[name]), suspensible: false });
}

const defaults = new Map<ViteHubUIComponentName, Component>();

/**
 * The component that a part renders for `name`: the one given to `createViteHubUI({ components })`, else one that the
 * app registered globally under that name, else the ui-sdk one from `uiSdkComponents`. Call it in `setup()`.
 */
export function useUIComponent(name: ViteHubUIComponentName): Component {
  const own = inject(uiComponentsKey, undefined)?.[name] ?? getCurrentInstance()?.appContext.components[name];
  if (own) return own;
  const component = defaults.get(name) ?? uiSdk(name);
  defaults.set(name, component);
  return component;
}
