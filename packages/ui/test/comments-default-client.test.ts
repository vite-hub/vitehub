// @vitest-environment happy-dom

import { saveCommentsGuest } from "@vite-hub/comments/client";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { useComments, type CommentsState } from "../src/index.ts";

const post = { kind: "page", id: "/posts/1" };
const thread = {
  id: "thr_1",
  n: 1,
  subject: post,
  anchor: { kind: "page" },
  status: "open",
  createdAt: 1,
  updatedAt: 1,
  messages: [{ id: "msg_1", author: { id: "ana", name: "Ana Ruiz" }, body: "Looks good", createdAt: 1 }],
};

let requests: Request[] = [];
let sessionUser: unknown = null;

beforeEach(() => {
  localStorage.clear();
  requests = [];
  sessionUser = null;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit) => {
    const request = new Request(new URL(input, "http://app.test"), init);
    requests.push(request);
    const { pathname } = new URL(request.url);
    if (pathname === "/_vitehub/comments/session") return Response.json({ data: { user: sessionUser, can: { read: true, comment: true, resolve: false } } });
    if (pathname === "/_vitehub/comments/threads" && request.method === "POST") return Response.json({ data: { ...thread, id: "thr_2", n: 2 } });
    return Response.json({ data: [thread] });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mountComments(): CommentsState {
  let state!: CommentsState;
  mount(defineComponent({
    setup() {
      state = useComments({ subject: post, hotkey: false });
      return () => h("div");
    },
  }));
  return state;
}

describe("useComments without a client", () => {
  it("reads the threads of the subject from the Comments API of the app", async () => {
    const comments = mountComments();
    await flushPromises();

    const list = requests.find(request => new URL(request.url).pathname === "/_vitehub/comments/threads")!;
    expect(new URL(list.url).searchParams.get("subjectKind")).toBe("page");
    expect(new URL(list.url).searchParams.get("subjectId")).toBe("/posts/1");
    expect(comments.pageThreads.value.map(item => item.id)).toEqual(["thr_1"]);
  });

  it("writes as the user that the server signed in", async () => {
    sessionUser = { id: "ana", name: "Ana Ruiz" };
    const comments = mountComments();
    await flushPromises();

    expect(comments.user.value).toEqual({ id: "ana", name: "Ana Ruiz" });
  });

  it("writes as the guest that this browser saved", async () => {
    const guest = saveCommentsGuest("Ben Soto");
    const comments = mountComments();
    await flushPromises();

    expect(comments.user.value).toEqual({ id: `guest:${guest.id}`, name: "Ben Soto", guest: true });
    await comments.create({ body: "Can we ship Friday?" });
    const sent = requests.find(request => request.method === "POST")!;
    expect(new URL(sent.url).pathname).toBe("/_vitehub/comments/threads");
    expect(sent.headers.get("x-vitehub-comments-guest-id")).toBe(guest.id);
    expect(sent.headers.get("x-vitehub-comments-guest-name")).toBe("Ben%20Soto");
    expect(await sent.json()).toMatchObject({ subject: post, anchor: { kind: "page" }, body: "Can we ship Friday?" });
  });
});
