// @vitest-environment happy-dom

import { saveCommentsGuest } from "@vite-hub/comments/client";
import { flushPromises } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, shallowRef, type MaybeRefOrGetter } from "vue";
import { useComments, type CommentsState } from "../src/index.ts";
import { mountTest, stubGlobalValue } from "./support/dom.ts";

const post = { kind: "page", id: "/posts/1" };
const thread = {
  id: "thr_1",
  n: 1,
  subject: post,
  anchor: { kind: "page" },
  status: "open",
  createdAt: 1,
  updatedAt: 1,
  author: { id: "ana", name: "Ana Ruiz" },
  messages: [{ id: "msg_1", author: { id: "ana", name: "Ana Ruiz" }, body: "Looks good", createdAt: 1 }],
};

let requests: Request[] = [];
let sessionUser: unknown = null;
let sessionCan = { read: true, comment: true, resolve: false };
let threads: unknown[] = [thread];

function requestAuthor(request: Request) {
  const id = request.headers.get("x-vitehub-comments-guest-id");
  const name = decodeURIComponent(request.headers.get("x-vitehub-comments-guest-name") ?? "");
  return id ? { id: `guest:${id}`, name, guest: true } : (sessionUser as { id: string; name: string });
}

beforeEach(() => {
  localStorage.clear();
  requests = [];
  sessionUser = null;
  sessionCan = { read: true, comment: true, resolve: false };
  threads = [thread];
  stubGlobalValue("fetch", vi.fn(async (input: string, init: RequestInit) => {
    const request = new Request(new URL(input, "http://app.test"), init);
    requests.push(request);
    const { pathname } = new URL(request.url);
    const route = pathname.replace(/^\/portal(?=\/)/, "");
    if (route === "/_vitehub/comments/session") return Response.json({ data: { user: sessionUser, can: sessionCan } });
    if (route === "/_vitehub/comments/threads" && request.method === "POST") {
      const author = requestAuthor(request);
      const created = { ...thread, id: "thr_2", n: 2, author, messages: [{ ...thread.messages[0], id: "msg_2", author }] };
      threads = [...threads, created];
      return Response.json({ data: created });
    }
    return Response.json({ data: threads });
  }));
});

function mountComments(subject: MaybeRefOrGetter<typeof post> = post): CommentsState {
  let state!: CommentsState;
  mountTest(defineComponent({
    setup() {
      state = useComments({ subject, hotkey: false });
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

  it("calls the Comments API below the app base", async () => {
    stubGlobalValue("__VITEHUB_APP_BASE_URL__", "/portal/");
    const comments = mountComments();
    await flushPromises();

    expect(requests.map(request => new URL(request.url).pathname)).toEqual(expect.arrayContaining(["/portal/_vitehub/comments/threads", "/portal/_vitehub/comments/session"]));
    expect(requests.every(request => new URL(request.url).pathname.startsWith("/portal/"))).toBe(true);
    expect(comments.pageThreads.value.map(item => item.id)).toEqual(["thr_1"]);
  });

  it("offers only the actions that the Comments API allows a signed-in reader", async () => {
    sessionUser = { id: "ana", name: "Ana Ruiz" };
    sessionCan = { read: true, comment: false, resolve: false };
    const comments = mountComments();
    await flushPromises();

    const target = { thread: comments.pageThreads.value[0]!, message: comments.pageThreads.value[0]!.messages[0] };
    expect(comments.can("reply", target)).toBe(false);
    expect(comments.can("resolve", target)).toBe(false);
    expect(comments.can("edit", target)).toBe(false);
    expect(comments.can("delete", target)).toBe(false);
  });

  it("refreshes the session permissions when the subject changes", async () => {
    sessionUser = { id: "ana", name: "Ana Ruiz" };
    const subject = shallowRef(post);
    const comments = mountComments(subject);
    await flushPromises();

    expect(comments.can("reply", { thread: comments.pageThreads.value[0]! })).toBe(true);

    sessionCan = { read: true, comment: false, resolve: false };
    const nextPost = { kind: "page", id: "/posts/2" };
    threads = [{ ...thread, subject: nextPost }];
    subject.value = nextPost;
    await flushPromises();

    const sessions = requests.map(request => new URL(request.url)).filter(url => url.pathname.endsWith("/session"));
    expect(sessions.map(url => url.searchParams.get("subjectId"))).toEqual(["/posts/1", "/posts/2"]);
    expect(comments.can("reply", { thread: comments.pageThreads.value[0]! })).toBe(false);
  });

  it("does not offer a guest to edit or delete their own message", async () => {
    const guest = saveCommentsGuest("Ben Soto");
    const author = { id: `guest:${guest.id}`, name: "Ben Soto", guest: true };
    threads = [{ ...thread, author, messages: [{ ...thread.messages[0], author }] }];
    const comments = mountComments();
    await flushPromises();

    const target = { thread: comments.pageThreads.value[0]!, message: comments.pageThreads.value[0]!.messages[0] };
    expect(comments.can("reply", target)).toBe(true);
    expect(comments.can("edit", target)).toBe(false);
    expect(comments.can("delete", target)).toBe(false);
  });

  it("writes as a guest that names itself after the state started", async () => {
    const comments = mountComments();
    await flushPromises();
    expect(comments.user.value).toBeUndefined();

    const guest = saveCommentsGuest("Ben Soto");
    expect(comments.user.value).toEqual({ id: `guest:${guest.id}`, name: "Ben Soto", guest: true });
    await comments.create({ body: "Can we ship Friday?" });
    await flushPromises();
    comments.filters.mine = true;
    expect(comments.pageThreads.value.map(item => item.id)).toEqual(["thr_2"]);
  });
});
