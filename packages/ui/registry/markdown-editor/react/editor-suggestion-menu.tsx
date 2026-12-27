"use client";

import type { Editor } from "@tiptap/react";
import { TriggerMenu, TriggerMenuContent, TriggerMenuGroup, TriggerMenuGroupLabel, TriggerMenuItem, TriggerMenuItemIcon, TriggerMenuList, TriggerMenuSeparator, TriggerMenuStatus } from "@ui-sdk/react/trigger-menu";
import type { TextEditorAdapter } from "@ui-sdk/react/trigger-menu";
import { runSuggestion, suggestionGroups, suggestionTrigger, tiptapAdapter } from "@vite-hub/ui/editor/core";
import type { EditorHandlers, EditorSuggestionMenuItem } from "@vite-hub/ui/editor/core";
import { Fragment, useEffect, useMemo, useState } from "react";
import { EditorIcon } from "./icons.tsx";

const triggers = [suggestionTrigger("/")];

export function EditorSuggestionMenu({ editor, handlers, items }: { editor: Editor; handlers: EditorHandlers; items: EditorSuggestionMenuItem[] }) {
  const [query, setQuery] = useState("");
  const [adapter, setAdapter] = useState<TextEditorAdapter>();
  useEffect(() => {
    if (!editor.isDestroyed) setAdapter(tiptapAdapter(editor));
  }, [editor]);

  const shown = useMemo(() => suggestionGroups({ items, query, filterFields: ["label"], limit: 42 }), [items, query]);

  return (
    <TriggerMenu
      editor={adapter}
      loop
      triggers={triggers}
      onQueryChange={setQuery}
      onSelect={(value, details) => {
        details.preventDefault();
        runSuggestion(editor, handlers, shown.flat, value, details.match);
      }}
    >
      <TriggerMenuStatus className="vh-editor-suggestion-menu__status" />
      <TriggerMenuContent align="start" className="vh-editor-suggestion-menu" collisionPadding={8} side="bottom" sideOffset={8}>
        <TriggerMenuList aria-label="Insert block">
          {shown.groups.map((group, groupIndex) => (
            <Fragment key={groupIndex}>
              {groupIndex ? <TriggerMenuSeparator /> : null}
              <TriggerMenuGroup>
                {group.map((item, index) => {
                  if (item.type === "label") return <TriggerMenuGroupLabel key={`label-${index}`} className={item.class}>{item.label}</TriggerMenuGroupLabel>;
                  if (item.type === "separator") return <TriggerMenuSeparator key={`separator-${index}`} />;
                  const value = String(shown.indexOf.get(item) ?? -1);
                  return (
                    <TriggerMenuItem key={value} className={item.class} disabled={item.disabled} keywords={item.keywords} label={item.label} value={value}>
                      {item.icon ? <TriggerMenuItemIcon><EditorIcon name={item.icon} /></TriggerMenuItemIcon> : null}
                      <span data-slot="editor-suggestion-text">
                        <span data-slot="editor-suggestion-label">{item.label}</span>
                        {item.description ? <span data-slot="editor-suggestion-description">{item.description}</span> : null}
                      </span>
                    </TriggerMenuItem>
                  );
                })}
              </TriggerMenuGroup>
            </Fragment>
          ))}
        </TriggerMenuList>
      </TriggerMenuContent>
    </TriggerMenu>
  );
}
