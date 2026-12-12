/*
 * Mounts one comment card without a host Vue app. The host supplies the data, saves
 * comments and decides when to close the card. Only the card owns its draft.
 */
import { CommentCard, CommentCardComposer, CommentThread } from "@vite-hub/ui/comments"
import standaloneCss from "@vite-hub/ui/standalone/styles.css?inline"
import uiCss from "@vite-hub/ui/styles/comments.css?inline"
import { computed, defineComponent, h, ref, render, withDirectives } from "vue"

import type { CommentThread as Thread, CommentUser } from "@vite-hub/comments/client"
import type { CommentComposerSubmit } from "@vite-hub/ui/comments"
import type { CommentCardProps } from "../../../ui/src/components/comment-card.ts"
import type { CommentCardAnchor, PlaceholderContext } from "../../../ui/src/headless/comment-card.ts"
import type { CommentCan } from "../../../ui/src/headless/comments.ts"
import type { PropType } from "vue"

import { ViteHubButton } from "../../../ui/src/ui-sdk/components.ts"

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

type ComposerView = Extract<CommentCardView, { kind: "composer" }>
type ThreadView = Extract<CommentCardView, { kind: "thread" }>

const StandaloneComposer = defineComponent({
  props: { view: { type: Object as PropType<ComposerView>, required: true } },
  setup(props) {
    const busy = ref(false)
    const error = ref<string>()

    async function submit({ body, mentions, files }: CommentComposerSubmit) {
      if (busy.value) return
      busy.value = true
      error.value = undefined
      try {
        await props.view.onSubmit(body, mentions, files)
      } catch (cause) {
        error.value = cause instanceof Error && cause.message ? cause.message : "Couldn't send. Try again."
      } finally {
        busy.value = false
      }
    }

    return () => h(CommentCardComposer, {
      accept: props.view.accept,
      busy: busy.value,
      context: props.view.context,
      error: error.value,
      onCancel: props.view.onCancel,
      onSubmit: submit,
    })
  },
})

type MenuItem = NonNullable<ThreadView["menu"]>[number]

const StandaloneThread = defineComponent({
  props: {
    view: { type: Object as PropType<ThreadView>, required: true },
    inset: { type: Object as PropType<CommentCardProps["inset"]> },
  },
  setup(component) {
    const busy = ref(false)
    const error = ref<string>()
    const menu = ref<HTMLDetailsElement>()
    const hosts = computed(() => Object.fromEntries(Object.entries(component.view.slots ?? {}).map(([name, fill]) => {
      const key = Symbol(name)
      return [name, () => withDirectives(h("div", { key }), [[{ mounted: fill }]])]
    })))

    async function select(action: Action) {
      if (busy.value) return
      busy.value = true
      error.value = undefined
      try {
        await action()
        if (menu.value?.open) {
          menu.value.open = false
          menu.value.querySelector("summary")?.focus()
        }
      } catch (cause) {
        error.value = cause instanceof Error && cause.message ? cause.message : "That did not work. Try again."
      } finally {
        busy.value = false
      }
    }

    return () => {
      const { view, inset } = component
      const { slots: _slots, kind, anchor, menu: custom, onCopyLink, onDeleteThread, ...threadProps } = view
      const props = { ...threadProps, error: error.value }
      const { can, thread } = props
      const items: MenuItem[] = [...(custom ?? [])]
      if (onCopyLink) items.push({ label: "Copy link", onSelect: onCopyLink })
      const message = thread.messages[0]
      if (onDeleteThread && message && can("delete", { thread, message })) {
        items.push({ label: "Delete thread", onSelect: onDeleteThread })
      }
      const children = { ...hosts.value }
      if (items.length) {
        children.actions = () => h("details", { ref: menu }, [
          h("summary", "Actions"),
          ...items.map(({ label, icon, onSelect }) => h(ViteHubButton, {
            color: "neutral", disabled: busy.value, icon, label, onClick: () => void select(onSelect), size: "xs", variant: "ghost",
          })),
        ])
      }
      return h(CommentCard, { kind, anchor, inset, onClose: props.onClose }, () =>
        h(CommentThread, { ...props, key: view.thread.id, dismissible: false, size: "sm" }, children))
    }
  },
})

function card(view: CommentCardView, inset: CommentCardProps["inset"]) {
  const { kind, anchor } = view
  if (kind === "composer") {
    return h(CommentCard, { kind, anchor, inset, onClose: view.onCancel }, () => h(StandaloneComposer, { view }))
  }
  return h(StandaloneThread, { key: view.thread.id, inset, view })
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
