import { defineComponent, h, type PropType } from "vue";
import { type WorkspaceCursor, workspaceLanguage } from "../internal/workspace-parts-core.ts";

export { type WorkspaceCursor, workspaceLanguage };

/**
 * The status line under the editor: the cursor line and column, the language of the open file, and the indentation.
 * Put it in the `status` slot of `WorkspaceShell`, which makes the line 24px high.
 */
export const WorkspaceStatus = defineComponent({
  name: "WorkspaceStatus",
  props: {
    /** The path of the open file. It names the language. */
    path: { required: true, type: String },
    /** The cursor, from the `cursor` event of `WorkspaceEditor`. */
    cursor: { default: () => ({ column: 1, line: 1 }), type: Object as PropType<WorkspaceCursor> },
    /** The language name. By default it comes from the file extension. */
    language: { default: undefined, type: String },
    /** The indentation: a number of spaces, or `"tab"`. */
    indent: { default: 2, type: [Number, String] as PropType<number | "tab"> },
  },
  setup(props, { slots }) {
    return () => {
      const language = props.language ?? workspaceLanguage(props.path);
      const indent = props.indent === "tab" ? "Tabs" : `Spaces: ${props.indent}`;
      return h("div", { class: "vh-ws-status-items" }, [
        h("span", { class: "vh-ws-status-cursor" }, [
          h("span", { "aria-hidden": "true" }, `Ln ${props.cursor.line}, Col ${props.cursor.column}`),
          h("span", { class: "vh-ws-sr-only" }, `Line ${props.cursor.line}, column ${props.cursor.column}`),
        ]),
        h("span", { title: language }, language),
        h("span", { title: indent }, indent),
        slots.default ? [h("span", { class: "vh-ws-status-spacer" }), slots.default()] : undefined,
      ]);
    };
  },
});
