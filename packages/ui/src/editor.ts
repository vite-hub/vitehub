import { type Component, defineComponent, h } from "vue";
import { useUIComponentOverride, type ViteHubUIComponentName } from "./internal/ui-components.ts";
import { UEditorDragHandle, UEditorSuggestionMenu, UEditorToolbar } from "./ui-sdk/editor.ts";

function withOverride<Part extends Component>(name: ViteHubUIComponentName, fallback: Part): Part {
  return defineComponent({
    name: `ViteHub${name}`,
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      const part = useUIComponentOverride(name) ?? fallback;
      return () => h(part, attrs, slots);
    },
  }) as unknown as Part;
}

export const EditorDragHandle = withOverride("UEditorDragHandle", UEditorDragHandle);
export const EditorSuggestionMenu = withOverride("UEditorSuggestionMenu", UEditorSuggestionMenu);
export const EditorToolbar = withOverride("UEditorToolbar", UEditorToolbar);

export { typesetCss } from "comark-ui";
export {
  blobUpload,
  type MarkdownEditorError,
  type MarkdownEditorUpload,
  useMarkdownEditor,
  type UseMarkdownEditorOptions,
  type UseMarkdownEditorReturn,
} from "./internal/markdown-editor.ts";
export {
  createEditorHandlers,
  type EditorHandler,
  type EditorHandlers,
  editorHandlersKey,
  type EditorItem,
  type EditorMenuEntry,
  mapEditorItems,
  type MappedEditorMenuEntry,
} from "./editor/handlers.ts";
export {
  type EditorDragHandleNode,
  type EditorSuggestionMenuItem,
  type EditorToolbarItem,
  type EditorToolbarMenuEntry,
  type EditorToolbarTooltip,
} from "./ui-sdk/editor.ts";
