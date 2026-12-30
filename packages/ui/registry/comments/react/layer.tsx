"use client";

import { commentThreadKey, layerPointStyle, missingCommentLayerSubject, pinShape } from "@vite-hub/ui/comments/core";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AvatarStack } from "../../avatar-stack/react/index.ts";
import { createLayerView, layerRoot, type LayerOptions } from "../layer-view.ts";
import { deliveryAttributes } from "../status.ts";
import { CommentCard, CommentCardComposer } from "./card.tsx";
import { CommentComposer, CommentRow, CommentThread, type CommentThreadProps } from "./comments.tsx";
import { ThreadPortalsContext, type ThreadPortals } from "./images.tsx";
import { CommentList, CommentPin, CommentToolbar, CommentTrigger } from "./list.tsx";
import { CommentsProvider, useComments, useRerender, type CommentsState } from "./state.ts";

export interface CommentLayerProps extends LayerOptions, Pick<CommentThreadProps, "actions" | "status"> {
  comments?: CommentsState;
  children?: (scope: { comments: CommentsState }) => ReactNode;
}

export function CommentLayer(props: CommentLayerProps) {
  const root = useRef<HTMLDivElement>(null);
  if (props.comments) return <Layer {...props} root={root} state={props.comments} />;
  if (!props.subject) throw missingCommentLayerSubject();
  return <OwnLayer {...props} root={root} subject={props.subject} />;
}

type LayerProps = CommentLayerProps & { root: React.RefObject<HTMLDivElement | null> };

function OwnLayer(props: LayerProps & Required<Pick<LayerProps, "subject">>) {
  const state = useComments({
    client: props.client, subject: props.subject, user: props.user, hotkey: props.hotkey ?? "c", subjectUrl: props.subjectUrl,
    get uiRoot() { return layerRoot(props.root.current); },
  });
  return <Layer {...props} state={state} />;
}

function Layer(props: LayerProps & { state: CommentsState }) {
  const { root, state, actions, status, size = "sm" } = props;
  const latest = useRef(props);
  latest.current = props;
  const update = useRerender();
  const [portals] = useState<ThreadPortals>(() => new Set());
  const [layer] = useState(() => createLayerView({
    state: () => latest.current.state, props: () => latest.current, root: () => root.current, update,
    portals: () => [...portals].map(portal => portal.current),
  }));
  const view = layer.view();
  const { page, drawing, draft, point, opened } = view;
  useLayoutEffect(() => props.readOnly ? state.suspendCommenting() : undefined, [props.readOnly, state.suspendCommenting]);
  useLayoutEffect(layer.connect, [layer]);
  useLayoutEffect(() => layer.sync(view));

  return (
    <CommentsProvider value={state}>
      <div ref={root} data-active={view.active ? "true" : undefined} data-comments-ui="" data-slot="comment-layer">
        {view.active ? (
          <div data-slot="comment-layer-overlay" onPointerCancel={layer.gesture.cancel} onPointerDown={e => layer.gesture.press(e.nativeEvent)} onPointerMove={e => layer.gesture.move(e.nativeEvent)} onPointerUp={e => layer.gesture.release(e.nativeEvent)}>
            {drawing ? (
              <div data-slot="comment-layer-area" style={drawing}>
                {["top-left", "top-right", "bottom-left", "bottom-right"].map(corner => <span key={corner} data-corner={corner} data-slot="comment-layer-area-handle" />)}
                <span data-slot="comment-layer-area-size">{`${Math.round(drawing.width)} × ${Math.round(drawing.height)}`}</span>
              </div>
            ) : null}
          </div>
        ) : null}
        {view.pins.map(({ key, thread, spot, leaving, pin, preview }) => (
          <div key={key} data-kind={thread.anchor.kind} data-leaving={leaving ? "true" : undefined} data-slot="comment-layer-item" inert={leaving} style={layerPointStyle(spot)}>
            <CommentPin {...pin} />
            {preview ? <CommentCard anchor={preview} data-preview="true" kind="thread" role="presentation"><CommentThread preview size={size} thread={thread} status={status} /></CommentCard> : null}
          </div>
        ))}
        {draft && point ? (
          <div data-draft="true" data-kind={draft.anchor.kind} data-slot="comment-layer-item" style={layerPointStyle(point)}>
            <CommentPin author={state.user} data-shape={pinShape(draft.anchor.kind)} draft />
            <div {...view.draftColumn}>
              <CommentCard anchor={view.draftAnchor} kind="composer"><CommentCardComposer {...layer.composer(draft, false)} /></CommentCard>
            </div>
          </div>
        ) : null}
        {opened ? (
          <div {...(view.openedColumn ?? { "data-slot": "comment-layer-item" })}>
            <CommentCard anchor={view.threadAnchor} data-floating={view.floating ? "true" : undefined} kind="thread" role="presentation">
              <CommentThread key={commentThreadKey(opened)} {...layer.threadProps(opened)} actions={actions} status={status} />
            </CommentCard>
          </div>
        ) : null}
        <ThreadPortalsContext value={portals}>
          <div data-slot="comment-page-island" data-state={page.status}>
            {page.status !== "none" ? (
              <div data-motion-appear={page.appear ? "" : undefined} data-open={page.isOpen ? "" : undefined} data-side="bottom" data-slot="comment-page-island-card">
                {page.status !== "compose" ? (
                  <CommentTrigger aria-expanded={page.isOpen} aria-label={page.name} data-motion-press="" data-slot="comment-page-island-trigger" onClick={layer.press}
                    icon={page.count ? <span data-slot="comment-page-island-faces"><AvatarStack aria-hidden="true" max={null} people={page.people} size="sm" /></span> : undefined}>
                    <span data-slot="comment-page-island-label" />
                  </CommentTrigger>
                ) : null}
                {page.isOpen ? (
                  <div data-slot="comment-page-island-content">
                    {page.opened ? <CommentThread key={commentThreadKey(page.opened)} {...layer.threadProps(page.opened, true)} actions={actions} status={status} /> : (
                      <>
                        {page.status !== "compose" && page.listed.length ? (
                          <ul data-slot="comment-page-island-items">
                            {page.listed.map(thread => <li key={thread.id}><button data-focus-inset="" data-slot="comment-page-island-item" data-status={thread.status} data-thread-id={thread.id} onClick={() => state.open(thread)} type="button"><CommentRow thread={thread} /></button></li>)}
                          </ul>
                        ) : null}
                        {page.mayComment ? <div data-draft="true" data-slot="comment-page-island-composer"><CommentComposer {...layer.composer(page.draft, true)} frame="none" layout="row" /></div> : null}
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </ThreadPortalsContext>
        {view.cards ? <div data-slot="comment-margin">{view.cards.map(({ thread, top, label, enter, leave }) => (
          <button key={thread.id} aria-label={label} data-margin-key={thread.id} data-slot="comment-margin-card" data-status={thread.status} {...deliveryAttributes(thread.delivery)}
            onClick={() => state.open(thread)} onPointerEnter={enter} onPointerLeave={leave} style={{ top }} type="button"><CommentRow thread={thread} /></button>
        ))}</div> : null}
        {props.children ? props.children({ comments: state }) : (
          <>
            <CommentToolbar comments={state} pageComposerOnEntry people={props.people} />
            {state.listOpen ? <CommentList comments={state} navigate={props.navigate} /> : null}
          </>
        )}
      </div>
    </CommentsProvider>
  );
}
