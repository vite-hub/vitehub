"use client";

import "../../core/vitehub.css";
import "../prompt-input.css";
import type { ChatStatus, FileUIPart } from "ai";
import { ArrowUp, File as FileIcon, LoaderCircle, Plus, RefreshCw, Square } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { ButtonHTMLAttributes, FormHTMLAttributes, HTMLAttributes } from "react";
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "../../attachment/react/index.ts";
import type { NoEmits } from "../../core/contract.ts";
import { renderSlot, useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import { canSubmitPrompt, createPromptFiles, openFilePicker, pastedFiles, pressAction, promptLabel, sendsOnEnter, submitView } from "../core.ts";
import type { PromptFiles } from "../core.ts";
import { touchOnly } from "../files.ts";
import type { PromptInputAttachmentsProps as PromptInputAttachmentsContract, PromptInputAttachProps as PromptInputAttachContract, PromptInputAttachSlots, PromptInputEmits, PromptInputProps as PromptInputContract, PromptInputSlots, PromptInputSubmitProps as PromptInputSubmitContract, PromptInputSubmitSlots, PromptInputToolbarSlots } from "../types.ts";

export type PromptInputProps = ReactProps<PromptInputContract, PromptInputEmits, PromptInputSlots> & Omit<FormHTMLAttributes<HTMLFormElement>, "children" | "defaultValue" | "onError" | "onSubmit">;
export type PromptInputAttachProps = ReactProps<PromptInputAttachContract, NoEmits, PromptInputAttachSlots> & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "disabled">;
export type PromptInputAttachmentsProps = ReactProps<PromptInputAttachmentsContract>;
export type PromptInputSubmitProps = ReactProps<PromptInputSubmitContract, NoEmits, PromptInputSubmitSlots> & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "disabled">;
export type PromptInputTextareaProps = ReactProps<{ maxlength?: number }>;
export type PromptInputToolbarProps = ReactProps<NoEmits, NoEmits, PromptInputToolbarSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children">;

interface PromptInputContext {
  text: string;
  setText: (text: string) => void;
  files: readonly FileUIPart[];
  status: ChatStatus;
  disabled: boolean;
  readonly: boolean;
  placeholder: string | undefined;
  accept: string | undefined;
  single: boolean;
  submitLabel: string | undefined;
  label: string;
  canSubmit: boolean;
  preparing: boolean;
  takesFiles: boolean;
  addAttach: () => () => void;
  addFiles: PromptFiles["add"];
  removeFile: (index: number) => void;
  requestSubmit: () => void;
  press: () => void;
}

const Context = createContext<PromptInputContext | undefined>(undefined);

export function PromptInput({ value, defaultValue = "", files, defaultFiles, status = "ready", accept, single = false, filterFiles, disabled = false, readonly = false, placeholder, submitLabel, onValueChange, onFilesChange, onSubmit, onStop, onRetry, onError, children, ...rest }: PromptInputProps) {
  const form = useRef<HTMLFormElement>(null);
  const [text, setText] = useModel(value, defaultValue, onValueChange);
  const [currentFiles, setFiles] = useModel<readonly FileUIPart[]>(files, defaultFiles ?? [], onFilesChange);
  const [preparing, setPreparing] = useState(false);
  const [attaches, setAttaches] = useState(0);
  const canSubmit = canSubmitPrompt({ status, disabled, readonly, preparing, text, files: currentFiles });

  const host = { disabled, single, files: currentFiles, filterFiles, setFiles, onError };
  const latest = useRef(host);
  useEffect(() => {
    latest.current = host;
  });
  const [reader] = useState(() => createPromptFiles({
    disabled: () => latest.current.disabled,
    single: () => latest.current.single,
    files: () => latest.current.files,
    filterFiles: () => latest.current.filterFiles,
    setPreparing,
    setFiles: (next) => latest.current.setFiles(next),
    error: (event) => latest.current.onError?.(event),
  }));
  useEffect(() => reader.connect(), [reader]);

  const addAttach = useCallback(() => {
    setAttaches((count) => count + 1);
    return () => setAttaches((count) => count - 1);
  }, []);

  const context: PromptInputContext = {
    text,
    setText,
    files: currentFiles,
    status,
    disabled,
    readonly,
    placeholder,
    accept,
    single,
    submitLabel,
    label: promptLabel(rest["aria-label"]),
    canSubmit,
    preparing,
    takesFiles: !disabled && attaches > 0,
    addAttach,
    addFiles: reader.add,
    removeFile: (index) => {
      if (!disabled) setFiles(currentFiles.filter((_, current) => current !== index));
    },
    requestSubmit: () => form.current?.requestSubmit(),
    press: () => {
      const action = pressAction(status);
      if (action === "stop") onStop?.();
      else if (action === "retry") onRetry?.();
      else form.current?.requestSubmit();
    },
  };

  return (
    <Context value={context}>
      <form
        {...rest}
        ref={form}
        data-slot="prompt-input"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) onSubmit?.({ files: currentFiles, text: text.trim() });
        }}
      >
        <div data-focus-frame="" data-slot="prompt-input-group">
          {children === undefined
            ? (
                <>
                  <PromptInputAttachments />
                  <PromptInputTextarea />
                  <PromptInputToolbar>
                    <PromptInputAttach />
                    <PromptInputSubmit />
                  </PromptInputToolbar>
                </>
              )
            : renderSlot(children, { canSubmit, preparing, status })}
        </div>
      </form>
    </Context>
  );
}

export function PromptInputAttach({ variant = "outline", disabled = false, label = "Add attachment", onClick, children, ...rest }: PromptInputAttachProps) {
  const context = useContext(Context);
  const input = useRef<HTMLInputElement>(null);
  const addAttach = context?.addAttach;
  useEffect(() => (disabled ? undefined : addAttach?.()), [addAttach, disabled]);
  if (!context) return null;
  const locked = disabled || context.disabled;
  return (
    <>
      <input
        ref={input}
        type="file"
        data-slot="visually-hidden"
        tabIndex={-1}
        accept={context.accept}
        aria-label={label}
        disabled={locked}
        multiple={!context.single}
        onChange={async (event) => {
          const target = event.currentTarget;
          await context.addFiles(target.files ?? []);
          target.value = "";
        }}
      />
      <button
        {...rest}
        type="button"
        data-slot="prompt-input-attach"
        data-variant={variant}
        aria-label={label}
        disabled={locked}
        onClick={(event) => {
          onClick?.(event);
          if (input.current && !locked) openFilePicker(input.current, event.isTrusted);
        }}
      >
        {children ?? <Plus data-slot="prompt-input-attach-icon" aria-hidden="true" />}
      </button>
    </>
  );
}

export function PromptInputAttachments({ disabled = false }: PromptInputAttachmentsProps) {
  const context = useContext(Context);
  if (!context || context.files.length === 0) return null;
  return (
    <AttachmentGroup data-slot="prompt-input-attachments">
      {context.files.map((file, index) => (
        <Attachment key={`${file.filename}-${index}`} size="xs">
          <AttachmentMedia kind={file.mediaType.startsWith("image/") ? "image" : "icon"}>
            {file.mediaType.startsWith("image/") ? <img src={file.url} alt={file.filename ?? file.mediaType} /> : <FileIcon aria-hidden="true" />}
          </AttachmentMedia>
          <AttachmentContent>
            <AttachmentTitle>{file.filename ?? file.mediaType}</AttachmentTitle>
          </AttachmentContent>
          <AttachmentActions>
            <AttachmentAction label={`Remove ${file.filename ?? "attachment"}`} disabled={disabled || context.disabled} onClick={() => context.removeFile(index)} />
          </AttachmentActions>
        </Attachment>
      ))}
    </AttachmentGroup>
  );
}

export function PromptInputSubmit({ disabled = false, onClick, children, ...rest }: PromptInputSubmitProps) {
  const context = useContext(Context);
  if (!context) return null;
  const { status, canSubmit, preparing } = context;
  const view = submitView(context);
  const Icon = view.loading ? LoaderCircle : status === "ready" ? ArrowUp : status === "error" ? RefreshCw : Square;
  return (
    <>
      <span data-slot="prompt-input-spacer" />
      <button
        {...rest}
        type="button"
        data-slot="prompt-input-submit"
        data-status={status}
        data-variant={view.variant}
        data-loading={view.loading ? "" : undefined}
        aria-label={view.label}
        disabled={disabled || view.inactive || view.loading}
        onClick={(event) => {
          onClick?.(event);
          context.press();
        }}
      >
        {children === undefined
          ? <Icon className={view.loading ? "vh-prompt-input-spinner" : undefined} data-slot="prompt-input-submit-icon" aria-hidden="true" />
          : renderSlot(children, { canSubmit, preparing, status })}
      </button>
    </>
  );
}

export function PromptInputTextarea({ maxlength }: PromptInputTextareaProps) {
  const context = useContext(Context);
  const [touch, setTouch] = useState(false);
  useEffect(() => setTouch(touchOnly()), []);
  const element = useRef<HTMLTextAreaElement>(null);
  const [initialText, setInitialText] = useState(context?.text);
  const [, restoreText] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => {
    setInitialText("");
    const form = element.current?.form;
    if (!form) return;
    const reset = () => queueMicrotask(restoreText);
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, []);
  useLayoutEffect(() => {
    if (element.current && context && element.current.value !== context.text) element.current.value = context.text;
  });
  if (!context) return null;
  return (
    <textarea
      ref={element}
      data-slot="prompt-input-textarea"
      aria-label={context.label}
      enterKeyHint={touch ? "enter" : "send"}
      placeholder={context.placeholder}
      aria-busy={context.readonly ? "true" : undefined}
      disabled={context.disabled}
      readOnly={context.readonly}
      maxLength={maxlength}
      rows={1}
      defaultValue={initialText}
      onChange={(event) => {
        context.setText(event.target.value);
        restoreText();
      }}
      onKeyDown={(event) => {
        if (!sendsOnEnter(event.nativeEvent)) return;
        event.preventDefault();
        if (context.status === "ready" && !context.disabled && !context.readonly) context.requestSubmit();
      }}
      onPaste={async (event) => {
        if (!context.takesFiles) return;
        const files = pastedFiles(event.clipboardData);
        if (files.length > 0) await context.addFiles(files, () => event.preventDefault());
      }}
    />
  );
}

export function PromptInputToolbar(props: PromptInputToolbarProps) {
  return <div {...props} data-slot="prompt-input-toolbar" />;
}
