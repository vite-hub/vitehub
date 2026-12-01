import type { Component, InjectionKey } from "vue";

export type ViteHubUIComponentName =
  | "UBadge"
  | "UButton"
  | "UChatReasoning"
  | "UChatTool"
  | "UCollapsible"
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
