"use client";

import "../../core/vitehub.css";
import "../comments.css";
import { closesCommentCard, commentCardComposerView, commentCardStyle, followCommentCard } from "@vite-hub/ui/comments/core";
import type { CommentCardPlacement } from "@vite-hub/ui/comments/core";
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from "react";
import { useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { CommentCardComposerEmits, CommentCardComposerProps as CommentCardComposerContract, CommentCardEmits, CommentCardProps as CommentCardContract, CommentComposerSlots } from "../types.ts";
import { CommentComposer } from "./comments.tsx";

const none: never[] = [];

export type CommentCardProps = ReactProps<CommentCardContract, CommentCardEmits> & Omit<HTMLAttributes<HTMLElement>, "children"> & { children?: ReactNode; ref?: Ref<HTMLElement> };

export function CommentCard({ kind, anchor, inset, label, onClose, children, ref, style, onKeyDown, ...rest }: CommentCardProps) {
  const root = useRef<HTMLElement>(null);
  const [placement, setPlacement] = useState<CommentCardPlacement>();
  const follow = useRef<ReturnType<typeof followCommentCard> | undefined>(undefined);
  const latest = useRef({ kind, anchor, inset });
  useImperativeHandle(ref, () => root.current!, []);
  useLayoutEffect(() => {
    latest.current = { kind, anchor, inset };
    if (!anchor) {
      follow.current?.();
      follow.current = undefined;
    } else if (follow.current) {
      follow.current.place();
    } else if (root.current) {
      follow.current = followCommentCard(root.current, () => ({ ...latest.current, anchor: latest.current.anchor! }), setPlacement);
    }
  }, [anchor, kind, inset]);
  useLayoutEffect(() => () => {
    follow.current?.();
    follow.current = undefined;
  }, []);
  const card = anchor ? placement : undefined;
  const thread = kind === "thread";
  const placementStyle: CSSProperties | undefined = commentCardStyle(card);
  return (
    <section
      aria-label={label ?? (thread ? "Comment thread" : "New comment")}
      data-slot="comment-card"
      data-kind={kind}
      data-corner={card?.corner ?? "none"}
      data-positioned={card ? "" : undefined}
      data-docked={!anchor || anchor.rail ? "" : undefined}
      ref={root}
      role={thread ? "dialog" : undefined}
      style={{ ...style, ...placementStyle }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (closesCommentCard(event.nativeEvent)) onClose?.();
      }}
      {...rest}
    >
      {children}
    </section>
  );
}

export type CommentCardComposerHandle = { fail: (reason?: string, text?: string) => void };

export type CommentCardComposerProps = ReactProps<CommentCardComposerContract, CommentCardComposerEmits, CommentComposerSlots<ReactNode>> & { ref?: Ref<CommentCardComposerHandle> };

export function CommentCardComposer(props: CommentCardComposerProps) {
  const { context, size = "sm", ref, extra, actions, "mention-item": mentionItem, "mention-empty": mentionEmpty } = props;
  const [body, setBody] = useModel(props.value, props.defaultValue ?? "", props.onValueChange);
  const [mentions, setMentions] = useModel(props.mentions, props.defaultMentions ?? none, props.onMentionsChange);
  const [files, setFiles] = useModel(props.files, props.defaultFiles ?? none, props.onFilesChange);
  const [failure, setFailure] = useState<string>();
  const latest = useRef({ body, setBody });
  latest.current = { body, setBody };
  useImperativeHandle(ref, () => ({
    fail(reason, text) {
      if (text && !latest.current.body) latest.current.setBody(text);
      setFailure(reason ?? "Couldn't send. Try again.");
    },
  }), []);
  const view = commentCardComposerView(context, files.length);
  return (
    <div data-slot="comment-card-composer" data-comment-editor="" data-expanded={view.expanded ? "" : undefined}>
      <CommentComposer
        accept={props.accept}
        allowEmpty
        attachments={props.attachments}
        autofocus={props.autofocus ?? false}
        busy={props.busy}
        error={failure ?? props.error}
        files={files}
        frame="none"
        guard={props.guard ?? false}
        layout="row"
        mentions={mentions}
        value={body}
        people={props.people}
        placeholder={view.placeholder}
        size={size}
        user={props.user}
        users={props.users}
        extra={extra}
        actions={actions}
        mention-item={mentionItem}
        mention-empty={mentionEmpty}
        onCancel={() => props.onCancel?.()}
        onSubmit={(sent) => props.onSubmit?.(sent)}
        onFilesChange={setFiles}
        onMentionsChange={setMentions}
        onValueChange={(value) => {
          setFailure(undefined);
          setBody(value);
        }}
      />
    </div>
  );
}
