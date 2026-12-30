"use client";

import { PluginKey } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { Toggle, ToggleIcon } from "@ui-sdk/react/toggle";
import { Toolbar, ToolbarGroup, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { bubbleOptions, isItemActive, isItemDisabled, itemContent, itemName, runItem } from "@vite-hub/ui/editor/core";
import type { EditorHandlers, EditorToolbarItem } from "@vite-hub/ui/editor/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { EditorIcon } from "./icons.tsx";

export function EditorToolbar({ editor, handlers, items }: { editor: Editor; handlers: EditorHandlers; items: EditorToolbarItem[][] }) {
  const [pluginKey] = useState(() => new PluginKey("bubbleMenu"));
  const [visible, setVisible] = useState(false);
  const afterRender = useRef<() => void>(undefined);
  useEditorState({ editor, selector: ({ editor: current }) => (visible ? current?.state : undefined), equalityFn: Object.is });

  const options = useMemo(() => bubbleOptions({ editor, pluginKey, visible: setVisible, afterRender: (run) => { afterRender.current = run; } }), [editor, pluginKey]);
  useEffect(() => {
    const run = afterRender.current;
    afterRender.current = undefined;
    if (visible) run?.();
  }, [visible]);

  return (
    <BubbleMenu editor={editor} pluginKey={pluginKey} options={options} className="vh-editor-toolbar-root" tabIndex={-1}>
      {visible ? (
        <Toolbar aria-label="Formatting" className="vh-editor-toolbar" data-layout="bubble">
          {items.flatMap((group, groupIndex) => [
            <ToolbarGroup key={`group-${groupIndex}`}>
              {group.map((item, index) => {
                const pressed = isItemActive(handlers, editor, item);
                const { icon, label } = pressed && item.items?.length ? itemContent(handlers, editor, item) : item;
                return (
                  <Toggle
                    key={index}
                    data-size="sm"
                    aria-label={itemName(item)}
                    disabled={isItemDisabled(handlers, editor, item)}
                    pressed={pressed}
                    onPressedChange={(_pressed, details) => runItem(handlers, editor, item, details.event ?? new Event("click"))}
                  >
                    {icon ? <ToggleIcon><EditorIcon name={icon} /></ToggleIcon> : null}
                    {label ? <span data-slot="editor-toolbar-label">{label}</span> : null}
                  </Toggle>
                );
              })}
            </ToolbarGroup>,
            groupIndex < items.length - 1 ? <ToolbarSeparator key={`separator-${groupIndex}`} /> : null,
          ])}
        </Toolbar>
      ) : null}
    </BubbleMenu>
  );
}
