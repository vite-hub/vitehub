import type { AnchorPoint, CommentsClient, ResolvedAnchor, CommentSubject, CommentThread as CommentThreadModel, CommentUser } from "@vite-hub/comments/client";
import { computed, defineComponent, h, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, onUpdated, type PropType, reactive, ref, shallowRef, watch } from "vue";
import { type CommentCan, draftPositionKey, provideComments, useComments, type CommentDraft, type CommentsState } from "../headless/comments.ts";
import { useCommentAttachments } from "../internal/comment-attachments.ts";
import { type CommentBox, createLayerGesture, layerPinAnchor, layerPointStyle, marginMinWidth, marginPositions, missingCommentLayerSubject, pinShape } from "../internal/comment-layer-core.ts";
import { CommentPageIsland, type CommentPageIslandComposerScope, isPageIslandThread } from "../internal/comment-page-island.ts";
import { resolveCommentPinSpots } from "../internal/comment-pin-layout.ts";
import { excerpt } from "../../registry/comments/person.ts";
import CommentRow from "../../registry/comments/CommentRow.vue";
import { commentThreadKey } from "../internal/comment-selection.ts";
import { commentTitle, deliveryAttributes } from "../../registry/comments/status.ts";
import { createMotionList, type MotionList } from "../motion/list.ts";
import type { AvatarStackPerson } from "./avatar-stack.ts";
import { CommentCard } from "./comment-card.ts";
import { CommentCardComposer } from "./comment-card-composer.ts";
import { CommentComposer, type CommentComposerSize, type CommentComposerSubmit } from "./comment-composer.ts";
import { CommentList, CommentPin, CommentToolbar } from "../../registry/comments/index.ts";
import type { CommentUpload } from "../internal/comment-attachments-core.ts";
import { type CommentAttachmentUrl, CommentThread } from "./comment-thread.ts";

/** Where a thread opens: in a card beside its pin, or in a column of cards on the right edge of the screen. */
export type CommentPlacement = "pin" | "margin";

export const CommentLayer = defineComponent({
  name: "CommentLayer",
  props: {
    client: { type: Object as PropType<CommentsClient> },
    subject: { type: Object as PropType<CommentSubject> },
    user: { type: Object as PropType<CommentUser> },
    comments: { type: Object as PropType<CommentsState> },
    people: { default: () => [], type: Array as PropType<AvatarStackPerson[]> },
    hotkey: { default: "c", type: [String, Boolean] as PropType<string | false> },
    readOnly: { default: false, type: Boolean },
    canComment: { default: true, type: Boolean },
    subjectUrl: { type: Function as PropType<(subject: CommentSubject) => string | undefined> },
    navigate: { type: Function as PropType<(href: string) => void> },
    can: { type: Function as PropType<CommentCan> },
    upload: { type: Function as PropType<CommentUpload> },
    queueFiles: { default: false, type: Boolean },
    accept: { type: String },
    attachmentUrl: { type: Function as PropType<CommentAttachmentUrl> },
    // SAFETY: Vue's runtime constructor cannot express this string literal union.
    placement: { default: "pin", type: String as PropType<CommentPlacement> },
    // SAFETY: Vue's String constructor cannot express the CommentComposerSize literal union.
    size: { default: "sm", type: String as PropType<CommentComposerSize> },
  },
  setup(props, { slots }) {
    const { client, subject } = props;
    if (!props.comments && !subject) {
      throw missingCommentLayerSubject();
    }
    const layer = ref<HTMLElement | null>(null);
    const uiRoot = () => {
      const node = layer.value?.getRootNode();
      return node instanceof ShadowRoot ? node : document;
    };
    // SAFETY: the check above leaves `subject` defined whenever `props.comments` is missing.
    const state = props.comments ?? useComments({
      client,
      hotkey: props.hotkey,
      subject: () => props.subject!,
      subjectUrl: props.subjectUrl,
      uiRoot,
      user: () => props.user,
    });
    provideComments(state);
    watch(() => props.readOnly, (readOnly, _, cleanup) => {
      if (readOnly) cleanup(state.suspendCommenting());
    }, { immediate: true });
    const draftFiles = ref<File[]>([]);
    const uploadingDraft = shallowRef<CommentDraft | null>(null);
    watch(() => state.draft.value, (next, previous) => {
      if (next !== previous) draftFiles.value = next?.files ? [...next.files] : [];
    });
    const { enabled: attachmentsOn, prepare, queued } = useCommentAttachments(state, props);

    const user = computed(() => state.user.value);
    const pinned = computed(() => {
      const onPage = new Set(state.pageThreads.value);
      return state.threads.value.filter(thread =>
        onPage.has(thread) || state.shown.value.has(thread.id) || state.leaving.value.has(thread.id),
      );
    });
    const drawn = computed(() => pinned.value.filter((thread) => state.shown.value.has(thread.id) || state.leaving.value.has(thread.id)));

    const drawing = ref<CommentBox | null>(null);
    const { press, move, release, cancel } = createLayerGesture(state.startDraft, (box) => { drawing.value = box; });

    let returnTo: string | null = null;
    let restoring = false;
    watch(() => state.opened.value && commentThreadKey(state.opened.value), key => {
      if (key) void nextTick(() => layer.value?.querySelector<HTMLElement>("[data-slot='comment-thread']:not([data-preview])")?.focus());
    });
    watch(
      () => state.openId.value,
      (id, previous) => {
        if (id) return;
        returnTo = null;
        const active = uiRoot().activeElement;
        const thread = layer.value?.querySelector("[data-slot='comment-thread']:not([data-preview])");
        const islandThread = state.threads.value.some((entry) => entry.id === previous && isPageIslandThread(state, entry));
        if (previous && !islandThread && (!active || active === document.body || thread?.contains(active))) returnTo = previous;
      },
      { flush: "pre" },
    );
    watch(
      () => state.openId.value,
      (id) => {
        if (id || !returnTo) return;
        const target = returnTo;
        returnTo = null;
        void nextTick(() => {
          const focused = uiRoot().activeElement;
          if (focused && focused !== document.body) return;
          const pins = layer.value?.querySelectorAll<HTMLElement>("[data-slot='comment-pin']") ?? [];
          restoring = true;
          const pin = [...pins].find((pin) => pin.getAttribute("data-thread-id") === target);
          (pin ?? layer.value?.querySelector<HTMLElement>(":is([data-part='comment-toolbar-mode'], [data-slot='comment-toolbar-mode'])"))?.focus();
          restoring = false;
        });
      },
      { flush: "post" },
    );
    let draftReturn: HTMLElement | null = null;
    watch(
      () => state.draft.value,
      (next, previous) => {
        if (next && !previous) {
          const active = document.activeElement;
          const root = uiRoot();
          draftReturn = active instanceof HTMLElement && active !== document.body && !(root instanceof ShadowRoot && active === root.host) && !layer.value?.contains(active) ? active : null;
          return;
        }
        if (next || !previous) return;
        const target = draftReturn;
        draftReturn = null;
        void nextTick(() => {
          const focused = uiRoot().activeElement;
          if (target?.isConnected && (!focused || focused === document.body)) target.focus({ preventScroll: true });
        });
      },
      { flush: "sync" },
    );
    const pinAnchor = (point: AnchorPoint, id?: string) => layerPinAnchor(() => layer.value, point, id);

    const pageDraft = (files?: File[]): CommentDraft | null => {
      const current = state.draft.value;
      if (current?.anchor.kind === "page") return current;
      try {
        state.startDraft("page", files?.length ? { files } : {});
      } catch {
        // Blocked page drafts leave state.draft unchanged and return null below.
      }
      const next = state.draft.value;
      return next?.anchor.kind === "page" ? next : null;
    };
    const composerView = (given: CommentDraft | null, island?: CommentPageIslandComposerScope) => {
      const bindings = {
        accept: props.accept,
        attachments: attachmentsOn.value,
        autofocus: island ? island.autofocus : true,
        busy: given ? given.busy || uploadingDraft.value === given : false,
        error: given?.error,
        guard: !island,
        key: island ? "page-island-composer" : undefined,
        mentions: given?.mentions ?? [],
        modelValue: given?.body ?? "",
        onCancel: island ? island.onCancel : () => state.cancelDraft(),
        files: draftFiles.value,
        onSubmit: async (submit: CommentComposerSubmit) => {
          if (props.readOnly) return;
          const draft = given ?? pageDraft(submit.files);
          if (!draft || draft.busy || uploadingDraft.value === draft || state.draft.value !== draft) return;
          draft.error = undefined;
          draft.mentions = submit.mentions;
          draft.mentionNames = submit.mentionNames;
          const files = queued(submit.files);
          if (files) {
            draft.attachments = [];
            await state.send({ files });
            return;
          }
          uploadingDraft.value = draft;
          const submitted = draftFiles.value;
          const body = draft.body;
          const mentions = draft.mentions;
          try {
            const { attachments, files } = await prepare(submit.files);
            if (props.readOnly || state.draft.value !== draft || draft.body !== body || draft.mentions !== mentions || draftFiles.value !== submitted) return;
            draft.attachments = attachments;
            if (await state.send({ files }) && draftFiles.value === submitted) draftFiles.value = [];
          } catch (error) {
            draft.error = error instanceof Error ? error.message : "The files could not be uploaded. Try again.";
          } finally {
            if (uploadingDraft.value === draft) uploadingDraft.value = null;
          }
        },
        "onUpdate:files": (value: File[]) => {
          if (given) given.files = value;
          if (given || !value.length) draftFiles.value = value;
          else pageDraft(value);
        },
        "onUpdate:mentions": (value: string[]) => {
          const draft = given ?? (value.length ? pageDraft() : null);
          if (draft) draft.mentions = value;
        },
        "onUpdate:modelValue": (value: string) => {
          const draft = given ?? (value ? pageDraft() : null);
          if (draft) draft.body = value;
        },
        people: user.value ? [user.value] : [],
        size: props.size,
        user: user.value,
        users: state.users,
      };
      return island
        ? h(CommentComposer, { ...bindings, frame: "none", layout: "row" })
        : h(CommentCardComposer, bindings);
    };

    const screenWidth = ref(0);
    const onResize = () => {
      screenWidth.value = window.innerWidth;
    };
    onMounted(() => {
      onResize();
      window.addEventListener("resize", onResize, { passive: true });
    });
    onBeforeUnmount(() => window.removeEventListener("resize", onResize));
    const inMargin = computed(() => props.placement === "margin" && screenWidth.value >= marginMinWidth);
    let marginList: MotionList | undefined;
    const measureMargin = () => {
      const element = layer.value;
      if (!inMargin.value || !element) return;
      marginList ??= createMotionList(element, { items: (root) => [...root.querySelectorAll<HTMLElement>("[data-margin-key]")], movesOnly: true });
      marginList.measure();
    };
    const playMargin = () => {
      const element = layer.value;
      if (!inMargin.value || !element) {
        if (marginList) {
          marginList.destroy();
          marginList = undefined;
        }
        return;
      }
      if (marginList) marginList.play();
      else {
        marginList = createMotionList(element, { items: (root) => [...root.querySelectorAll<HTMLElement>("[data-margin-key]")], movesOnly: true });
        marginList.measure();
      }
    };
    onMounted(measureMargin);
    onBeforeUpdate(measureMargin);
    onUpdated(playMargin);
    onBeforeUnmount(() => marginList?.destroy());
    const cardHeights = reactive(new Map<string, number>());
    const cards = new Map<string, Element>();
    const measure = typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            const key = entry.target.getAttribute("data-margin-key");
            const height = Math.round(entry.target.getBoundingClientRect().height);
            if (key && height && cardHeights.get(key) !== height) cardHeights.set(key, height);
          }
        })
      : undefined;
    onBeforeUnmount(() => measure?.disconnect());
    const measured = (key: string) => (element: unknown) => {
      const before = cards.get(key);
      if (before && before !== element) measure?.unobserve(before);
      if (element instanceof Element) {
        cards.set(key, element);
        measure?.observe(element);
      } else cards.delete(key);
    };

    const statusSlot = () => (slots.status ? { status: slots.status } : undefined);
    const threadSlots = () => ({ ...statusSlot(), ...(slots.actions ? { actions: slots.actions } : {}) });
    const threadView = (thread: CommentThreadModel, inIsland = false) =>
      h(CommentThread, {
        accept: props.accept,
        attachmentUrl: props.attachmentUrl,
        attachments: attachmentsOn.value,
        can: props.can,
        key: commentThreadKey(thread),
        detached: state.positions.value.get(thread.id)?.detached === true,
        ...(inIsland ? { dismissible: false, navigation: "back" as const } : {}),
        readOnly: props.readOnly,
        size: props.size,
        onClose: () => state.close(),
        onDelete: (messageId: string) => state.remove(thread.id, messageId),
        onEdit: (messageId: string, body: string, mentions: string[], mentionNames?: Record<string, string>) => state.edit(thread.id, messageId, body, mentions, mentionNames),
        onReopen: () => state.reopen(thread.id),
        onReply: async (body: string, mentions: string[], list: File[], mentionNames?: Record<string, string>) => {
          const { attachments, files } = await prepare(list);
          if (props.readOnly) throw new DOMException("Comments are read-only.", "AbortError");
          return state.reply(thread.id, body, mentions, attachments, files, mentionNames);
        },
        onResolve: async () => {
          await state.resolve(thread.id);
          state.close();
        },
        thread,
        user: user.value,
      }, threadSlots());

    const marginLayout = (spots: Map<string, ResolvedAnchor>, draftY?: number) => {
      const { at, entries, tops } = marginPositions(pinned.value, state.shown.value, state.openId.value, spots, cardHeights, draftY);
      const cards = entries.flatMap((entry, index) => {
        const thread = entry.thread;
        if (!thread || entry.active) return [];
        return [h(
          "button",
          {
            "aria-label": `${commentTitle(thread)}: ${excerpt(thread.messages[0]?.body ?? "")}`,
            "data-margin-key": entry.key,
            "data-slot": "comment-margin-card",
            "data-status": thread.status,
            ...deliveryAttributes(thread.delivery),
            key: entry.key,
            onClick: () => state.open(thread),
            onPointerenter: () => {
              if (!state.draft.value) state.hoverId.value = thread.id;
            },
            onPointerleave: () => {
              if (state.hoverId.value === thread.id) state.hoverId.value = null;
            },
            ref: measured(entry.key),
            style: { top: `${tops[index]}px` },
            type: "button",
          },
          [h(CommentRow, { thread })],
        )];
      });
      return { at, node: h("div", { "data-slot": "comment-margin" }, cards) };
    };

    return () => {
      const spots = resolveCommentPinSpots(drawn.value, state.positions.value, typeof window === "undefined" ? 0 : window.innerHeight);
      const items = drawn.value.flatMap((thread) => {
        const position = spots.get(thread.id);
        if (!position) return [];
        const leaving = !state.shown.value.has(thread.id);
        const open = state.openId.value === thread.id;
        const hover = state.hoverId.value === thread.id && !leaving && !open && !state.draft.value && !inMargin.value;
        return [
          h(
            "div",
            {
              "data-kind": thread.anchor.kind,
              "data-leaving": leaving ? "true" : undefined,
              "data-slot": "comment-layer-item",
              inert: leaving || undefined,
              key: commentThreadKey(thread),
              style: layerPointStyle(position),
            },
            [
              h(CommentPin, {
                active: open,
                author: thread.author,
                "data-shape": pinShape(thread.anchor.kind),
                "data-thread-id": thread.id,
                ...deliveryAttributes(thread.delivery),
                excerpt: excerpt(thread.messages[0]?.body ?? ""),
                ...(thread.n ? { number: thread.n } : {}),
                onHover: () => {
                  if (!open && !restoring && !state.draft.value) state.hoverId.value = thread.id;
                },
                onLeave: () => {
                  if (state.hoverId.value === thread.id) state.hoverId.value = null;
                },
                onSelect: () => (open ? state.close() : state.open(thread)),
                status: thread.status,
              }),
              hover
                ? h(CommentCard, { anchor: pinAnchor(position, thread.id), "data-preview": "true", kind: "thread", role: "presentation" },
                    () => h(CommentThread, { preview: true, size: props.size, thread }, statusSlot()))
                : null,
            ],
          ),
        ];
      });

      const draft = state.draft.value;
      const draftPosition = draft && state.positions.value.get(draftPositionKey);
      const active = state.active.value && !props.readOnly;
      const pointDraft = !props.readOnly && draft && draft.anchor.kind !== "page" ? draft : null;
      const point = pointDraft && draftPosition && !draftPosition.detached ? draftPosition : pointDraft?.point;
      const margin = inMargin.value ? marginLayout(spots, point?.y) : null;
      const inColumn = (key: string) => {
        const top = margin?.at.get(key);
        return top === undefined ? undefined : {
          "data-margin": "true",
          "data-margin-key": key,
          "data-slot": "comment-layer-popover",
          ref: measured(key),
          style: { top: `${top}px` },
        };
      };

      const shown = state.opened.value;
      const opened = shown && !isPageIslandThread(state, shown) ? shown : undefined;
      const openedPosition = opened && state.positions.value.get(opened.id);
      const pointForThread = opened && openedPosition && !openedPosition.detached && !openedPosition.clipped && opened.anchor.kind !== "page" ? (spots.get(opened.id) ?? openedPosition) : undefined;
      const openedColumn = opened && pointForThread ? inColumn(opened.id) : undefined;
      const openThread = opened
        ? h("div", {
            ...(openedColumn ?? { "data-slot": "comment-layer-item" }),
            key: "opened-thread",
          }, h(CommentCard, {
            anchor: pointForThread && !openedColumn ? pinAnchor(pointForThread, opened.id) : undefined,
            "data-floating": pointForThread ? undefined : "true",
            kind: "thread",
            role: "presentation",
          }, () => threadView(opened)))
        : null;

      const draftColumn = inColumn(draftPositionKey);
      const composing = pointDraft && point
        ? h("div", {
            "data-draft": "true",
            "data-kind": pointDraft.anchor.kind,
            "data-slot": "comment-layer-item",
            style: layerPointStyle(point),
          }, [
            h(CommentPin, { author: user.value, "data-shape": pinShape(pointDraft.anchor.kind), draft: true }),
            h("div", draftColumn, h(CommentCard, {
              anchor: draftColumn ? undefined : pinAnchor(point),
              kind: "composer",
            }, () => composerView(pointDraft))),
          ])
        : null;

      return h(
        "div",
        { "data-active": active ? "true" : undefined, "data-comments-ui": "", "data-slot": "comment-layer", ref: layer },
        [
          active
            ? h("div", {
                "data-slot": "comment-layer-overlay",
                onPointercancel: cancel,
                onPointerdown: press,
                onPointermove: move,
                onPointerup: release,
              }, drawing.value
                ? [h("div", {
                    "data-slot": "comment-layer-area",
                    style: { left: `${drawing.value.left}px`, top: `${drawing.value.top}px`, width: `${drawing.value.width}px`, height: `${drawing.value.height}px` },
                  }, [
                    ...["top-left", "top-right", "bottom-left", "bottom-right"].map((corner) => h("span", { "data-corner": corner, "data-slot": "comment-layer-area-handle", key: corner })),
                    h("span", { "data-slot": "comment-layer-area-size" }, `${Math.round(drawing.value.width)} × ${Math.round(drawing.value.height)}`),
                  ])]
                : [])
            : null,
          ...items,
          composing,
          openThread,
          h(CommentPageIsland, { comments: state, canComment: props.canComment && !props.readOnly }, {
            composer: (scope: CommentPageIslandComposerScope) => [composerView(scope.draft, scope)],
            thread: ({ thread }: { thread: CommentThreadModel }) => [threadView(thread, true)],
          }),
          margin?.node,
          slots.default?.({ comments: state }) ?? [
            h(CommentToolbar, { comments: state, pageComposerOnEntry: true, people: props.people }),
            state.listOpen.value ? h(CommentList, { comments: state, navigate: props.navigate }) : null,
          ],
        ],
      );
    };
  },
});
