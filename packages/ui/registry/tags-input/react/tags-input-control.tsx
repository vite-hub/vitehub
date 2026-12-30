"use client";

import "../../core/vitehub.css";
import "../tags-input.css";
import { createParts, mergeProps } from "@ui-sdk/react/primitive";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ComponentProps } from "react";
import { tagsInputPrimitive } from "../../../../kit/src/primitives/tags-input.ts";
import { useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { TagsInputEmits, TagsInputProps as TagsInputContract, TagsInputSlots } from "../types.ts";

const parts = createParts(tagsInputPrimitive, { root: "div", item: "span", "item-text": "span", "item-delete": "button", input: "input", "hidden-input": "input" });

type Contract = ReactProps<TagsInputContract, TagsInputEmits, TagsInputSlots>;

export type TagsInputProps = Contract & Omit<ComponentProps<typeof parts.Input>, keyof Contract>;

export function TagsInput({ value, defaultValue, onValueChange, placeholder, delimiter = ",", max, addOnPaste, addOnBlur = false, removeLabel = "Remove", size = "md", variant = "outline", invalid = false, disabled = false, name, "remove-icon": removeIcon, ...rest }: TagsInputProps) {
  const [tags, setTags] = useModel(value, defaultValue ?? [], onValueChange);
  const initial = useRef(tags);
  const restore = useRef(setTags);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    restore.current = setTags;
  });

  useEffect(() => {
    const element = input.current;
    if (!element) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const reset = (event: Event) => {
      if (event.target !== element.form) return;
      clearTimeout(pending);
      pending = setTimeout(() => {
        if (!event.defaultPrevented) restore.current([...initial.current]);
      });
    };
    element.ownerDocument.addEventListener("reset", reset, true);
    return () => {
      clearTimeout(pending);
      element.ownerDocument.removeEventListener("reset", reset, true);
    };
  }, []);

  return (
    <parts.Root value={tags} onValueChange={setTags} delimiter={delimiter} max={max} addOnPaste={addOnPaste} addOnBlur={addOnBlur || undefined} disabled={disabled || undefined} name={name} data-size={size} data-variant={variant} {...(invalid ? { "data-invalid": "" } : {})}>
      {tags.map((tag) => (
        <parts.Item key={tag} value={tag}>
          <parts.ItemText value={tag}>{tag}</parts.ItemText>
          <parts.ItemDelete value={tag}>
            {removeIcon ?? <X aria-hidden="true" />}
            <span data-slot="tags-input-remove-label">{removeLabel}</span>
          </parts.ItemDelete>
        </parts.Item>
      ))}
      <parts.Input {...mergeProps(rest, { ref: input })} {...(invalid ? { "aria-invalid": true } : {})} placeholder={placeholder} />
      {name ? tags.map((tag) => <parts.HiddenInput key={tag} value={tag} />) : null}
    </parts.Root>
  );
}
