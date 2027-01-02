"use client";

import "../../core/vitehub.css";
import "../inline-edit.css";
import { shake } from "../../../src/motion/helpers/shake.ts";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useId, useImperativeHandle, useReducer, useRef, useState } from "react";
import type { ChangeEvent, CompositionEvent, HTMLAttributes, KeyboardEvent, Ref } from "react";
import { announce, prepareAnnouncer } from "../../core/announce.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { createInlineEditCore } from "../core.ts";
import type { InlineEditEmits, InlineEditExposed, InlineEditProps as InlineEditContract, InlineEditSlots } from "../types.ts";

type Field = HTMLInputElement | HTMLTextAreaElement;

export type InlineEditProps = ReactProps<InlineEditContract, InlineEditEmits, InlineEditSlots> & Omit<HTMLAttributes<HTMLSpanElement>, "children" | "defaultValue" | "onCancel" | "onError"> & { ref?: Ref<InlineEditExposed> };

export function InlineEdit({ value, defaultValue = "", label, multiline, submitOnEnter, placeholder, disabled, readonly, maxlength, save, validate, autosave = false, keepSpaces, required, selectOnFocus, savingLabel = "Saving…", savedLabel = "Saved", errorLabel = "Couldn't save", retryLabel = "Retry", status: statusSlot, onValueChange, onSave, onCancel, onError, ref, ...rest }: InlineEditProps) {
  const [, render] = useReducer((turn: number) => turn + 1, 0);
  const [composed, setComposed] = useState<string>();
  const field = useRef<Field>(null);
  const messageId = useId();
  const latest = useRef({ value, save, validate, autosave, keepSpaces, required, errorLabel, savedLabel, onValueChange, onSave, onError });
  latest.current = { value, save, validate, autosave, keepSpaces, required, errorLabel, savedLabel, onValueChange, onSave, onError };
  const memory = useRef({ uncontrolled: defaultValue, composing: false, blurred: false, unmounting: false, request: 0 });
  const [edit] = useState(() => createInlineEditCore({
    value: () => latest.current.value ?? memory.current.uncontrolled,
    save: (next) => latest.current.save?.(next),
    validate: (next) => latest.current.validate?.(next),
    autosave: () => latest.current.autosave,
    trim: () => !latest.current.keepSpaces,
    required: () => latest.current.required,
    errorLabel: () => latest.current.errorLabel,
    paused: () => memory.current.composing,
    onSaved: (next) => {
      if (memory.current.unmounting) return;
      memory.current.uncontrolled = next;
      latest.current.onValueChange?.(next);
      latest.current.onSave?.({ value: next });
      announce(field.current, latest.current.savedLabel);
    },
    onError: (error) => {
      if (!memory.current.unmounting) latest.current.onError?.({ error });
    },
    onChange: render,
  }));
  const state = edit.state();

  const commit = async () => {
    const ok = await edit.commit();
    const { status } = edit.state();
    if (!ok && field.current && (status === "invalid" || status === "error")) shake(field.current);
    return ok;
  };
  const cancel = () => {
    memory.current.request += 1;
    edit.cancel();
    onCancel?.();
  };
  const finish = async () => {
    const request = ++memory.current.request;
    if ((await commit()) && request === memory.current.request && !edit.dirty() && !memory.current.composing) field.current?.blur();
  };
  const compose = (text?: string) => {
    memory.current.composing = text !== undefined;
    setComposed(text);
    edit.schedule();
  };
  const blur = () => {
    if (memory.current.composing) {
      memory.current.blurred = true;
      return;
    }
    if (edit.dirty()) void edit.commit();
  };
  const endComposition = () => {
    if (!memory.current.composing || !field.current) return;
    compose();
    edit.setDraft(field.current.value);
    if (!memory.current.blurred) return;
    memory.current.blurred = false;
    blur();
  };
  const ended = useRef(endComposition);
  ended.current = endComposition;

  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus(), commit, cancel }));
  useEffect(() => {
    edit.resume();
    memory.current.unmounting = false;
    prepareAnnouncer(field.current);
    return () => {
      edit.dispose();
      memory.current.unmounting = true;
    };
  }, [edit]);
  useEffect(() => edit.sync(), [edit, value]);
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    const end = () => ended.current();
    element.addEventListener("change", end);
    return () => element.removeEventListener("change", end);
  }, [multiline]);
  useEffect(() => {
    const element = field.current;
    if (CSS.supports("field-sizing", "content") || !multiline || !(element instanceof HTMLTextAreaElement)) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [multiline, state.draft]);

  const part = {
    "ref": (next: Field | null) => {
      field.current = next;
    },
    "value": composed ?? state.draft,
    "data-slot": "inline-edit-field",
    "aria-label": label,
    placeholder,
    disabled,
    "readOnly": readonly,
    "maxLength": maxlength,
    "aria-invalid": state.error ? true : undefined,
    "aria-describedby": state.error ? messageId : undefined,
    "aria-busy": state.status === "saving" ? true : undefined,
    "onChange": (event: ChangeEvent<Field>) => {
      if (memory.current.composing) setComposed(event.target.value);
      else if (!("isComposing" in event.nativeEvent && event.nativeEvent.isComposing)) edit.setDraft(event.target.value);
    },
    "onCompositionStart": (event: CompositionEvent<Field>) => compose(event.currentTarget.value),
    "onCompositionEnd": endComposition,
    "onKeyDown": (event: KeyboardEvent<Field>) => {
      if (event.nativeEvent.isComposing || memory.current.composing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
        field.current?.blur();
        return;
      }
      if (event.key !== "Enter") return;
      const saves = !multiline || (submitOnEnter ? !event.shiftKey : event.metaKey || event.ctrlKey);
      if (!saves) return;
      event.preventDefault();
      void finish();
    },
    "onFocus": () => {
      memory.current.blurred = false;
      if (selectOnFocus) field.current?.select();
    },
    "onBlur": blur,
  };

  return (
    <span {...rest} data-slot="inline-edit" data-status={state.status} data-multiline={multiline ? "" : undefined} data-dirty={state.dirty ? "" : undefined} data-disabled={disabled ? "" : undefined} data-readonly={readonly ? "" : undefined}>
      {multiline ? <textarea {...part} rows={1} /> : <input {...part} type="text" />}
      {statusSlot === undefined
        ? state.status === "saving"
          ? (
              <span data-slot="inline-edit-status" title={savingLabel}>
                <LoaderCircle data-slot="inline-edit-spinner" aria-hidden="true" />
                <span data-slot="inline-edit-sr">{savingLabel}</span>
              </span>
            )
          : state.error
            ? (
                <span id={messageId} data-slot="inline-edit-error" role="alert">
                  {`${state.error} `}
                  {state.status === "error" ? <button type="button" data-slot="inline-edit-retry" onClick={() => void commit()}><RefreshCw aria-hidden="true" />{` ${retryLabel}`}</button> : null}
                </span>
              )
            : null
        : renderSlot(statusSlot, { status: state.status, error: state.error, retry: commit })}
    </span>
  );
}
