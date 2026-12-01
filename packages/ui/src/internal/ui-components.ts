import { type Component, getCurrentInstance, inject, type InjectionKey } from "vue";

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

export type ViteHubUIComponents = Partial<Record<ViteHubUIComponentName, Component>>;

export const uiComponentsKey: InjectionKey<ViteHubUIComponents> = Symbol("ViteHubUIComponents");

export function useUIComponentOverride(name: ViteHubUIComponentName): Component | undefined {
  return inject(uiComponentsKey, undefined)?.[name] ?? getCurrentInstance()?.appContext.components[name];
}
