import {
  type CommentsClient,
  type CommentsOutboxEnvironment,
  type CommentThread as CommentThreadModel,
  type CommentUser,
} from "@vite-hub/comments/client";
import { defineComponent, type VNode } from "vue";
import { provideComments, useComments, type CommentsState } from "../../src/index.ts";
import { mountTest, useBodyCleanup } from "./dom.ts";
import { ButtonStub, IconStub } from "./stubs.ts";

export const commentAuthor: CommentUser = { id: "ana", name: "Ana Ruiz" };
export const commentSubject = { id: "/pricing", kind: "page" };

export const commentGlobal = {
  stubs: { ViteHubButton: ButtonStub, ViteHubIcon: IconStub },
};

export function makeCommentThread(n: number, overrides: Partial<CommentThreadModel> = {}): CommentThreadModel {
  const id = overrides.id ?? `thread-${n}`;
  return {
    anchor: { kind: "page" },
    author: commentAuthor,
    createdAt: 1_000,
    id,
    messages: [{
      attachments: [],
      author: commentAuthor,
      body: `Comment ${n}`,
      createdAt: 1_000,
      id: `message-${n}`,
      mentions: [],
      threadId: id,
    }],
    n,
    scope: "site",
    status: "open",
    subject: commentSubject,
    updatedAt: 1_000,
    ...overrides,
  };
}

export function createOfflineOutboxEnvironment() {
  let online = false;
  const listeners = new Set<(event: "online" | "offline" | "visible" | "hidden") => void>();
  const environment: CommentsOutboxEnvironment = {
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isVisible: () => true,
    isOnline: () => online,
    lock: (_name, task) => task(),
    lead(_name, task) {
      const controller = new AbortController();
      void task(controller.signal);
      return () => controller.abort();
    },
    post: () => undefined,
    receive: () => () => undefined,
    schedule: () => () => undefined,
    random: () => 0,
  };
  return {
    environment,
    goOnline() {
      online = true;
      for (const listener of listeners) listener("online");
    },
  };
}

export function mountCommentsState(
  client: CommentsClient,
  render: (state: CommentsState) => VNode,
  options: Partial<Parameters<typeof useComments>[0]> = {},
) {
  useBodyCleanup();
  let state!: CommentsState;
  const wrapper = mountTest(defineComponent({
    setup() {
      state = useComments({ client, subject: commentSubject, ...options });
      provideComments(state);
      return () => render(state);
    },
  }), { attachTo: document.body, global: commentGlobal });
  return { wrapper, state: () => state };
}
