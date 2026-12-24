import { createCommentsClient, type CommentUser } from "@vite-hub/comments/client";
import { createMemoryTransport } from "@vite-hub/comments/testing";
import { createApp, defineComponent, h, ref, Transition } from "vue";

import "./styles.css";
import { createViteHubUI } from "../../../src/config.ts";
import { AgentSession, AgentSessionDetailsRow, AgentSessionDetailsSection } from "../../../src/agent-session.ts";
import { CommentCard, CommentCardComposer, CommentThread } from "../../../src/components/comments.ts";
import { CommentLayer } from "../../../src/components/comment-layer.ts";
import { useComments, type CommentsState } from "../../../src/headless/comments.ts";

declare global {
  interface Window {
    comments: CommentsState;
  }
}

const ana: CommentUser = { id: "ana", name: "Ana Ruiz" };
const pricing = { id: "/pricing", kind: "page" } as const;

const Comments = defineComponent({
  setup() {
    const client = createCommentsClient({ transport: createMemoryTransport({ threads: [], user: ana, users: [ana] }), user: ana });
    window.comments = useComments({ client, hotkey: false, subject: pricing });
    const attachmentFixture = view === "attachment-pin" || view === "attachment-margin";
    return () => [
      h("main", [h("h1", "Pricing"), h("p", "Three plans for teams of every size."), h("div", { class: "spot", id: "spot" })]),
      h(CommentLayer, {
        comments: window.comments,
        placement: view === "attachment-margin" ? "margin" : "pin",
        size: attachmentFixture ? "md" : "sm",
        upload: attachmentFixture ? async () => ["uploads/sample.svg"] : undefined,
      }),
    ];
  },
});

const Session = defineComponent({
  setup() {
    const moved = new URLSearchParams(location.search).has("moved");
    return () => h("div", { class: "session", style: moved ? { translate: "120px 60px" } : undefined }, h(AgentSession, { title: "Fix the pricing table", subtitle: "3 min ago" }, {
      default: () => h("p", "The agent read pricing.vue and changed the yearly price."),
      details: () => h(AgentSessionDetailsSection, { title: "Session" }, () => [
        h(AgentSessionDetailsRow, { label: "Status", value: "Completed" }),
        h(AgentSessionDetailsRow, { label: "Model", value: "claude-opus" }),
      ]),
    }));
  },
});

const Cards = defineComponent({
  setup() {
    const handles = new URLSearchParams(location.search).has("handles");
    const open = ref(!handles);
    const tall = view === "tall-card";
    const people: CommentUser[] = handles ? [
      { ...ana, username: "ana" },
      { id: "writer", name: "Ana Ruiz", username: "ana-2" },
      { id: "agent", kind: "agent", name: "Ana Ruiz", username: "ana-review" },
    ] : [ana];
    const anchor = { attach: "pin", rect: { left: 80, top: 100, right: 108, bottom: 128 } } as const;
    const bodies = tall ? Array.from({ length: 20 }, () => "Check this") : ["Check this", "Done"];
    const messages = bodies.map((body, index) => ({
      author: ana, body, id: String(index), threadId: "one", createdAt: Date.now(), attachments: [], mentions: [],
    }));
    const thread = {
      id: "one", n: 1, scope: "site", subject: pricing, author: ana, messages, status: "open",
      createdAt: Date.now(), updatedAt: Date.now(), anchor: { kind: "page" },
    } as const;
    return () => [
      h(CommentCard, { anchor, kind: "composer" }, () => h(CommentCardComposer, {
        people,
        onSubmit: ({ body, mentions }) => {
          document.body.dataset.sent = body;
          document.body.dataset.mentions = JSON.stringify(mentions);
        },
      })),
      h(Transition, () => open.value ? h(CommentCard, {
        anchor: { ...anchor, rect: { ...anchor.rect, top: 250, bottom: 278 } },
        inset: tall ? { top: 80, bottom: 200 } : undefined,
        kind: "thread",
        onClose: () => open.value = false,
      }, () => h(CommentThread, { thread, size: "sm" })) : null),
      h(CommentCard, { anchor: { ...anchor, rail: { left: 550, width: 220 } }, kind: "thread", label: "Rail" }),
    ];
  },
});

const view = new URLSearchParams(location.search).get("view");
createApp(view === "cards" || view === "tall-card" ? Cards : view === "session" ? Session : Comments).use(createViteHubUI()).mount("#app");
