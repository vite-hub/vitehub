/*
 * Mounts one comment card without a host Vue app. The host supplies the data, saves
 * comments and decides when to close the card. Only the card owns its draft.
 */
import { CommentCard, CommentCardComposer, CommentThread } from "@vite-hub/ui/comments"
import standaloneCss from "@vite-hub/ui/standalone/styles.css?inline"
import uiCss from "@vite-hub/ui/styles/comments.css?inline"
import { h, render, withDirectives } from "vue"

import type { CommentThread as Thread, CommentUser } from "@vite-hub/comments/client"
import type { CommentComposerSubmit } from "@vite-hub/ui/comments"
import type { CommentCardProps } from "../../../ui/src/components/comment-card.ts"
import type { CommentCardAnchor, PlaceholderContext } from "../../../ui/src/headless/comment-card.ts"
import type { CommentCan } from "../../../ui/src/headless/comments.ts"

type Action = () => void | Promise<void>
type Send = (body: string, mentions: string[], files: File[]) => void | Promise<void>
type Hosts = Partial<Record<"anchor" | "after" | "status" | "footer", (host: HTMLElement) => void>>

export type CommentCardView =
  | {
    kind: "composer"
    anchor: CommentCardAnchor
    context: PlaceholderContext
    accept?: string
    onSubmit: Send
    onCancel: () => void
  }
  | {
    kind: "thread"
    anchor: CommentCardAnchor
    thread: Thread
    user: CommentUser
    can: CommentCan
    people?: CommentUser[]
    attachmentUrl?: (id: string) => string
    onReply: Send
    onResolve: Action
    onReopen: Action
    onCopyLink?: Action
    onDeleteThread?: Action
    menu?: { label: string, icon?: string, onSelect: Action }[]
    onClose: () => void
    slots?: Hosts
  }

function card(view: CommentCardView, inset: CommentCardProps["inset"]) {
  if (view.kind === "composer") {
    const { kind, anchor, onCancel: onClose } = view
    return h(CommentCard, { kind, anchor, inset, onClose }, () => h(CommentCardComposer, {
      accept: view.accept,
      context: view.context,
      onCancel: view.onCancel,
      onSubmit: ({ body, mentions, files }: CommentComposerSubmit) => view.onSubmit(body, mentions, files),
    }))
  }
  const { slots, kind, anchor, ...props } = view
  const children = Object.fromEntries(Object.entries(slots ?? {}).map(([name, fill]) => {
    const key = Symbol(name)
    return [name, () => withDirectives(h("div", { key }), [[{ mounted: fill }]])]
  }))
  return h(CommentCard, { kind, anchor, inset, onClose: props.onClose }, () =>
    h(CommentThread, { ...props, key: view.thread.id, dismissible: false, size: "sm" }, children))
}

function requireTrusted(event: Event) {
  if (event.isTrusted) return
  event.preventDefault()
  event.stopImmediatePropagation()
}

export function mountCommentCard(
  target: ShadowRoot | Element,
  options: { trustedOnly?: boolean, inset?: CommentCardProps["inset"] } = {},
) {
  const host = target.ownerDocument.createElement("div")
  target.append(host)
  const root = target instanceof ShadowRoot ? host : host.attachShadow({ mode: "open" })
  const style = target.ownerDocument.createElement("style")
  style.textContent = uiCss.replaceAll(":root.dark", ":host(.dark)").replaceAll(":root", ":host") + standaloneCss
  root.append(style)

  const events = new AbortController()
  if (options.trustedOnly) {
    for (const type of ["click", "keydown", "paste", "drop", "submit"]) {
      root.addEventListener(type, requireTrusted, { capture: true, signal: events.signal })
    }
  }

  return {
    show(view: CommentCardView | null) {
      render(view && card(view, options.inset), root)
    },
    unmount() {
      events.abort()
      render(null, root)
      host.remove()
    },
  }
}
